import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi } from '#lib/api/client.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken } from '#lib/dev/scenarios.js';
import { chosenFolder, rememberFolder } from '#lib/import/chosen.js';
import { importRecord, saveImportRecord } from '#lib/import/record.js';
import type { Folder } from '#lib/import/folder.js';
import DataHarness from '#lib/test/DataHarness.svelte';
import CopySchemaPanel from './CopySchemaPanel.svelte';
import ImportPanel from './ImportPanel.svelte';

const catalog = [
	{ datasetId: 'robots', name: 'Robot boxes', roles: ['data_admin' as const], totalImages: 96 }
];

function setup() {
	return createLabelloApi({
		fetch: scenarioFetch('dataAdmin'),
		csrfToken: () => scenarioCsrfToken
	});
}

function mount<Props extends Record<string, unknown>>(
	api: ReturnType<typeof setup>,
	component: import('svelte').Component<Props>,
	inner: Props
) {
	return render(DataHarness<Props>, {
		component,
		inner,
		api,
		userId: 'scenario-admin',
		catalog
	});
}

const text = (content: string) => new Blob([content], { type: 'text/plain' });

function folder(): Folder {
	const entries = [
		{ clientFileId: 'c1', relativePath: 'data.yaml', file: text('names:\n  0: robot\n') },
		{ clientFileId: 'c2', relativePath: 'images/train/a.png', file: text('not really a png') },
		{ clientFileId: 'c3', relativePath: 'labels/train/a.txt', file: text('0 0.5 0.5 0.1 0.1\n') }
	];
	return {
		name: 'field_test',
		entries,
		skippedHidden: 0,
		images: 1,
		labelFiles: 1,
		descriptors: 1,
		bytes: entries.reduce((sum, entry) => sum + entry.file.size, 0)
	};
}

describe('copy schema', () => {
	it('explains Create until a source is chosen, then previews it and derives the ID', async () => {
		await mount(setup(), CopySchemaPanel, {});
		const create = page.getByRole('button', { name: 'Create dataset' });
		await expect.element(create).toHaveAttribute('aria-disabled', 'true');
		await expect.element(create).toHaveAccessibleDescription('Choose a dataset');
		await page
			.getByRole('combobox', { name: 'Copy classes and workflows from' })
			.selectOptions('robots');
		await expect.element(page.getByText('2 classes · 3 workflows')).toBeVisible();
		await expect.element(page.getByText('Ball', { exact: true })).toBeVisible();
		await expect.element(page.getByText('Robot pose')).toBeVisible();
		await page.getByRole('textbox', { name: 'Name' }).fill('Ball study');
		await expect.element(page.getByRole('textbox', { name: 'ID' })).toHaveValue('ball-study');
		await expect.element(create).not.toHaveAttribute('aria-disabled', 'true');
	});
});

/** Starts an import of `folder()` as the New dataset page does. */
async function start(api: ReturnType<typeof setup>, folderName = 'field_test') {
	const started = await api.imports.start(
		{ folderName, source: { transport: 'browser_folder' } },
		'key-1'
	);
	if (!started.ok) throw new Error('the scenario refused to start an import');
	saveImportRecord('scenario-admin', started.value.id, { manifest: null, files: [] });
	rememberFolder('scenario-admin', started.value.id, folder());
	return started.value.id;
}

describe('import panel', () => {
	it('says when the import does not exist', async () => {
		await mount(setup(), ImportPanel, { jobId: 'missing-job' });
		await expect
			.element(page.getByRole('heading', { name: 'This import doesn’t exist' }))
			.toBeVisible();
	});

	it('uploads the chosen folder and fills the form from what it found', async () => {
		const api = setup();
		await mount(api, ImportPanel, { jobId: await start(api) });
		await expect.element(page.getByText('All files uploaded.')).toBeVisible();
		await expect.element(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Field test');
		await expect.element(page.getByRole('textbox', { name: 'ID' })).toHaveValue('field-test');
		await expect
			.element(page.getByRole('button', { name: 'Import dataset' }))
			.toHaveAccessibleDescription('Fix the highlighted fields to import.');
		await page.getByRole('checkbox', { name: /These labels are ground truth/ }).click();
		await expect
			.element(page.getByTestId('check-state'))
			.toHaveTextContent('Checked against the uploaded files.');
		await expect
			.element(page.getByRole('textbox', { name: 'Class name for 1' }))
			.toHaveValue('Ball');
	});

	it('inspects the files after a resumed upload, and forgets them when the import ends', async () => {
		const api = setup();
		const imports = { ...api.imports };
		let lost = 3;
		api.imports.chunk = (...args) =>
			lost-- > 0
				? Promise.resolve({ ok: false, failure: { kind: 'unreachable' } })
				: imports.chunk(...args);
		const jobId = await start(api, 'resumed_test');
		await mount(api, ImportPanel, { jobId });
		await page.getByRole('button', { name: 'Resume upload' }).click();
		await expect.element(page.getByText('All files uploaded.')).toBeVisible();
		await expect.element(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Resumed test');
		await page.getByRole('checkbox', { name: /These labels are ground truth/ }).click();
		await expect
			.element(page.getByTestId('check-state'))
			.toHaveTextContent('Checked against the uploaded files.');
		expect(importRecord('scenario-admin', jobId)?.files.map((file) => file.path)).toEqual([
			'data.yaml',
			'images/train/a.png'
		]);

		await page.getByRole('button', { name: 'Cancel import' }).click();
		await expect.element(page.getByRole('heading', { name: 'Import cancelled' })).toBeVisible();
		expect(chosenFolder('scenario-admin', jobId)).toBeUndefined();
		expect(importRecord('scenario-admin', jobId)).toBeUndefined();
	});
});

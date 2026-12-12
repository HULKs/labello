import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi } from '#lib/api/client.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken } from '#lib/dev/scenarios.js';
import { importRecord } from '#lib/import/record.js';
import { ImportSession } from '#lib/import/session.svelte.js';
import type { Folder } from '#lib/import/folder.js';
import DataHarness from '#lib/test/DataHarness.svelte';
import {
	recordedImportDraft,
	type ImportDraft,
	type ImportDiagnosticsPage
} from '#lib/api/contract.js';
import DiagnosticExamples from './DiagnosticExamples.svelte';
import ClassOptions from './ClassOptions.svelte';
import CopySchemaPanel from './CopySchemaPanel.svelte';
import ImportRoute from './ImportRoute.svelte';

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

describe('import diagnostic examples', () => {
	it('refuses examples fetched across a plan replacement and cancels pending reads on unmount', async () => {
		const api = setup();
		const example: ImportDiagnosticsPage = {
			diagnostics: [
				{
					code: 'duplicate',
					diagnosticId: 'duplicate:1',
					severity: 'warning',
					safeSummary: 'Previous occurrence',
					sourceProfile: 'ultralytics_yolo_detect_v1'
				}
			],
			total: 1
		};
		const read = vi
			.spyOn(api.imports, 'diagnostics')
			.mockResolvedValue({ ok: true, value: example });
		vi.spyOn(api.imports, 'draft').mockResolvedValue({
			ok: true,
			value: { ...(recordedImportDraft.draft as ImportDraft), revision: 'changed' }
		});
		const view = await mount(api, DiagnosticExamples, {
			jobId: 'a',
			userId: 'owner',
			revision: 'original',
			code: 'duplicate'
		});
		await page.getByText('Examples for duplicate').click();
		await expect.element(page.getByText(/Examples unavailable/)).toBeVisible();
		expect(page.getByText('Previous occurrence').elements()).toHaveLength(0);
		read.mockImplementation(() => new Promise(() => {}));
		await page.getByRole('button', { name: 'Retry examples' }).click();
		await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
		const signal = read.mock.calls[1]![3];
		await view.unmount();
		expect(signal.aborted).toBe(true);
	});
});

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
async function start(api: ReturnType<typeof setup>, name = 'field_test') {
	const started = await ImportSession.start(
		api,
		'scenario-admin',
		{ ...folder(), name },
		new AbortController().signal
	);
	if (!started || !('session' in started)) throw new Error('the import did not start');
	return started.session.jobId;
}

describe('import panel', () => {
	it('says when the import does not exist', async () => {
		await mount(setup(), ImportRoute, { jobId: 'missing-job' });
		await expect
			.element(page.getByRole('heading', { name: 'This import doesn’t exist' }))
			.toBeVisible();
	});

	it('uploads the chosen folder and fills the form from what it found', async () => {
		const api = setup();
		await mount(api, ImportRoute, { jobId: await start(api) });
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
		await mount(api, ImportRoute, { jobId });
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
		expect(ImportSession.of(api, 'scenario-admin', jobId).folder).toBeUndefined();
		expect(importRecord('scenario-admin', jobId)).toBeUndefined();
	});

	it('gives two starts of one folder name an import each', async () => {
		const api = setup();
		const [first, second] = await Promise.all([start(api, 'twin'), start(api, 'twin')]);
		expect(first).not.toBe(second);
	});

	it('sends nothing for a folder it can’t match to the import, and starts over once when asked', async () => {
		const api = setup();
		const jobId = await start(api, 'elsewhere');
		// As another browser sees it: the job exists, but nothing here says what it holds.
		ImportSession.of(api, 'scenario-admin', jobId).end();
		const imports = { ...api.imports };
		const register = vi.fn((...args: Parameters<typeof imports.register>) =>
			imports.register(...args)
		);
		const starts = vi.fn((...args: Parameters<typeof imports.start>) => imports.start(...args));
		api.imports.register = register;
		api.imports.start = starts;
		await mount(api, ImportRoute, { jobId });
		await expect.element(page.getByText('Choose the folder again')).toBeVisible();
		ImportSession.of(api, 'scenario-admin', jobId).choose(folder());
		await expect.element(page.getByText(/so nothing was sent/)).toBeVisible();
		expect(register).not.toHaveBeenCalled();
		expect(starts).not.toHaveBeenCalled();
		await expect
			.element(page.getByRole('button', { name: 'Start over with this folder' }))
			.toBeVisible();
	});

	it('imports without browser storage, with one start', async () => {
		const blocked = () => {
			throw new DOMException('blocked', 'SecurityError');
		};
		const spies = [
			vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked),
			vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)
		];
		try {
			const api = setup();
			const imports = { ...api.imports };
			const starts = vi.fn((...args: Parameters<typeof imports.start>) => imports.start(...args));
			api.imports.start = starts;
			await mount(api, ImportRoute, { jobId: await start(api, 'no_storage') });
			await expect.element(page.getByText('All files uploaded.')).toBeVisible();
			await expect.element(page.getByRole('textbox', { name: 'Name' })).toHaveValue('No storage');
			expect(starts).toHaveBeenCalledTimes(1);
		} finally {
			for (const spy of spies) spy.mockRestore();
		}
	});

	it('creates no worker and sends nothing after the screen closed during restoration', async () => {
		const api = setup();
		const jobId = await start(api, 'left_early');
		const imports = { ...api.imports };
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		api.imports.draft = async (id) => {
			await held;
			return imports.draft(id);
		};
		const register = vi.fn((...args: Parameters<typeof imports.register>) =>
			imports.register(...args)
		);
		api.imports.register = register;
		const worker = vi.spyOn(window, 'Worker');
		const view = await mount(api, ImportRoute, { jobId });
		await view.unmount();
		release();
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(worker).not.toHaveBeenCalled();
		expect(register).not.toHaveBeenCalled();
		worker.mockRestore();

		// Coming back continues with the folder chosen before.
		await mount(api, ImportRoute, { jobId });
		await expect.element(page.getByText('All files uploaded.')).toBeVisible();
	});
});

describe('class options', () => {
	it('keeps repeated keypoint names on screen with an error', async () => {
		const points = ['foot', 'foot'].map((name) => ({ name, x: 0.5, y: 0.5 }));
		await render(ClassOptions, {
			choice: {
				classId: 'robot',
				boxesId: 'boxes',
				keypointsId: 'points',
				paddingRatio: 0,
				minimumPixels: 1,
				includeHidden: false,
				className: 'Robot',
				color: '#808080',
				selected: true,
				boxes: 'direct',
				keypoints: 'template',
				boxesName: 'Boxes',
				keypointsName: 'Keypoints',
				points
			},
			offered: { boxes: ['direct', 'omit'], keypoints: ['template', 'omit'] },
			onedit: () => {}
		});
		await page.getByText('Labels and workflows for Robot').click();
		await expect
			.element(page.getByRole('textbox', { name: 'Keypoint names' }))
			.toHaveAccessibleDescription(/“foot” is named twice/);
		expect(page.getByRole('spinbutton').elements()).toHaveLength(4);
	});
});

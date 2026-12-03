import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { tick } from 'svelte';
import { goto } from '$app/navigation';
import { createLabelloApi } from '#lib/api/client.js';
import {
	recordedImportDraft,
	type ImportDetection,
	type ImportDraft,
	type JobResource
} from '#lib/api/contract.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import DataHarness from '#lib/test/DataHarness.svelte';
import ImportRoute from './ImportRoute.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

function gate() {
	let release!: () => void;
	const wait = new Promise<void>((resolve) => (release = resolve));
	return { wait, release };
}

const sample = recordedImportDraft as unknown as {
	detection: ImportDetection;
	draft: ImportDraft;
	job: JobResource;
};
const missing = {
	ok: false as const,
	failure: {
		kind: 'rejected' as const,
		status: 404,
		envelope: { code: 'notFound' as const, message: 'Not found', requestId: 'r', fieldErrors: [] }
	}
};

it.each([
	['restore', 'switch'],
	['job detail', 'switch'],
	['recheck', 'switch'],
	['stale commit', 'switch'],
	['successful receipt', 'switch'],
	['successful receipt', 'revoke']
] as const)('retires the first creator’s %s on %s', async (step, change) => {
	const navigate = vi.mocked(goto).mockResolvedValue(undefined);
	navigate.mockClear();
	const api = createLabelloApi({ fetch: scenarioFetch('dataAdmin') });
	let owner = 'first';
	const jobId = 'import-' + step.replaceAll(' ', '-') + '-' + change;
	const draft: ImportDraft = {
		...sample.draft,
		source: {
			sourceNamespace: 'source',
			selectedSplits: ['train'],
			descriptors: [
				{ descriptorFileId: 'file_1', kind: 'yolo_dataset', split: 'train', release: 'default' }
			]
		},
		name: 'First import',
		datasetId: 'first-import',
		diagnostics: [],
		acceptedHash: 'checked'
	};
	const pending = gate();
	const secondRead = gate();
	const entered = gate();
	async function deliver<T>(at: typeof step, answer: T) {
		if (at === step) {
			entered.release();
			await pending.wait;
		}
		return answer;
	}
	api.jobs.get = async () => {
		if (owner === 'first')
			return deliver('job detail', {
				ok: true as const,
				value: { ...sample.job, id: jobId, creator: owner }
			});
		await secondRead.wait;
		return missing;
	};
	const read = vi.fn(async () => {
		if (owner !== 'first') {
			await secondRead.wait;
			return missing;
		}
		return deliver('restore', { ok: true as const, value: draft });
	});
	api.imports.draft = read;
	api.imports.detection = () => Promise.resolve({ ok: true, value: sample.detection });
	const check = vi.fn(async () => deliver('recheck', { ok: true as const, value: draft }));
	api.imports.dryRun = check;
	const commit = vi.fn(async () => {
		if (step === 'stale commit') {
			return deliver(step, {
				ok: false as const,
				failure: {
					kind: 'rejected' as const,
					status: 409,
					envelope: {
						code: 'conflict' as const,
						message: 'Stale',
						requestId: 'r',
						fieldErrors: []
					}
				}
			});
		}
		return deliver('successful receipt', {
			ok: true as const,
			value: {
				jobId,
				datasetId: draft.datasetId,
				revision: draft.revision,
				acceptedHash: 'checked',
				recovered: false
			}
		});
	});
	api.imports.commit = commit;
	const props = { component: ImportRoute, inner: { jobId }, api, userId: owner, catalog: [] };
	const screen = await render(DataHarness<typeof props.inner>, props);
	const destination = page.getByRole('textbox', { name: 'ID' });
	try {
		if (step !== 'restore') {
			await expect.element(destination).toHaveValue('first-import');
			if (step === 'recheck') await destination.fill('first-edited');
			else if (step === 'stale commit' || step === 'successful receipt') {
				await expect
					.element(page.getByTestId('check-state'))
					.toHaveTextContent('Checked against the uploaded files.');
				await page.getByRole('button', { name: 'Import dataset' }).click();
			}
		}
		await entered.wait;
		if (change === 'switch') owner = 'second';
		await screen.rerender({ ...props, userId: owner, canCreateDatasets: change === 'switch' });
		if (change === 'switch')
			await expect.element(page.getByText('Loading import settings…')).toBeVisible();
		else await expect.element(page.getByTestId('import-panel')).not.toBeInTheDocument();
		await expect.element(destination).not.toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: 'Import dataset' }))
			.not.toBeInTheDocument();
		const sent = [read.mock.calls.length, check.mock.calls.length, commit.mock.calls.length];
		pending.release();
		secondRead.release();
		if (change === 'switch') {
			await expect
				.element(page.getByRole('heading', { name: 'This import doesn’t exist' }))
				.toBeVisible();
		} else {
			await commit.mock.results[0]!.value;
		}
		await tick();
		expect([read.mock.calls.length, check.mock.calls.length, commit.mock.calls.length]).toEqual(
			sent
		);
		expect(navigate).not.toHaveBeenCalled();
	} finally {
		pending.release();
		secondRead.release();
	}
});

it('discards a new dataset form on a creator switch and a role change', async () => {
	const api = createLabelloApi({ fetch: scenarioFetch('dataAdmin') });
	const props = {
		component: ImportRoute,
		inner: {},
		api,
		userId: 'first',
		catalog: [],
		canCreateDatasets: true
	};
	const screen = await render(DataHarness<typeof props.inner>, props);
	const empty = page.getByRole('radio', { name: 'Empty' });
	await empty.click();
	await page.getByRole('textbox', { name: 'Name' }).fill('First creator draft');
	await screen.rerender({ ...props, userId: 'second' });
	await expect.element(page.getByRole('radio', { name: 'Import from folder' })).toBeChecked();
	await empty.click();
	await expect.element(page.getByRole('textbox', { name: 'Name' })).toHaveValue('');
	await screen.rerender({ ...props, userId: 'second', canCreateDatasets: false });
	await expect.element(empty).not.toBeInTheDocument();
	await screen.rerender({ ...props, userId: 'second' });
	await expect.element(page.getByRole('radio', { name: 'Import from folder' })).toBeChecked();
});

it.each(['creator changes', 'create permission ends'] as const)(
	'ignores a pending server-folder start when the %s',
	async (change) => {
		const navigate = vi.mocked(goto).mockResolvedValue(undefined);
		navigate.mockClear();
		const api = createLabelloApi({ fetch: scenarioFetch('dataAdmin') });
		const sent = gate();
		const pending = gate();
		const start = vi.fn(async () => {
			sent.release();
			await pending.wait;
			return change === 'creator changes'
				? { ok: true as const, value: sample.job }
				: { ok: false as const, failure: { kind: 'unreachable' as const } };
		});
		api.imports.start = start;
		const props = {
			component: ImportRoute,
			inner: {},
			api,
			userId: 'first',
			catalog: [],
			canCreateDatasets: true
		};
		const screen = await render(DataHarness<typeof props.inner>, props);
		try {
			const server = page.getByRole('radio', { name: 'On the server' });
			await server.click();
			await page.getByRole('button', { name: 'Open folder' }).click();
			await sent.wait;
			await screen.rerender({
				...props,
				userId: change === 'creator changes' ? 'second' : 'first',
				canCreateDatasets: change === 'creator changes'
			});
			if (change === 'creator changes') await expect.element(server).not.toBeChecked();
			else await expect.element(server).not.toBeInTheDocument();
			pending.release();
			await start.mock.results[0]!.value;
			await tick();
			expect(start).toHaveBeenCalledTimes(1);
			expect(navigate).not.toHaveBeenCalled();
		} finally {
			pending.release();
		}
	}
);

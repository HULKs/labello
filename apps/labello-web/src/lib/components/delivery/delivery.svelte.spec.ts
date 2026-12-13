import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi, type LabelloApi } from '#lib/api/client.js';
import {
	recordedDeliveryActivity,
	type JobResource,
	type SubmitExport
} from '#lib/api/contract.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken } from '#lib/dev/scenarios.js';
import { createQueryClient } from '#lib/query.js';
import DataHarness from '#lib/test/DataHarness.svelte';
import ExportPanel from './ExportPanel.svelte';
import SnapshotsPanel from './SnapshotsPanel.svelte';

const catalog = [
	{ datasetId: 'robots', name: 'Robot boxes', roles: ['data_admin' as const], totalImages: 96 }
];

const apiFor = (scenario: 'dataAdmin' | 'exportQuota' = 'dataAdmin') =>
	createLabelloApi({ fetch: scenarioFetch(scenario), csrfToken: () => scenarioCsrfToken });

const exportJob = (id: string, changes: Partial<JobResource> = {}): JobResource => ({
	...(recordedDeliveryActivity.job as JobResource),
	id,
	kind: 'export',
	dataset: 'robots',
	phase: 'scanning',
	outcome: null,
	cancelable: true,
	...changes
});

function mount<Props extends Record<string, unknown>>(
	component: import('svelte').Component<Props>,
	inner: Props,
	scenario: 'dataAdmin' | 'exportQuota' = 'dataAdmin',
	api: LabelloApi = apiFor(scenario)
) {
	return render(DataHarness<Props>, {
		component,
		inner,
		api,
		userId: 'scenario-admin',
		header: true,
		catalog
	});
}

describe('exports', () => {
	it('selects every box class, previews them and offers Export', async () => {
		await mount(ExportPanel, { datasetId: 'robots' });
		await expect.element(page.getByRole('checkbox', { name: 'Robot', exact: true })).toBeChecked();
		await expect
			.poll(() => page.getByTestId('export-preview-state').query()?.textContent?.trim())
			.toBe('Matches the options above.');
		await expect
			.poll(() => page.getByTestId('export-summary').query()?.textContent)
			.toMatch(/Images\s*14/);
		await expect
			.element(page.getByRole('button', { name: 'Export', exact: true }))
			.not.toHaveAttribute('aria-disabled', 'true');
	});

	it('keeps Export unavailable while a blocker stands', async () => {
		await mount(ExportPanel, { datasetId: 'robots' }, 'exportQuota');
		await expect
			.element(page.getByRole('button', { name: 'Export', exact: true }))
			.toHaveAccessibleDescription('Resolve what stops the export first.');
	});

	it('keeps a failed export visible with no downloadable archive', async () => {
		const api = apiFor();
		const job = exportJob('failed-export', {
			phase: 'finished',
			outcome: 'failed',
			cancelable: false
		});
		api.jobs.list = () => Promise.resolve({ ok: true, value: [job] });
		await mount(ExportPanel, { datasetId: 'robots' }, 'dataAdmin', api);
		const recent = page.getByRole('list', { name: 'Recent exports' });
		await expect.element(recent.getByText('Failed', { exact: true })).toBeVisible();
		await expect
			.element(recent.getByRole('link', { name: /Download export/ }))
			.not.toBeInTheDocument();
	});

	it('names each export’s creator and cancels the one its button belongs to', async () => {
		const api = apiFor();
		const rows = [
			exportJob('export-b', { creator: 'scenario-admin' }),
			exportJob('export-a', { creator: 'casey' })
		];
		api.jobs.list = () => Promise.resolve({ ok: true, value: rows });
		const cancel = vi.fn((id: string) =>
			Promise.resolve({ ok: true as const, value: rows.find((row) => row.id === id)! })
		);
		api.jobs.cancel = cancel;
		await mount(ExportPanel, { datasetId: 'robots' }, 'dataAdmin', api);
		await expect.element(page.getByText('Started by you')).toBeVisible();
		await expect.element(page.getByText('Started by casey')).toBeVisible();
		await page.getByRole('button', { name: 'Cancel export export-a' }).click();
		expect(cancel.mock.calls).toEqual([['export-a']]);
	});

	it('asks for a split only for conflicting images, then exports with it', async () => {
		const api = apiFor();
		const exports = { ...api.exports };
		api.exports.preview = async (dataset, options) => {
			const answer = await exports.preview(dataset, options);
			if (!answer.ok || options.splitChoices?.['image-7']) return answer;
			const blocker = {
				reason: 'split_conflict',
				imageId: 'image-7',
				target: 'splits',
				memberships: ['train', 'val']
			};
			return { ok: true, value: { ...answer.value, blockingImages: 1, blockers: [blocker] } };
		};
		const submit = vi.fn((body: SubmitExport) => exports.submit(body));
		api.exports.submit = submit;
		await mount(ExportPanel, { datasetId: 'robots' }, 'dataAdmin', api);
		const choice = page.getByRole('combobox', { name: 'Split for image-7' });
		await choice.selectOptions('val');
		const button = page.getByRole('button', { name: 'Export', exact: true });
		await expect.element(button).not.toHaveAttribute('aria-disabled', 'true');
		await expect.element(choice).toHaveValue('val');
		await page.getByRole('button', { name: 'Change numbering' }).click();
		await page.getByRole('button', { name: 'Move Ball up' }).click();
		await expect.element(page.getByRole('button', { name: 'Move Ball up' })).toHaveFocus();
		await expect.element(button).not.toHaveAttribute('aria-disabled', 'true');
		await button.click();
		await expect.poll(() => submit.mock.calls.length).toBe(1);
		const { options } = submit.mock.calls[0]![0];
		expect(options.splitChoices).toEqual({ 'image-7': 'val' });
		expect(options.classOrder?.map((entry) => entry.classId)).toEqual(['ball', 'robot']);
	});
});

describe('export blockers and late answers', () => {
	it('shows another blocker of an image whose split was chosen', async () => {
		const api = apiFor();
		const exports = { ...api.exports };
		api.exports.preview = async (dataset, options) => {
			const answer = await exports.preview(dataset, options);
			if (!answer.ok) return answer;
			const chosen = !!options.splitChoices?.['image-7'];
			const blocker = {
				reason: chosen ? 'unavailable_original' : 'split_conflict',
				imageId: 'image-7',
				target: chosen ? 'inspectImage' : 'splits',
				memberships: chosen ? [] : ['train', 'val']
			};
			return { ok: true, value: { ...answer.value, blockingImages: 1, blockers: [blocker] } };
		};
		await mount(ExportPanel, { datasetId: 'robots' }, 'dataAdmin', api);
		await page.getByRole('combobox', { name: 'Split for image-7' }).selectOptions('val');
		await expect
			.element(page.getByTestId('export-blockers'))
			.toHaveTextContent('What stops the export unavailable_original: image-7');
	});

	it('tells a late failure apart from the selection on screen', async () => {
		const api = apiFor();
		let fail = () => {};
		api.exports.submit = () =>
			new Promise((resolve) => {
				fail = () => resolve({ ok: false, failure: { kind: 'unreachable' } });
			});
		await mount(ExportPanel, { datasetId: 'robots' }, 'dataAdmin', api);
		const button = page.getByRole('button', { name: 'Export', exact: true });
		await expect.element(button).not.toHaveAttribute('aria-disabled', 'true');
		await button.click();
		await page.getByRole('checkbox', { name: 'Test', exact: true }).click();
		fail();
		await expect.element(button).not.toHaveAttribute('aria-busy');
		await expect
			.element(page.getByText('The export couldn’t start. Try again.'))
			.not.toBeInTheDocument();
		// Back at the selection it was about.
		await page.getByRole('checkbox', { name: 'Test', exact: true }).click();
		await expect.element(page.getByText('The export couldn’t start. Try again.')).toBeVisible();
	});
});

it('Activity keeps a newer completed job above an older running job', async () => {
	const api = apiFor();
	const jobs = [
		exportJob('new', { createdAtMs: 2000, phase: 'finished', outcome: 'completed' }),
		exportJob('old', { createdAtMs: 1000 })
	];
	api.jobs.list = () => Promise.resolve({ ok: true, value: jobs });
	await mount(SnapshotsPanel, { datasetId: 'robots' }, 'dataAdmin', api);
	await page.getByRole('button', { name: 'Activity: 1 running' }).click();
	const list = page.getByRole('list', { name: 'Activity' });
	await expect.element(list).toBeVisible();
	expect(Array.from(list.element().querySelectorAll('time'), (time) => time.dateTime)).toEqual([
		new Date(2000).toISOString(),
		new Date(1000).toISOString()
	]);
});

describe('snapshots', () => {
	it.each(['unmount', 'switch', 'revocation'])(
		'ignores a late snapshot after %s',
		async (change) => {
			const api = apiFor();
			const client = createQueryClient();
			const reply = Promise.withResolvers<Awaited<ReturnType<typeof api.snapshots.create>>>();
			const create = vi.fn(() => reply.promise);
			api.snapshots.create = create;
			const view = await render(DataHarness<{ datasetId: string }>, {
				component: SnapshotsPanel,
				inner: { datasetId: 'robots' },
				api,
				client,
				userId: 'first',
				catalog
			});
			await page.getByRole('button', { name: 'Create snapshot' }).click();
			expect(create).toHaveBeenCalledOnce();
			if (change === 'unmount') await view.unmount();
			else if (change === 'switch') await view.rerender({ userId: 'second' });
			else await view.rerender({ catalog: [] });

			const remember = vi.spyOn(client, 'setQueryData');
			const refresh = vi.spyOn(client, 'invalidateQueries');
			reply.resolve({
				ok: true,
				value: exportJob('snapshot-1', {
					kind: 'snapshot',
					phase: 'finished',
					outcome: 'completed'
				})
			});
			await reply.promise;
			expect(remember).not.toHaveBeenCalled();
			expect(refresh).not.toHaveBeenCalled();
		}
	);

	it('offers each file of a snapshot as a download', async () => {
		await mount(SnapshotsPanel, { datasetId: 'robots' });
		await page.getByRole('button', { name: /Files of the snapshot from 2 Nov 2026/ }).click();
		await page.getByRole('searchbox', { name: 'Find a file' }).fill('first round');
		await expect
			.element(page.getByRole('link', { name: 'notes/first round #1.json' }))
			.toHaveAttribute(
				'href',
				'/api/datasets/robots/snapshots/snapshot-2026-11-02/files/notes/first%20round%20%231.json'
			);
	});

	it('reports a failed snapshot as failed', async () => {
		const api = apiFor();
		let job = exportJob('snapshot-1', { kind: 'snapshot', cancelable: false });
		api.jobs.list = () => Promise.resolve({ ok: true, value: [job] });
		await mount(SnapshotsPanel, { datasetId: 'robots' }, 'dataAdmin', api);
		await expect.element(page.getByText('Creating the snapshot…').first()).toBeVisible();
		job = { ...job, phase: 'finished', outcome: 'failed' };
		await expect
			.element(page.getByText('The snapshot couldn’t be created. Try again.'))
			.toBeVisible();
		await expect.element(page.getByText('Snapshot created.')).not.toBeInTheDocument();
	});

	it('lists what a snapshot keeps and the existing snapshots', async () => {
		await mount(SnapshotsPanel, { datasetId: 'robots' });
		await expect.element(page.getByText('Event logs')).toBeVisible();
		await expect.element(page.getByText('Authentication state')).toBeVisible();
		await expect
			.element(page.getByRole('link', { name: /Archive of the snapshot from 1 Oct 2026/ }))
			.toBeVisible();
	});
});

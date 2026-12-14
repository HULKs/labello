import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi, type LabelloApi } from '#lib/api/client.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { createQueryClient, queryKeys } from '#lib/query.js';
import DataHarness from '#lib/test/DataHarness.svelte';
import QueueDiagnostics from './QueueDiagnostics.svelte';

it('distinguishes fallback from missing roles and removes the sample after access is revoked', async () => {
	const api = createLabelloApi({ fetch: scenarioFetch('workbench') });
	const ready = await api.queueDiagnostics('robots');
	if (!ready.ok || ready.value.status !== 'ready') throw new Error('Expected queue sample');
	const client = createQueryClient();
	let answer: Awaited<ReturnType<LabelloApi['queueDiagnostics']>> = ready;
	await render(DataHarness<{ datasetId: string }>, {
		component: QueueDiagnostics,
		inner: { datasetId: 'robots' },
		api: { ...api, queueDiagnostics: () => Promise.resolve(answer) },
		userId: 'admin',
		catalog: [{ datasetId: 'robots', name: 'Robots', roles: ['data_admin'], totalImages: 96 }],
		client
	});
	const region = page.getByRole('region', { name: 'Queue diagnostics' });
	await expect.element(region.getByText('2 of 6')).toBeVisible();
	await expect.element(region.getByText('7 of 10')).toBeVisible();
	for (const value of ['4 of 17', '46 min', '3 h 27 min', '38 s', '4.5'])
		await expect.element(region.getByText(value, { exact: true })).toBeVisible();
	await expect.element(region.getByText(/review exception/)).toBeVisible();
	await expect
		.element(region.getByRole('link', { name: 'Manage roles in People' }))
		.toHaveAttribute('href', '/datasets/robots/admin/people');
	const refresh = () =>
		client.invalidateQueries({ queryKey: queryKeys.dataset('admin', 'robots') });
	answer = { ok: true, value: { status: 'building', previous: ready.value.sample } };
	await refresh();
	await expect.element(region.getByText(/Previous counts/)).toBeVisible();
	answer = {
		ok: true,
		value: {
			status: 'ready',
			sample: {
				...ready.value.sample,
				configuredReviewers: 0,
				reviewCapacityBlockedImages: 17,
				noIndependentReviewerImages: 6
			}
		}
	};
	await refresh();
	await expect.element(region.getByText(/Nobody has the Reviewer role/)).toBeVisible();
	await expect.element(region.getByText(/review exception/)).not.toBeInTheDocument();
	answer = { ok: false, failure: { kind: 'unexpected', status: 401 } };
	await refresh();
	await expect.element(region.getByRole('alert')).toBeVisible();
	await expect.element(region.getByText('6 of 6')).not.toBeInTheDocument();
	answer = { ok: false, failure: { kind: 'unreachable' } };
	await refresh();
	await expect.element(region.getByText('6 of 6')).not.toBeInTheDocument();
	await expect.element(region.getByText('7 of 10')).not.toBeInTheDocument();
	answer = ready;
	await refresh();
	await expect.element(region.getByText('2 of 6')).toBeVisible();
});

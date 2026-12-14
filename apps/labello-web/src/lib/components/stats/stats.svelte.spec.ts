import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi } from '#lib/api/client.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken } from '#lib/dev/scenarios.js';
import DataHarness from '#lib/test/DataHarness.svelte';
import ActivityTab from './ActivityTab.svelte';
import LeaderboardTab from './LeaderboardTab.svelte';
import ProgressTab from './ProgressTab.svelte';
import PeerHistory from './PeerHistory.svelte';

const catalog = [
	{ datasetId: 'robots', name: 'Robot boxes', roles: ['data_admin' as const], totalImages: 96 }
];

function mount<Props extends Record<string, unknown>>(
	component: import('svelte').Component<Props>,
	inner: Props,
	scenario: 'dataAdmin' | 'statsUnsupported' = 'dataAdmin',
	api = createLabelloApi({
		fetch: scenarioFetch(scenario),
		csrfToken: () => scenarioCsrfToken
	})
) {
	return render(DataHarness<Props>, {
		component,
		inner,
		api,
		userId: 'scenario-admin',
		catalog
	});
}

describe('statistics', () => {
	it('leads Progress with the whole-image headline and names last blockers', async () => {
		await mount(ProgressTab, { datasetId: 'robots' });
		await expect
			.poll(() => page.getByTestId('progress-headline').query()?.textContent)
			.toContain('14 of 96 images fully labeled');
		await expect.element(page.getByRole('link', { name: 'Ball boxes' })).toBeVisible();
		await expect
			.element(page.getByRole('heading', { name: 'Last workflow on an image' }))
			.toBeVisible();
	});

	it('distinguishes no eligible pairs from zero and nearly complete workflows', async () => {
		await page.viewport(1024, 768);
		const api = createLabelloApi({ fetch: scenarioFetch('dataAdmin') });
		const summary = api.stats.summary.bind(api.stats);
		api.stats.summary = async (...args) => {
			const result = await summary(...args);
			if (result.ok)
				result.value.data.datasets[0]!.workflows = {
					none: { completed: 0, eligible: 0, percent: null },
					empty: { completed: 0, eligible: 10, percent: 0 },
					almost: { completed: 99999, eligible: 100000, percent: 99.999 }
				};
			return result;
		};
		await mount(ProgressTab, { datasetId: 'robots' }, 'dataAdmin', api);
		const table = page.getByRole('table', { name: 'Completion by workflow' });
		await expect
			.element(table.getByRole('row', { name: /none 0 0 Nothing eligible/ }))
			.toBeVisible();
		await expect.element(table.getByRole('row', { name: /empty 0 10 0.00%/ })).toBeVisible();
		await expect
			.element(table.getByRole('row', { name: /almost 99,999 100,000 >99.99%/ }))
			.toBeVisible();
	});

	it('names the podium tie and marks the signed-in person', async () => {
		await mount(LeaderboardTab, { datasetId: 'robots' });
		await expect.element(page.getByText('and 2 more tied')).toBeVisible();
		await expect
			.element(page.getByText('2 more people share the last podium place', { exact: false }))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByLabelText('2 more people share the last podium place'))
			.toBeVisible();
		await expect.element(page.getByText('Scenario admin (You)').first()).toBeInTheDocument();
	});

	it('explains unreadable scores instead of ranking them', async () => {
		await mount(LeaderboardTab, { datasetId: 'robots' }, 'statsUnsupported');
		await expect
			.element(page.getByRole('heading', { name: 'Scores can’t be shown' }))
			.toBeVisible();
	});

	it('opens All time in the first year of the selected contributor scope', async () => {
		const api = createLabelloApi({ fetch: scenarioFetch('dataAdmin') });
		const chart = api.stats.chart.bind(api.stats);
		api.stats.chart = async (q, signal) => {
			const result = await chart(q, signal);
			if (q.start === q.end && result.ok && result.value.data.series)
				result.value.data.series.earliestActivityDay = q.userId ? '2019-02-03' : '2016-05-01';
			return result;
		};
		await mount(ActivityTab, { datasetId: 'robots' }, 'dataAdmin', api);
		await expect
			.element(page.getByLabelText('UTC year').getByText('2019 UTC', { exact: true }))
			.toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Previous year' })).toBeDisabled();
		await page.getByRole('button', { name: 'Next year' }).click();
		await expect
			.element(page.getByLabelText('UTC year').getByText('2020 UTC', { exact: true }))
			.toBeVisible();
		await page.getByRole('radio', { name: 'Everyone' }).click();
		await expect
			.element(page.getByLabelText('UTC year').getByText('2016 UTC', { exact: true }))
			.toBeVisible();
	});

	it('preserves a manually chosen year when the earliest day arrives later', async () => {
		const api = createLabelloApi({ fetch: scenarioFetch('dataAdmin') });
		const chart = api.stats.chart.bind(api.stats);
		let release!: () => void;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		api.stats.chart = async (q, signal) => {
			const result = await chart(q, signal);
			if (q.start === q.end && result.ok && result.value.data.series) {
				await held;
				result.value.data.series.earliestActivityDay = '2018-07-14';
			}
			return result;
		};
		await mount(ActivityTab, { datasetId: 'robots' }, 'dataAdmin', api);
		await page.getByRole('button', { name: 'Previous year' }).click();
		await expect
			.element(page.getByLabelText('UTC year').getByText('2025 UTC', { exact: true }))
			.toBeVisible();
		release();
		await expect.element(page.getByText('Earliest activity: 2018-07-14 UTC.')).toBeVisible();
		await expect
			.element(page.getByLabelText('UTC year').getByText('2025 UTC', { exact: true }))
			.toBeVisible();
	});
	it('keeps at most four chart reads active when comparing everyone from all-time Activity', async () => {
		const api = createLabelloApi({ fetch: scenarioFetch('dataAdmin') });
		const chart = api.stats.chart.bind(api.stats);
		const active = new Set<object>();
		let history = false,
			peak = 0;
		api.stats.chart = (q, signal) => {
			if (!history || !signal) return chart(q, signal);
			const request = {};
			active.add(request);
			peak = Math.max(peak, active.size);
			return new Promise((_resolve, reject) =>
				signal.addEventListener(
					'abort',
					() => {
						active.delete(request);
						reject(new DOMException('Chart canceled', 'AbortError'));
					},
					{ once: true }
				)
			);
		};
		const overlay = await mount(ActivityTab, { datasetId: 'robots' }, 'dataAdmin', api);
		await expect.element(page.getByRole('region', { name: 'UTC activity calendar' })).toBeVisible();
		history = true;
		await page.getByRole('radio', { name: 'Everyone' }).click();
		await expect.poll(() => active.size).toBe(2);
		await page.getByRole('radio', { name: 'Contributor history' }).click();
		await page.getByText('Compare contributors (3 selected)').click();
		await page.getByRole('button', { name: 'Select all 37' }).click();
		await expect.poll(() => active.size).toBe(4);
		expect(peak).toBe(4);
		await overlay.unmount();
		expect(active.size).toBe(0);
	});
	it('waits for canceled transports to settle before starting a replacement selection', async () => {
		const upstream = scenarioFetch('dataAdmin');
		let hold = false,
			active = 0,
			peak = 0;
		let fail: (() => void) | undefined;
		const retiring: Array<() => void> = [];
		const api = createLabelloApi({
			fetch: (request) => {
				if (!hold || !new URL(request.url).pathname.endsWith('/statistics/chart'))
					return upstream(request);
				active++;
				peak = Math.max(peak, active);
				return new Promise<Response>((resolve, reject) => {
					fail ??= () => resolve(new Response(null, { status: 500 }));
					request.signal.addEventListener(
						'abort',
						() => retiring.push(() => reject(new DOMException('Chart canceled', 'AbortError'))),
						{ once: true }
					);
				}).finally(() => {
					active--;
				});
			}
		});
		const overlay = await mount(ActivityTab, { datasetId: 'robots' }, 'dataAdmin', api);
		await page.getByRole('radio', { name: 'Contributor history' }).click();
		await expect
			.element(page.getByRole('list', { name: 'Contributor values on selected day' }))
			.toBeVisible();
		await page.getByText('Compare contributors (3 selected)').click();
		hold = true;
		await page.getByRole('button', { name: 'Select all 37' }).click();
		await expect.poll(() => active).toBe(4);
		fail!();
		await expect.poll(() => active).toBe(3);
		await page.getByRole('checkbox').first().click();
		expect(active).toBe(3);
		for (const finish of retiring.splice(0)) finish();
		await expect.poll(() => active).toBe(4);
		expect(peak).toBe(4);
		await overlay.unmount();
		expect(retiring.length).toBe(4);
		for (const finish of retiring) finish();
		await expect.poll(() => active).toBe(0);
	});
	it('retires comparison requests on metric changes and on close', async () => {
		const api = createLabelloApi({ fetch: scenarioFetch('dataAdmin') });
		const chart = api.stats.chart.bind(api.stats);
		const held: AbortSignal[] = [];
		let hold = true;
		api.stats.chart = (q, signal) => {
			if (!hold) return chart(q, signal);
			if (!signal) throw new Error('Expected cancellable chart read');
			held.push(signal);
			return new Promise((_resolve, reject) =>
				signal.addEventListener(
					'abort',
					() => reject(new DOMException('Chart canceled', 'AbortError')),
					{ once: true }
				)
			);
		};
		const view = await mount(
			PeerHistory,
			{
				datasetId: 'robots',
				userId: 'scenario-admin',
				grantKey: 'robots',
				period: 'week' as const,
				start: '2026-05-27',
				end: '2026-06-02',
				serverDay: '2026-06-02'
			},
			'dataAdmin',
			api
		);
		await expect.poll(() => held.length).toBe(3);
		hold = false;
		await page.getByLabelText('History metric').selectOptions('labeled');
		await expect
			.element(page.getByRole('list', { name: 'Contributor values on selected day' }))
			.toBeVisible();
		expect(held.every((s) => s.aborted)).toBe(true);
		hold = true;
		await page.getByLabelText('History metric').selectOptions('acceptance');
		await expect.poll(() => held.length).toBe(6);
		await expect
			.element(page.getByRole('list', { name: 'Contributor values on selected day' }))
			.not.toBeInTheDocument();
		await view.unmount();
		expect(held.every((s) => s.aborted)).toBe(true);
	});
	it('never shows one metric’s or person’s values under another label', async () => {
		const api = createLabelloApi({
			fetch: scenarioFetch('dataAdmin'),
			csrfToken: () => scenarioCsrfToken
		});
		const stats = { ...api.stats };
		api.stats.rankings = (query) =>
			query.metric === 'score' ? stats.rankings(query) : new Promise(() => {});
		const leaderboard = await mount(LeaderboardTab, { datasetId: 'robots' }, 'dataAdmin', api);
		await expect.element(page.getByTestId('podium')).toBeVisible();
		await page.getByRole('combobox', { name: 'Ranked by' }).selectOptions('labeled');
		await expect.element(page.getByText('Loading statistics…')).toBeVisible();
		await expect.element(page.getByTestId('podium')).not.toBeInTheDocument();
		await leaderboard.unmount();

		api.stats.chart = (query) => (query.userId ? stats.chart(query) : new Promise(() => {}));
		await mount(ActivityTab, { datasetId: 'robots' }, 'dataAdmin', api);
		await expect.element(page.getByRole('list', { name: 'Daily activity' })).toBeVisible();
		await page.getByRole('radio', { name: 'Everyone' }).click();
		await expect
			.element(page.getByRole('list', { name: 'Daily activity' }))
			.not.toBeInTheDocument();
	});
});

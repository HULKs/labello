import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi } from '#lib/api/client.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken } from '#lib/dev/scenarios.js';
import DataHarness from '#lib/test/DataHarness.svelte';
import LeaderboardTab from './LeaderboardTab.svelte';
import ProgressTab from './ProgressTab.svelte';

const catalog = [
	{ datasetId: 'robots', name: 'Robot boxes', roles: ['data_admin' as const], totalImages: 96 }
];

function mount<Props extends Record<string, unknown>>(
	component: import('svelte').Component<Props>,
	inner: Props,
	scenario: 'dataAdmin' | 'statsUnsupported' = 'dataAdmin'
) {
	const api = createLabelloApi({
		fetch: scenarioFetch(scenario),
		csrfToken: () => scenarioCsrfToken
	});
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
});

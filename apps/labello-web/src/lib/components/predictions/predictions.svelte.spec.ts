import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi } from '#lib/api/client.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken } from '#lib/dev/scenarios.js';
import DataHarness from '#lib/test/DataHarness.svelte';
import PredictionsPanel from './PredictionsPanel.svelte';

describe('predictions', () => {
	it('explains a server without a prediction service and keeps Generate unavailable', async () => {
		const api = createLabelloApi({
			fetch: scenarioFetch('dataAdmin'),
			csrfToken: () => scenarioCsrfToken
		});
		// The harness session reports no prediction service.
		await render(DataHarness<{ datasetId: string }>, {
			component: PredictionsPanel,
			inner: { datasetId: 'robots' },
			api,
			userId: 'scenario-admin',
			catalog: [
				{ datasetId: 'robots', name: 'Robot boxes', roles: ['data_admin'], totalImages: 96 }
			]
		});
		await expect
			.element(page.getByRole('heading', { name: 'No prediction service' }))
			.toBeVisible();
		await expect.element(page.getByText('Paused')).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Generate predictions' }))
			.toHaveAccessibleDescription('This server has no prediction service.');
	});
});

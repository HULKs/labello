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

	it('says why a workflow isn’t ready without it being chosen', async () => {
		const api = createLabelloApi({
			fetch: scenarioFetch('dataAdmin'),
			csrfToken: () => scenarioCsrfToken
		});
		const predictions = { ...api.predictions };
		api.predictions.list = async (datasetId) => {
			const answer = await predictions.list(datasetId);
			if (!answer.ok) return answer;
			const value = answer.value.map((row, index) =>
				index === 0
					? {
							...row,
							preparation: {
								status: 'failed' as const,
								reason: { imagesUnavailable: { count: 3 } }
							}
						}
					: row
			);
			return { ok: true, value };
		};
		await render(DataHarness<{ datasetId: string }>, {
			component: PredictionsPanel,
			inner: { datasetId: 'robots' },
			api,
			userId: 'scenario-admin',
			catalog: []
		});
		await expect
			.element(page.getByRole('checkbox', { name: /Preparation failed/ }))
			.not.toBeChecked();
		await expect.element(page.getByText('3 images can’t be read')).toBeVisible();
		await expect
			.element(page.getByText('Predictions are paused for Robot pose with model pose-small'))
			.toBeVisible();
	});
});

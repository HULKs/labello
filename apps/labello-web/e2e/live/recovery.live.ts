import { expect, test, type Locator, type Page } from '@playwright/test';
import { openWorkflow, openWorkflowForm, signInAndSeed, uniqueDataset } from './seed';

// A background revalidation can arrive between showing an error and activating Retry.
// Let the real response through only once the user has clicked, even if the button rerenders.
async function failUntilRetry(page: Page, path: string) {
	let outage: 'active' | 'waitingForClick' | 'recovered' = 'active';
	await page.route(path, async (route) => {
		if (
			outage === 'waitingForClick' &&
			(await page.evaluate(() => document.documentElement.dataset.retryActivated === 'true'))
		)
			outage = 'recovered';
		if (outage === 'recovered') await route.continue();
		else await route.abort();
	});
	return async (button: Locator) => {
		await page.evaluate(() => {
			delete document.documentElement.dataset.retryActivated;
			document.addEventListener(
				'click',
				() => {
					document.documentElement.dataset.retryActivated = 'true';
				},
				{ capture: true, once: true }
			);
		});
		outage = 'waitingForClick';
		await button.click();
	};
}

test('About recovers an unavailable server version before sign-in', async ({ page }) => {
	const build = '**/api/build-information';
	const retryBuild = await failUntilRetry(page, build);
	await page.goto('/about');
	const server = page.getByRole('region', { name: 'Server', exact: true });
	await expect(server).toContainText('Couldn’t reach the server to read its version.');
	await retryBuild(server.getByRole('button', { name: 'Check again' }));
	await expect(server.getByRole('button', { name: 'Check again' })).toHaveCount(0);
	await expect(server).toContainText(/Development build|Release/);
});

test('catalog, configuration and working preview recover on the same screen', async ({ page }) => {
	const datasetId = uniqueDataset('read-recovery');
	await signInAndSeed(page, datasetId);
	const catalog = '**/api/datasets';
	const retryCatalog = await failUntilRetry(page, catalog);
	await page.goto('/datasets');
	await expect(page.getByRole('heading', { name: 'Couldn’t load your datasets' })).toBeVisible();
	await retryCatalog(page.getByRole('button', { name: 'Try again' }));
	await expect(page.getByText('Playwright', { exact: true }).first()).toBeVisible();

	const configuration = `**/api/datasets/${datasetId}/configuration`;
	const retryConfiguration = await failUntilRetry(page, configuration);
	await page.goto(`/datasets/${datasetId}/admin/overview`);
	const error = page
		.getByRole('alert')
		.filter({ hasText: 'Couldn’t load this dataset’s settings.' });
	await expect(error).toBeVisible();
	await retryConfiguration(error.getByRole('button', { name: 'Try again' }));
	await expect(page.getByLabel('Dataset name')).toHaveValue('Playwright');

	await openWorkflowForm(page, datasetId);
	const preview = '**/encoded-preview?*';
	const retryPreview = await failUntilRetry(page, preview);
	const failedPreview = page.waitForEvent('requestfailed', {
		predicate: (request) => new URL(request.url()).pathname.endsWith('/encoded-preview')
	});
	await openWorkflow(page);
	await failedPreview;
	const picture = page.getByRole('application', { name: 'Annotation canvas' });
	const failed = picture.getByRole('alert');
	await expect(failed).toBeVisible();
	await retryPreview(failed.getByRole('button'));
	await expect(picture.locator('img')).toBeVisible();
});

import { expect, test, type Page } from '@playwright/test';
import { contentOverflow, viewports } from './viewports.js';

const generate = (page: Page) => page.getByRole('button', { name: 'Generate predictions' });
const summary = (page: Page) => page.getByTestId('prediction-summary');
const notifications = (page: Page) => page.getByRole('list', { name: 'Notifications' });
const runs = (page: Page) => page.getByRole('list', { name: 'Recent runs' });

async function openPredictions(page: Page, scenario = 'dataAdmin') {
	await page.goto(`/datasets/robots/admin/automation?scenario=${scenario}`);
	// Like the conversion panel, this route can open first on a cold Vite shard.
	await expect(page.getByRole('heading', { level: 2, name: 'Predictions' })).toBeVisible({
		timeout: 15_000
	});
	await expect(page.getByTestId('prediction-state')).toHaveText('Matches the selection.');
}

test.describe('predictions', () => {
	test.use({ viewport: { width: 1440, height: 1000 } });

	test('estimates the prepared workflows and generates with one action', async ({ page }) => {
		await openPredictions(page);
		await expect(page.getByRole('checkbox', { name: /Robot boxes/ })).toBeChecked();
		await expect(page.getByRole('checkbox', { name: /Robot pose/ })).not.toBeChecked();
		await expect(summary(page)).toContainText(/Images\s*27/);
		await expect(summary(page)).toContainText(/To generate\s*21/);
		await generate(page).click();
		await expect(notifications(page).getByText('Generating predictions.')).toBeVisible();
		await expect(runs(page).getByRole('listitem').first()).toContainText(
			'19 generated, 2 empty, 0 skipped, 0 failed',
			{ timeout: 15_000 }
		);
	});

	test('a paused workflow shows its blocker inline and stops Generate', async ({ page }) => {
		await openPredictions(page);
		await page.getByRole('checkbox', { name: /Robot pose/ }).check();
		await expect(
			page.getByText('Predictions are paused for Robot pose with model pose-small')
		).toBeVisible();
		await expect(generate(page)).toHaveAccessibleDescription(
			'Resolve what stops generation first.'
		);
		await page.getByRole('checkbox', { name: /Robot pose/ }).uncheck();
		await page.getByRole('checkbox', { name: /Robot boxes/ }).uncheck();
		await page.getByRole('checkbox', { name: /Ball boxes/ }).uncheck();
		await expect(generate(page)).toHaveAccessibleDescription('Choose at least one workflow.');
	});

	test('a moved dataset is estimated again silently when nothing changed', async ({ page }) => {
		await openPredictions(page, 'predictionsStale');
		await generate(page).click();
		await expect(notifications(page).getByText('Generating predictions.')).toBeVisible();
		await expect(page.getByText('The estimate changed')).toHaveCount(0);
	});
});

test.describe('activity', () => {
	test.use({ viewport: { width: 1440, height: 1000 } });

	test('the header counts running jobs and links each to its screen', async ({ page }) => {
		await openPredictions(page);
		const indicator = page.getByRole('button', { name: /^Activity/ });
		await expect(indicator).toHaveAccessibleName('Activity: nothing running');
		await generate(page).click();
		await expect(indicator).toHaveAccessibleName('Activity: 1 running');
		await indicator.click();
		const panel = page.getByRole('dialog', { name: 'Activity' });
		await expect(panel.getByRole('link', { name: 'Predictions in Robot boxes' })).toBeVisible();
		await expect(
			panel.getByRole('link', { name: 'Export in Robot boxes' }).first()
		).toHaveAttribute('href', '/datasets/robots/admin/exports');
		await page.keyboard.press('Escape');
		await expect(panel).toBeHidden();
		await expect(indicator).toBeFocused();
		await expect(indicator).toHaveAccessibleName('Activity: nothing running', { timeout: 15_000 });
	});

	test('phones reach Activity and its links', async ({ page }) => {
		await page.setViewportSize({ width: 320, height: 640 });
		await openPredictions(page);
		await generate(page).click();
		await page.getByRole('button', { name: 'Activity: 1 running' }).click();
		const panel = page.getByRole('dialog', { name: 'Activity' });
		await expect(panel.getByRole('link', { name: 'Predictions in Robot boxes' })).toBeVisible();
		expect(await page.evaluate(contentOverflow)).toBeLessThanOrEqual(0);
		await panel.getByRole('link', { name: 'Export in Robot boxes' }).first().click();
		await expect(page).toHaveURL(/admin\/exports/);
	});

	test('accounts that start no jobs see no indicator', async ({ page }) => {
		await page.goto('/datasets?scenario=claimed');
		await expect(page.getByRole('heading', { level: 1, name: 'Datasets' })).toBeVisible();
		await expect(page.getByTestId('activity-indicator')).toHaveCount(0);
	});
});

for (const viewport of viewports) {
	test.describe(`predictions at ${viewport.name}`, () => {
		test.use({
			viewport: { width: viewport.width, height: viewport.height },
			deviceScaleFactor: viewport.deviceScaleFactor
		});

		test('the panel reflows without horizontal scrolling', async ({ page }) => {
			await openPredictions(page);
			expect(await page.evaluate(contentOverflow)).toBeLessThanOrEqual(0);
		});
	});
}

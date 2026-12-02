import { expect, test } from '@playwright/test';
import { seedBox, seedDataset } from './data-seed';
import { ok, signIn } from './seed';

test('Inspect lists real images, opens one with its history and flags a linked image outside the filters', async ({
	page
}) => {
	await signIn(page);
	const datasetId = 'inspect-live';
	const ids = await seedDataset(page, datasetId, 3);
	await seedBox(page, datasetId, ids[1]!, 'ann_inspect');

	await page.goto(`/datasets/${datasetId}/inspect?view=grid`);
	const results = page.getByTestId('inspect-results');
	await expect(page.getByTestId('inspect-count')).toHaveText('3 images');
	await results.locator(`[data-image-id="${ids[1]}"]`).click();
	const detail = page.getByTestId('inspect-detail');
	await expect(detail.getByRole('heading', { level: 2 }).first()).toBeFocused();
	await expect(detail.getByRole('heading', { name: 'Workflow status' })).toBeVisible();
	await expect(detail.getByText('Ball boxes').first()).toBeVisible();
	await expect(detail.getByRole('list', { name: 'History' }).getByRole('listitem')).not.toHaveCount(
		0
	);

	// The admin table reads real metadata, and filters round-trip through the URL.
	await detail.getByRole('button', { name: 'Close image' }).click();
	await page.getByRole('radio', { name: 'Table' }).click();
	await expect(page.getByRole('columnheader', { name: 'Path' })).toBeVisible();
	await page.getByRole('searchbox', { name: 'Search images' }).fill('frame_0003');
	await expect(page.getByTestId('inspect-count')).toHaveText('1 image');
	await expect(page).toHaveURL(/q=frame_0003/);

	// A deep link to an image outside the filter keeps it open and says so.
	await page.goto(`/datasets/${datasetId}/inspect?q=${ids[1]}&image=${ids[0]}`);
	await expect(page.getByTestId('inspect-count')).toHaveText('1 image');
	await expect(page.getByTestId('outside-results')).toContainText('Not in the current results');
	expect(await ok(page, 'GET', `/datasets/${datasetId}/inspect/${ids[0]}/timeline`)).toBeTruthy();
});

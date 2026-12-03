import { expect, test } from '@playwright/test';
import { seedBox, seedDataset } from './data-seed';
import { ok, signIn } from './seed';
import { yoloFolder } from '../folders';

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

test('Statistics counts real images, ranks and lists activity from the server reads', async ({
	page
}) => {
	await signIn(page);
	const datasetId = 'stats-live';
	await seedDataset(page, datasetId, 3);

	await page.goto(`/datasets/${datasetId}/inspect?stats=${datasetId}`);
	const dialog = page.getByRole('dialog', { name: 'Statistics' });
	// The first read starts the server's scan; the view polls until it is ready.
	await expect(dialog.getByTestId('progress-headline')).toContainText(
		'0 of 3 images fully labeled',
		{ timeout: 15_000 }
	);
	await expect(dialog.getByText('3 images have one workflow left.')).toBeVisible();
	await expect(dialog.getByTestId('progress-pairs')).toContainText(
		'0 of 3 eligible image–workflow pairs complete'
	);
	await expect(
		dialog
			.getByRole('table', { name: 'Last workflow left, by workflow and next action' })
			.getByRole('link', { name: 'Ball boxes' })
	).toBeVisible();

	await dialog.getByRole('tab', { name: 'Leaderboard' }).click();
	await expect(dialog.getByRole('heading', { name: 'No one is ranked yet' })).toBeVisible();
	await dialog.getByRole('tab', { name: 'Activity' }).click();
	// No one has confirmed work yet, so the server sends no daily series.
	await expect(dialog.getByText('Nothing was recorded in this range.')).toBeVisible();

	await dialog.getByLabel('Statistics scope').selectOption('all');
	await dialog.getByRole('tab', { name: 'Progress' }).click();
	await expect(
		dialog
			.getByRole('table', { name: 'Workflow assignment completion by dataset' })
			.getByRole('link', { name: 'Live stats-live' })
	).toBeVisible();
});

test('Import uploads a real YOLO folder, checks it live and creates the dataset with one action', async ({
	page
}, info) => {
	await signIn(page);
	await page.goto('/datasets/new');
	await page
		.getByTestId('folder-input')
		.setInputFiles(yoloFolder(info.outputPath('folders'), 'live_pitch', 4));
	await expect(page).toHaveURL(/\/imports\//);
	const view = page.getByTestId('import-panel');
	await expect(view.getByText('All files uploaded.')).toBeVisible({ timeout: 30_000 });
	await expect(view.getByRole('textbox', { name: 'Name' })).not.toHaveValue('');
	await view.getByRole('textbox', { name: 'ID' }).fill('live-import');
	await view.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
	await expect(view.getByTestId('check-state')).toHaveText('Checked against the uploaded files.', {
		timeout: 30_000
	});
	await expect(view.getByRole('table', { name: 'Class mapping' })).toBeVisible();
	await expect(view.getByTestId('summary')).toContainText(/Images\s*4/);
	await page.getByRole('button', { name: 'Import dataset' }).click();
	await expect(page).toHaveURL(/\/datasets\/live-import/, { timeout: 60_000 });
	expect(await ok(page, 'GET', '/datasets/live-import/inspect')).toBeTruthy();
});

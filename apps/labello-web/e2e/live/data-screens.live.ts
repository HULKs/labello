import { expect, test } from '@playwright/test';
import { seedBox, seedDataset } from './data-seed';
import { ok, signIn } from './seed';
import { checkPredictionScopes, checkUnboundReset } from './prediction-scope';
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
	await expect(detail.getByLabel('Committed annotations').locator('[data-glyph]')).toBeVisible();
	await expect(
		detail.getByRole('region', { name: 'Workflow status' }).getByText('Ball boxes', { exact: true })
	).toBeVisible();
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
	await expect(dialog.getByRole('link', { name: /1 remaining/ })).toHaveCount(3);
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

test('a named contributor’s chart and calendar match the scoped server history', async ({
	page
}) => {
	await signIn(page);
	const datasetId = 'stats-peers';
	const [image] = await seedDataset(page, datasetId, 1);
	await seedBox(page, datasetId, image!, 'peer-box');
	await ok(page, 'POST', '/datasets/' + datasetId + '/images/' + image + '/admin/events', {
		json: {
			payload: {
				kind: 'review_recorded',
				review: {
					reviewId: 'peer-review',
					target: { targetType: 'annotation_version', annotation_id: 'peer-box', version: 1 },
					reviewerUserId: 'fixture-reviewer',
					decision: 'approved',
					timestamp: new Date().toISOString(),
					comment: null
				}
			}
		}
	});
	await page.goto('/datasets/' + datasetId + '/inspect?stats=' + datasetId);
	const dialog = page.getByRole('dialog', { name: 'Statistics' });
	await dialog.getByRole('tab', { name: 'Leaderboard' }).click();
	await dialog.getByLabel('Ranked by').selectOption('reviewed');
	await dialog.getByLabel('Period').selectOption('week');
	await expect(dialog.getByTestId('podium')).toContainText('fixture-reviewer');
	await dialog.getByRole('tab', { name: 'Activity' }).click();
	await dialog.getByRole('radio', { name: 'Contributor history' }).click();
	await expect(dialog.getByLabel('History metric')).toHaveValue('reviewed');
	const legend = dialog.getByRole('list', { name: 'Contributor values on selected day' });
	await expect(legend.getByRole('listitem').filter({ hasText: 'fixture-reviewer' })).toContainText(
		/fixture-reviewer\s+1/
	);
	await dialog.getByRole('radio', { name: 'Calendar' }).click();
	await dialog.getByRole('radio', { name: 'Contributor', exact: true }).click();
	await dialog
		.getByRole('combobox', { name: 'Contributor', exact: true })
		.selectOption('fixture-reviewer');
	const calendar = dialog.getByRole('region', { name: 'UTC activity calendar' });
	await expect(calendar).toContainText('1 confirmed item · 0 labeled · 1 reviewed');
	await calendar.getByRole('button', { name: 'Previous day' }).click();
	await expect(calendar).toContainText('0 confirmed items · 0 labeled · 0 reviewed');
	await dialog.getByLabel('Statistics scope').selectOption('all');
	await expect(dialog.getByRole('radio', { name: 'My activity' })).toBeChecked();
	await dialog.getByRole('radio', { name: 'Contributor history' }).click();
	await expect(legend.getByRole('listitem').first()).toBeVisible();
});
test('Import uploads a real YOLO folder, checks it live and creates the dataset with one action', async ({
	page
}, info) => {
	await signIn(page);
	await page.goto('/datasets/new');
	await page
		.getByTestId('folder-input')
		.setInputFiles(yoloFolder(info.outputPath('folders'), 'live_pitch', 4, 1));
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

test('Export previews and downloads a finished imported dataset; a snapshot joins the catalog', async ({
	page
}, info) => {
	await signIn(page);
	// Final ground truth makes every imported image finished, so it can be exported.
	await page.goto('/datasets/new');
	await page
		.getByTestId('folder-input')
		.setInputFiles(yoloFolder(info.outputPath('folders'), 'live_final', 4));
	const view = page.getByTestId('import-panel');
	await expect(view.getByText('All files uploaded.')).toBeVisible({ timeout: 30_000 });
	await view.getByRole('textbox', { name: 'ID' }).fill('live-export');
	await view.getByRole('radio', { name: 'Final ground truth' }).click();
	await view.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
	await view.getByRole('checkbox', { name: /Every object of these classes/ }).check();
	await expect(view.getByTestId('check-state')).toHaveText('Checked against the uploaded files.', {
		timeout: 30_000
	});
	await page.getByRole('button', { name: 'Import dataset' }).click();
	await expect(page).toHaveURL(/\/datasets\/live-export/, { timeout: 60_000 });

	await page.goto('/datasets/live-export/admin/exports');
	await expect(page.getByTestId('export-preview-state')).toHaveText('Matches the options above.', {
		timeout: 15_000
	});
	await expect(page.getByTestId('export-summary')).toContainText(/Images\s*4/);
	await page.getByRole('button', { name: 'Export', exact: true }).click();
	const row = page.getByRole('list', { name: 'Recent exports' }).getByRole('listitem').first();
	await expect(row).toContainText('Ready', { timeout: 30_000 });
	const href = await row.getByRole('link', { name: /Download export/ }).getAttribute('href');
	expect(href).toMatch(/^\/api\/datasets\/live-export\/exports\/[^/]+\/download$/);
	const download = await page.request.get(href!);
	expect(download.status()).toBe(200);
	expect(download.headers()['content-type']).toContain('zip');

	await page.goto('/datasets/live-export/admin/snapshots');
	const table = page.getByRole('table', { name: 'Snapshots' });
	await expect(page.getByText('No snapshots yet.')).toBeVisible();
	await page.getByRole('button', { name: 'Create snapshot' }).click();
	await expect(table.getByRole('row')).toHaveCount(2, { timeout: 30_000 });
	const archive = await table
		.getByRole('link', { name: /Archive of the snapshot/ })
		.getAttribute('href');
	expect((await page.request.get(archive!)).status()).toBe(200);
});

test('Predictions reflect the configured service; Activity lists real jobs', async ({ page }) => {
	await signIn(page);
	const datasetId = 'predictions-live';
	await seedDataset(page, datasetId, 2);
	if (process.env.LABELLO_E2E_PREDICTIONS === '1') {
		await checkPredictionScopes(page);
		await checkUnboundReset(page);
	} else {
		await page.goto(`/datasets/${datasetId}/admin/automation`);
		await expect(page.getByRole('heading', { name: 'No prediction service' })).toBeVisible();
		await expect(
			page.getByText('No workflow of this dataset is bound to a prediction model.')
		).toBeVisible();
		await expect(page.getByRole('button', { name: 'Generate predictions' })).toHaveAttribute(
			'aria-disabled',
			'true'
		);
	}

	await page.goto(`/datasets/${datasetId}/admin/snapshots`);
	await page.getByRole('button', { name: 'Create snapshot' }).click();
	await expect(page.getByRole('table', { name: 'Snapshots' }).getByRole('row')).toHaveCount(2, {
		timeout: 30_000
	});
	await page.getByRole('button', { name: /^Activity/ }).click();
	await expect(
		page
			.getByRole('dialog', { name: 'Activity' })
			.getByRole('link', { name: `Snapshot in Live ${datasetId}` })
	).toHaveAttribute('href', `/datasets/${datasetId}/admin/snapshots`);
});

test('Create an empty dataset and import from a granted server folder', async ({ page }) => {
	await signIn(page);
	await page.goto('/datasets/new');
	await page.getByRole('radio', { name: 'Empty' }).click();
	await page.getByRole('textbox', { name: 'Name' }).fill('Empty season');
	await page.getByRole('button', { name: 'Create dataset' }).click();
	await expect(page).toHaveURL(/datasets\/empty-season/);
	await page.goto('/datasets/new');
	await page.getByRole('radio', { name: 'On the server' }).click();
	await page.getByLabel('Folder within root').fill('training');
	await page.getByRole('button', { name: 'Open folder' }).click();
	const view = page.getByTestId('import-panel');
	await expect(view.getByRole('textbox', { name: 'Name' })).toHaveValue('training');
	await view
		.getByRole('textbox', { name: 'Where the labels come from' })
		.fill('Synthetic server folder');
	await view.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
	await view.getByRole('button', { name: 'Import dataset' }).click();
	await expect(page).toHaveURL(/datasets\/training/, { timeout: 60000 });
});

test('COCO server import explains a rejected image path and publishes after recovery', async ({
	page
}) => {
	await signIn(page);
	await page.goto('/datasets/new');
	await page.getByRole('radio', { name: 'On the server' }).click();
	const folders = page.getByRole('button', { name: 'Browse server folders' });
	await folders.focus();
	await page.keyboard.press('Enter');
	const root = page.getByRole('dialog', { name: 'Browse server folders' });
	await root.getByRole('button', { name: 'coco/', exact: true }).click();
	await root.getByRole('button', { name: 'Choose this folder' }).click();
	await expect(folders).toBeFocused();
	await expect(page.getByLabel('Folder within root')).toHaveValue('coco');
	await page.getByRole('button', { name: 'Open folder' }).click();
	const view = page.getByTestId('import-panel');
	const image = view.getByRole('textbox', { name: /Image file for/ });
	await expect(image).toBeVisible();
	await page.reload();
	await expect(image).toHaveAccessibleDescription(/configured import root.*coco\/images\/ball.png/);
	await view
		.getByRole('textbox', { name: 'Where the labels come from' })
		.fill('Synthetic COCO fixtures');
	await view.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
	await image.fill('images/ball.png');
	await expect(image).toHaveAttribute('aria-invalid', 'true');
	await expect(image).toHaveAccessibleDescription(/server could not use this source selection/);
	await view.getByRole('button', { name: 'Browse staged descriptors' }).click();
	const descriptors = page.getByRole('dialog', { name: 'Browse staged descriptors' });
	await descriptors.getByRole('button', { name: 'coco/', exact: true }).click();
	await descriptors.getByRole('button', { name: 'annotations/', exact: true }).click();
	await descriptors.getByRole('button', { name: /\.json$/ }).click();
	await view.getByRole('button', { name: /Browse images for/ }).click();
	const images = page.getByRole('dialog', { name: /Browse images for/ });
	await images.getByRole('button', { name: 'coco/', exact: true }).click();
	await images.getByRole('button', { name: 'images/', exact: true }).click();
	await images.getByRole('button', { name: 'ball.png', exact: true }).click();
	await expect(image).toHaveValue('coco/images/ball.png');
	await expect(view.getByTestId('check-state')).toHaveText('Checked against the uploaded files.');
	await page.reload();
	await expect(image).toHaveValue('coco/images/ball.png');
	await view.getByRole('button', { name: 'Import dataset' }).click();
	await expect(page).toHaveURL(/datasets\/coco/);
});

test('indexed images link to Inspect before any workflow is enabled', async ({ page }) => {
	await signIn(page);
	const datasetId = 'progress-no-workflow';
	const [imageId] = await seedDataset(page, datasetId, 1);
	const meta = (await ok(page, 'GET', `/datasets/${datasetId}/admin`)) as {
		tasks: Array<{ enabled: boolean }>;
	};
	await ok(page, 'PUT', `/datasets/${datasetId}/admin`, {
		json: { ...meta, tasks: meta.tasks.map((task) => ({ ...task, enabled: false })) }
	});
	await page.goto(`/datasets/${datasetId}/inspect?stats=${datasetId}`);
	const link = page
		.getByRole('dialog', { name: 'Statistics' })
		.getByRole('link', { name: /No enabled workflows/ });
	await expect(link).toHaveAttribute('href', `/datasets/${datasetId}/inspect?image=${imageId}`);
	await link.click();
	await expect(page.getByTestId('inspect-detail')).toHaveAttribute('data-image-id', imageId!);
});

test('Inspect distinguishes same-color legacy box classes by glyph and accessible name', async ({
	page
}) => {
	await signIn(page);
	const datasetId = 'inspect-glyphs';
	const [imageId] = await seedDataset(page, datasetId, 1);
	const meta = (await ok(page, 'GET', `/datasets/${datasetId}/admin`)) as {
		labelClasses: Array<{ classId: string; name: string; color: string }>;
		tasks: Array<{ taskId: string; name: string; classIds: string[] }>;
	};
	const ball = meta.labelClasses[0]!,
		task = meta.tasks[0]!;
	await ok(page, 'PUT', `/datasets/${datasetId}/admin`, {
		json: {
			...meta,
			labelClasses: [ball, { ...ball, classId: 'marker', name: 'Field marker', color: '#7CCBFF' }],
			tasks: [task, { ...task, taskId: 'marker-boxes', classIds: ['marker'], name: 'Marker boxes' }]
		}
	});
	await seedBox(page, datasetId, imageId!, 'ball-box');
	await seedBox(page, datasetId, imageId!, 'marker-box', {
		workflow: 'marker-boxes',
		classId: 'marker',
		x: 0.02
	});
	// New configurations validate color distance. Replay a legacy palette on the schema read.
	await page.route(`**/api/datasets/${datasetId}`, async (route) => {
		const response = await route.fetch();
		const schema = (await response.json()) as { labelClasses: Array<{ color: string }> };
		await route.fulfill({
			response,
			json: {
				...schema,
				labelClasses: schema.labelClasses.map((entry) => ({ ...entry, color: ball.color }))
			}
		});
	});
	await page.goto(`/datasets/${datasetId}/inspect?image=${imageId}`);
	const overlay = page.getByRole('group', { name: 'Committed annotations' });
	for (const [id, name, shape] of [
		['ball', 'Ball', 'circle'],
		['marker', 'Field marker', 'square']
	] as const) {
		await expect(overlay.getByRole('img', { name, exact: true })).toBeVisible();
		const glyph = overlay.locator(`[data-class-id="${id}"] [data-glyph]`);
		await expect(glyph).toHaveAttribute('data-glyph', shape);
		const size = await glyph.evaluate((el: SVGSVGElement) => {
			const matrix = el.getScreenCTM()!;
			return [el.viewBox.baseVal.width * matrix.a, el.viewBox.baseVal.height * matrix.d];
		});
		expect(size[0]).toBeCloseTo(10, 1);
		expect(size[1]).toBeCloseTo(10, 1);
		await expect(glyph.locator('path')).toHaveAttribute('stroke', '#000000');
		await expect(glyph.locator('path')).toHaveAttribute('fill', ball.color.toLowerCase());
	}
	const panel = page.getByTestId('inspect-detail');
	await panel.getByText('Overlays', { exact: true }).click();
	const workflow = panel.getByRole('checkbox', { name: /Marker boxes/ });
	await workflow.uncheck();
	await expect(overlay.getByRole('img', { name: 'Field marker' })).toHaveCount(0);
	await expect(overlay.getByRole('img', { name: 'Ball', exact: true })).toBeVisible();
	await panel.getByRole('checkbox', { name: 'Bounding boxes', exact: true }).uncheck();
	await workflow.check();
	await expect(overlay).toHaveCount(0);
	await panel.getByRole('checkbox', { name: 'Bounding boxes', exact: true }).check();
	await expect(overlay.getByRole('img')).toHaveCount(2);
});

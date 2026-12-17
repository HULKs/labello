import { expect, test, type Request } from '@playwright/test';
import type { ImportDraft, ImportEdit } from '../../src/lib/api/contract';
import { seedBox, seedDataset } from './data-seed';
import { ok, send, signIn, uniqueDataset } from './seed';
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
	const marked = results.locator(`[data-image-id="${ids[1]}"]`);
	const overlay = marked.getByTestId('thumbnail-marks');
	await expect(overlay).toBeVisible();
	// The committed box stays sharp even though its source is only 17 px wide.
	await expect
		.poll(() =>
			overlay.evaluate((node: HTMLCanvasElement) => {
				const width = node.getBoundingClientRect().width;
				return node.width > 17 && node.width === Math.round(width * devicePixelRatio);
			})
		)
		.toBe(true);
	await expect(results.getByTestId('thumbnail-marks')).toHaveCount(1);
	// The three fixtures are 16, 17 and 18 pixels wide, each 12 pixels high.
	// Use the filename because the committed edit changes the display order.
	const wide = results.getByRole('link', { name: 'frame_0003.png' });
	const aspect = () =>
		wide.evaluate((link) => {
			const { width, height } = link.getBoundingClientRect();
			return width / height;
		});
	await expect.poll(aspect).toBeCloseTo(18 / 12, 2);
	// A real edit invalidates cached marks, but the opening stream sync does not.
	await seedBox(page, datasetId, ids[2]!, 'ann_later');
	const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
	await expect(refresh).toBeVisible();
	await expect(results.getByTestId('thumbnail-marks')).toHaveCount(0);
	await refresh.click();
	await expect(results.getByTestId('thumbnail-marks')).toHaveCount(2);
	await page.getByRole('button', { name: 'Show annotations on thumbnails' }).click();
	await expect(marked.getByTestId('thumbnail-marks')).toHaveCount(0);
	await marked.click();
	const detail = page.getByTestId('inspect-detail');
	await expect(detail.getByRole('heading', { level: 2 }).first()).toBeFocused();
	await expect.poll(aspect).toBeCloseTo(18 / 12, 2);
	await detail.getByRole('button', { name: 'Show inspector' }).click();
	await detail.getByRole('tab', { name: 'Image details' }).click();
	await expect(detail.getByRole('heading', { name: 'Workflow status' })).toBeVisible();
	await expect(detail.getByLabel('Committed annotations').locator('[data-glyph]')).toBeVisible();
	await expect(
		detail.getByRole('region', { name: 'Workflow status' }).getByText('Ball boxes', { exact: true })
	).toBeVisible();
	await detail.getByRole('tab', { name: 'History' }).click();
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
	await expect(
		dialog
			.getByRole('table', { name: 'Completion by workflow' })
			.getByRole('row', { name: /Ball boxes 0 3 0.00%/ })
	).toBeVisible();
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
	await expect(dialog.getByTestId('podium')).not.toContainText('Exact points');
	await expect(
		dialog
			.getByRole('table', { name: 'Ranking' })
			.getByRole('row', { name: /fixture-reviewer 1 confirmed item$/ })
	).toBeVisible();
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
	await dialog.getByLabel('Period').selectOption('overall');
	await expect(dialog.getByText(/^Earliest activity: .* UTC/)).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Previous year' })).toBeDisabled();
	await dialog
		.getByLabel('UTC year')
		.screenshot({ path: test.info().outputPath('calendar-year.png') });
	await dialog.getByLabel('Statistics scope').selectOption('all');
	await expect(dialog.getByRole('radio', { name: 'My activity' })).toBeChecked();
	await dialog.getByRole('radio', { name: 'Contributor history' }).click();
	await expect(legend.getByRole('listitem').first()).toBeVisible();
});
for (const leave of [false, true]) {
	const title = leave
		? 'leaving a completed import before its receipt keeps the newly opened screen'
		: 'Import uploads a real YOLO folder, checks it live and creates the dataset with one action';
	test(title, async ({ page }, info) => {
		const datasetId = uniqueDataset('live-import');
		await signIn(page);
		await page.goto('/datasets/new');
		const start = Date.now();
		const stages = ['folder selection started'];
		const starting = (request: Request) =>
			request.method() === 'POST' && new URL(request.url()).pathname === '/api/jobs/import';
		const record = (stage: string) => stages.push(`${Date.now() - start} ms ${stage}`);
		page.on('request', (request) => {
			if (starting(request)) record('start sent');
		});
		page.on('response', (response) => {
			if (starting(response.request())) record(`start answered ${response.status()}`);
		});
		page.on('requestfinished', (request) => {
			if (starting(request)) record('start response finished');
		});
		page.on('requestfailed', (request) => {
			if (starting(request)) record('start transport failed');
		});
		await page
			.getByTestId('folder-input')
			.setInputFiles(yoloFolder(info.outputPath('folders'), 'live_pitch', 4, 1));
		try {
			await expect(page).toHaveURL(/\/imports\//);
		} catch (error) {
			await info.attach('import-start', { body: stages.join('\n'), contentType: 'text/plain' });
			throw error;
		}
		const jobUrl = page.url();
		const view = page.getByTestId('import-panel');
		await expect(view.getByText('All files uploaded.')).toBeVisible({ timeout: 30_000 });
		await expect(view.getByRole('textbox', { name: 'Name' })).not.toHaveValue('');
		await view.getByRole('textbox', { name: 'ID' }).fill(datasetId);
		await view.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
		await expect(view.getByTestId('check-state')).toHaveText(
			'Checked against the uploaded files.',
			{
				timeout: 30_000
			}
		);
		await expect(view.getByRole('table', { name: 'Class mapping' })).toBeVisible();
		await expect(view.getByTestId('summary')).toContainText(/Images\s*4/);
		// The job stream can announce completion before the HTTP receipt reaches the panel.
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		await page.route('**/api/jobs/import/*/commit', async (route) => {
			const response = await route.fetch();
			expect(response.status()).toBe(200);
			await held;
			await route.fulfill({ response });
		});
		try {
			await page.getByRole('button', { name: 'Import dataset' }).click();
			const finished = view.getByRole('status', { name: 'This import is finished' });
			await expect(finished).toBeVisible();
			if (leave) {
				await finished.getByRole('link', { name: 'New dataset' }).click();
				await expect(page).toHaveURL('/datasets/new');
			}
			const receipt = page.waitForResponse((response) => response.url().endsWith('/commit'));
			release();
			await (await receipt).finished();
			if (leave) {
				await expect(page.getByTestId('folder-input')).toBeAttached();
				await expect(page).toHaveURL('/datasets/new');
				await page.goto(jobUrl);
				const destination = finished.getByRole('link', { name: 'Open dataset' });
				await expect(destination).toHaveAttribute('href', `/datasets/${datasetId}/home`);
				await destination.click();
				await expect(page).toHaveURL(`/datasets/${datasetId}/annotate`);
			} else {
				await expect(page).toHaveURL(`/datasets/${datasetId}/annotate`);
			}
		} finally {
			release();
		}
		expect(await ok(page, 'GET', `/datasets/${datasetId}/inspect`)).toBeTruthy();
	});
}

test('a reopened import recovers its checked settings before edits or submission', async ({
	page
}, info) => {
	await signIn(page);
	await page.goto('/datasets/new');
	await page
		.getByTestId('folder-input')
		.setInputFiles(yoloFolder(info.outputPath('folders'), 'restore', 4));
	const view = page.getByTestId('import-panel');
	const destination = view.getByRole('textbox', { name: 'ID' });
	const attestation = view.getByRole('checkbox', { name: /These labels are ground truth/ });
	const submit = view.getByRole('button', { name: 'Import dataset' });
	const first = uniqueDataset('first-choice');
	const second = uniqueDataset('second-choice');
	await expect(view.getByRole('textbox', { name: 'Name' })).not.toHaveValue('');
	await destination.fill(first);
	await attestation.check();
	await expect(view.getByTestId('check-state')).toHaveText('Checked against the uploaded files.');
	let attempts = 0;
	let releaseDraft!: () => void;
	const heldDraft = new Promise<void>((resolve) => (releaseDraft = resolve));
	let releaseCheck!: () => void;
	const heldCheck = new Promise<void>((resolve) => (releaseCheck = resolve));
	const checks: ImportEdit['datasetId'][] = [];
	const destinationOf = (request: Request) => (request.postDataJSON() as ImportEdit).datasetId;
	let commits = 0;
	page.on('request', (request) => {
		if (request.url().endsWith('/dry-run')) checks.push(destinationOf(request));
		if (request.url().endsWith('/commit')) commits++;
	});
	await page.route('**/api/jobs/import/*/draft', async (route) => {
		if (++attempts === 1) return route.abort('failed');
		const response = await route.fetch();
		expect(response.status()).toBe(200);
		await heldDraft;
		await route.fulfill({ response });
	});
	try {
		await page.reload();
		await expect(
			view.getByRole('heading', { name: 'Couldn’t load the import settings' })
		).toBeVisible();
		await expect(destination).toHaveCount(0);
		await expect(submit).toHaveCount(0);
		await view.screenshot({ path: info.outputPath('restore-error.png') });
		await view.getByRole('button', { name: 'Try again' }).click();
		await expect(view.getByRole('status')).toHaveText('Loading import settings…');
		await expect(attestation).toHaveCount(0);
		await expect(destination).toHaveCount(0);
		await expect(submit).toHaveCount(0);
		await view.screenshot({ path: info.outputPath('restore-pending.png') });
		expect(checks).toEqual([]);
		expect(commits).toBe(0);
		releaseDraft();
		await expect(destination).toHaveValue(first);
		await expect(attestation).toBeChecked();
		await expect(view.getByTestId('check-state')).toHaveText('Checked against the uploaded files.');
		await page.route('**/api/jobs/import/*/dry-run', async (route) => {
			await heldCheck;
			await route.continue();
		});
		await destination.fill(second);
		await submit.click();
		await expect.poll(() => checks.at(-1)).toBe(second);
		expect(commits).toBe(0);
		const checked = page.waitForResponse(
			(r) => r.url().endsWith('/dry-run') && destinationOf(r.request()) === second
		);
		const committed = page.waitForRequest((r) => r.url().endsWith('/commit'));
		releaseCheck();
		const draft = (await (await checked).json()) as ImportDraft;
		expect((await committed).postDataJSON()).toEqual({
			revision: draft.revision,
			acceptedHash: draft.acceptedHash
		});
		await expect(page).toHaveURL(`/datasets/${second}/annotate`, { timeout: 30_000 });
		expect(commits).toBe(1);
		expect((await send(page, 'GET', `/datasets/${first}/inspect`)).status).toBe(404);
	} finally {
		releaseDraft();
		releaseCheck();
	}
});

test('Export previews and downloads a finished imported dataset; a snapshot joins the catalog', async ({
	page
}, info) => {
	await signIn(page);
	const start = Date.now();
	const timing: string[] = [];
	const record = (stage: string) => timing.push(`${Date.now() - start} ms ${stage}`);
	// Final ground truth makes every imported image finished, so it can be exported.
	// Hold the real detector's answer until the user is editing the empty ID.
	let releaseDetection!: () => void;
	const editing = new Promise<void>((resolve) => (releaseDetection = resolve));
	await page.route('**/api/jobs/import/*/detection', async (route) => {
		const response = await route.fetch();
		await editing;
		await route.fulfill({ response });
	});
	await page.goto('/datasets/new');
	await page
		.getByTestId('folder-input')
		.setInputFiles(yoloFolder(info.outputPath('folders'), 'live_final', 4));
	const view = page.getByTestId('import-panel');
	await expect(view.getByText('All files uploaded.')).toBeVisible({ timeout: 30_000 });
	const destination = view.getByRole('textbox', { name: 'ID' });
	await destination.focus();
	record('empty ID focused; releasing detection response');
	releaseDetection();
	await expect(view.getByRole('textbox', { name: 'Name' })).not.toHaveValue('');
	await expect(destination).toHaveValue('');
	record('name suggestion visible; focused ID still empty');
	await page.keyboard.insertText('live-export');
	await expect(destination).toHaveValue('live-export');
	record('typed ID verified');
	await view.getByRole('radio', { name: 'Final ground truth' }).click();
	await view.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
	await view.getByRole('checkbox', { name: /Every object of these classes/ }).check();
	await expect(view.getByTestId('check-state')).toHaveText('Checked against the uploaded files.', {
		timeout: 30_000
	});
	await expect(destination).toHaveValue('live-export');
	record('edited ID verified at submit');
	await page.getByRole('button', { name: 'Import dataset' }).click();
	await expect(page).toHaveURL(/\/datasets\/live-export/, { timeout: 60_000 });

	record('published dataset route verified');
	await info.attach('import-id-timing', { body: timing.join('\n'), contentType: 'text/plain' });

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
	const rail = page.getByTestId('touchline');
	for (const screen of ['annotate', 'review', 'inspect']) {
		await page.goto(`/datasets/${datasetId}/${screen}`);
		await expect(rail).toHaveAccessibleName(/0 of 1 image fully labeled/);
	}
	await rail.press('Enter');
	await expect(page.getByText('No enabled workflow', { exact: true })).toBeVisible();
	await page.getByRole('link', { name: 'Open progress' }).press('Enter');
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
	await panel.getByRole('button', { name: 'Show inspector' }).click();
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

test('Inspect keeps original pixels and annotations across same-account revalidation', async ({
	page
}) => {
	await signIn(page);
	const datasetId = 'inspect-original';
	const [first] = await seedDataset(page, datasetId, 3);
	await seedBox(page, datasetId, first!, 'box');
	await page.goto(`/datasets/${datasetId}/inspect?image=${first}`);
	const detail = page.getByTestId('inspect-detail');
	const overlay = detail.getByRole('group', { name: 'Committed annotations' });
	await expect(overlay).toBeVisible();
	await detail.getByRole('button', { name: 'Load original detail' }).click();
	const quality = detail.getByTestId('detail-status');
	await expect(quality).toHaveText('Showing original pixels');
	const image = detail.getByTestId('viewport').locator('img');
	const original = await image.getAttribute('src');
	// A dataset event refreshes committed marks in the background. Delay the
	// new revision to check the frame while the read is still in flight.
	const held = Promise.withResolvers<void>();
	const refreshing = page.waitForRequest('**/inspect/*/annotations?*');
	await page.route('**/inspect/*/annotations?*', async (route) => {
		await held.promise;
		await route.continue();
	});
	await seedBox(page, datasetId, first!, 'next', { x: 0.02 });
	await refreshing;
	try {
		await expect(overlay.getByRole('img')).toHaveCount(1);
	} finally {
		held.resolve();
	}
	await expect(overlay.getByRole('img')).toHaveCount(2);
	// A stale session read on refocus replaces the session object, just like a heartbeat.
	await page.clock.setFixedTime(Date.now() + 65_000);
	const session = page.waitForResponse('**/api/me');
	await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
	await (await session).finished();
	await page.evaluate(
		() =>
			new Promise<void>((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
			)
	);
	await expect(overlay).toBeVisible();
	await expect(image).toHaveAttribute('src', original!);
	await expect(quality).toHaveText('Showing original pixels');
});

test('Inspect fills the viewport with a schematic until the one-image layout arrives', async ({
	page
}) => {
	await signIn(page);
	const datasetId = uniqueDataset('inspect-layout');
	await seedDataset(page, datasetId, 1);
	const pending = Promise.withResolvers<void>();
	await page.route('**/inspect?*', async (route) => {
		if (new URL(route.request().url()).searchParams.get('layout') === 'true') await pending.promise;
		await route.continue();
	});
	const results = page.getByTestId('inspect-results');
	const sketch = results.getByTestId('inspect-skeleton');
	try {
		await page.goto(`/datasets/${datasetId}/inspect`);
		await expect(sketch).toBeVisible();
		await expect(sketch).toHaveAttribute('aria-hidden', 'true');
		await expect(results.getByRole('link')).toHaveCount(0);
		await expect
			.poll(() =>
				sketch.evaluate((grid) => {
					const bounds = grid.getBoundingClientRect();
					const boxes = Array.from(grid.children, (tile) => tile.getBoundingClientRect());
					return (
						new Set(boxes.map((box) => box.top)).size > 1 &&
						new Set(boxes.map((box) => box.width)).size > 1 &&
						boxes.some((box) => box.bottom >= bounds.bottom - 5 && box.right >= bounds.right - 1)
					);
				})
			)
			.toBe(true);
	} finally {
		pending.resolve();
	}
	await expect(results.getByRole('link', { name: 'frame_0001.png' })).toBeVisible();
	await expect(results.getByRole('link')).toHaveCount(1);
	await expect(sketch).toHaveCount(0);
});

test('Inspect preloads offscreen hashes before the next tile page or thumbnail arrives', async ({
	page
}) => {
	await signIn(page);
	const datasetId = uniqueDataset('inspect-hashes');
	await seedDataset(page, datasetId, 60);
	const marks = Promise.withResolvers<void>();
	const thumbnails = Promise.withResolvers<void>();
	await page.route('**/inspect?*', async (route) => {
		const query = new URL(route.request().url()).searchParams;
		if (query.get('previews') === 'true' && Number(query.get('offset')) >= 50) await marks.promise;
		await route.continue();
	});
	await page.route('**/encoded-preview?profile=thumbnail_v1', async (route) => {
		await thumbnails.promise;
		await route.continue();
	});
	const results = page.getByTestId('inspect-results');
	const last = results.locator('[aria-posinset="60"]');
	try {
		const preloaded = page.waitForResponse((response) => {
			const url = new URL(response.url());
			const query = url.searchParams;
			return (
				url.pathname.endsWith('/inspect') &&
				query.get('layout') === 'true' &&
				query.has('seek') &&
				Number(query.get('offset')) + Number(query.get('limit')) === 60
			);
		});
		await page.goto(`/datasets/${datasetId}/inspect`);
		await preloaded;
		await results.evaluate((node) => {
			node.scrollTop = node.scrollHeight;
		});
		await expect(last.getByTestId('thumbhash')).toBeVisible();
		await expect(last.getByRole('link')).toHaveCount(0);
		await expect
			.poll(() => last.getByTestId('thumbhash').evaluate((node: HTMLCanvasElement) => node.width))
			.toBeLessThanOrEqual(32);
		marks.resolve();
		await expect(last.getByRole('link')).toBeVisible();
		await expect(last.getByTestId('thumbhash')).toBeVisible();
		await expect(last.locator('img')).toHaveCount(0);
	} finally {
		marks.resolve();
		thumbnails.resolve();
	}
	await expect(last.locator('img')).toBeVisible();
	await expect(last.getByTestId('thumbhash')).toHaveCount(0);
});

test('Inspect paints a cached ThumbHash while thumbnail bytes are held back', async ({ page }) => {
	await signIn(page);
	const datasetId = 'inspect-placeholder';
	await seedDataset(page, datasetId, 1);
	await page.goto(`/datasets/${datasetId}/inspect`);
	const tile = page.getByTestId('inspect-results').getByRole('link', { name: 'frame_0001.png' });
	await expect(tile.locator('img')).toBeVisible();
	const pending = Promise.withResolvers<void>();
	await page.route('**/inspect?*', async (route) => {
		if (new URL(route.request().url()).searchParams.get('previews') === 'true')
			await pending.promise;
		await route.continue();
	});
	await page.route('**/encoded-preview?profile=thumbnail_v1', async (route) => {
		await pending.promise;
		await route.continue();
	});
	await page.reload();
	try {
		const hash = tile.getByTestId('thumbhash');
		await expect(hash).toBeVisible();
		await expect
			.poll(() => hash.evaluate((el: HTMLCanvasElement) => el.width))
			.toBeLessThanOrEqual(32);
		await expect(tile.locator('img')).toHaveCount(0);
		await expect(tile.getByText('frame_0001.png')).toHaveClass('sr-only');
	} finally {
		pending.resolve();
	}
	await expect(tile.locator('img')).toBeVisible();
	await expect(tile.getByTestId('thumbhash')).toHaveCount(0);
});

test('Inspect keeps the last complete marks after a transient refresh failure, but drops them on access loss', async ({
	page
}) => {
	await signIn(page);
	const datasetId = uniqueDataset('inspect-retry');
	const [first, second] = await seedDataset(page, datasetId, 2);
	await seedBox(page, datasetId, first!, 'box');
	await page.goto(`/datasets/${datasetId}/inspect?image=${first}`);
	const detail = page.getByTestId('inspect-detail');
	const overlay = detail.getByRole('group', { name: 'Committed annotations' });
	await expect(overlay.getByRole('img')).toHaveCount(1);
	await detail.getByRole('button', { name: 'Load original detail' }).click();
	const image = detail.getByTestId('viewport').locator('img');
	await expect(image).toHaveAttribute('data-quality', 'original');
	// Keep interception active across transitions. A background refetch can
	// otherwise reach the server between unroute and the next route.
	const read = `**/inspect/${first}/annotations?*`;
	let failure: { status: 403 | 503; requests?: WeakSet<Request> } | undefined = { status: 503 };
	await page.route(read, (route) => {
		if (!failure) return route.continue();
		failure.requests?.add(route.request());
		return route.fulfill({ status: failure.status, json: {} });
	});
	await seedBox(page, datasetId, first!, 'next', { x: 0.02 });
	const alert = detail.getByRole('alert');
	await expect(alert).toBeVisible();
	await expect(overlay.getByRole('img')).toHaveCount(1);
	await expect(image).toHaveAttribute('data-quality', 'original');
	await expect(alert).toContainText('Showing the last loaded annotations');
	await expect(detail.getByRole('button', { name: 'Return to review' })).toHaveAttribute(
		'aria-disabled',
		'true'
	);
	// Keep background reads failing until the click reaches Retry. Capture runs
	// before the app's handler, so its refetch can recover the annotations.
	const retryButton = alert.getByRole('button', { name: 'Retry' });
	await page.exposeFunction('restoreAnnotations', () => {
		failure = undefined;
	});
	await retryButton.evaluate((button) => {
		const { restoreAnnotations } = window as typeof window & { restoreAnnotations: () => void };
		button.addEventListener('click', () => restoreAnnotations(), { capture: true, once: true });
	});
	await retryButton.click();
	await expect(overlay.getByRole('img')).toHaveCount(2);
	await expect(alert).toHaveCount(0);
	failure = { status: 403 };
	await seedBox(page, datasetId, first!, 'third', { x: 0.45 });
	await expect(detail.getByText('You can’t open this image')).toBeVisible();
	await expect(overlay).toHaveCount(0);
	await expect(image).toHaveCount(0);

	// Refetches may supersede one another even after headers arrive. Wait for a
	// completed read from this outage, excluding canceled reads and late 403s.
	const outage = new WeakSet<Request>();
	failure = { status: 503, requests: outage };
	const retry = page.waitForEvent('requestfinished', (request) => outage.has(request));
	await seedBox(page, datasetId, second!, 'update');
	await seedBox(page, datasetId, second!, 'update-again', { x: 0.45 });
	const response = await (await retry).response();
	expect(response?.status()).toBe(503);
	await page.evaluate(
		() =>
			new Promise<void>((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
			)
	);
	await expect(detail.getByText('You can’t open this image')).toBeVisible();
	await expect(image).toHaveCount(0);
	await expect(overlay).toHaveCount(0);

	failure = undefined;
	await seedBox(page, datasetId, second!, 'recovered', { x: 0.02 });
	await expect(overlay.getByRole('img')).toHaveCount(3);
	await expect(image).toHaveAttribute('data-quality', 'original');
});

test('Inspect keeps the toolbar fixed with the image list at its maximum width', async ({
	page
}) => {
	await signIn(page);
	const datasetId = 'inspect-rail';
	const [first] = await seedDataset(page, datasetId, 2);
	await page.goto(`/datasets/${datasetId}/inspect?image=${first}`);
	const detail = page.getByTestId('inspect-detail');
	const toolbar = detail.getByRole('toolbar', { name: 'Image view' });
	const positions = () =>
		toolbar.getByRole('button').evaluateAll((buttons) =>
			buttons.map((button) => {
				const { x, y, width, height } = button.getBoundingClientRect();
				return { x, y, width, height };
			})
		);
	for (const width of [1024, 1080, 1152, 1288, 1440]) {
		await page.setViewportSize({ width, height: 820 });
		const handle = page.getByRole('separator', { name: 'Image list width' });
		await handle.press('End');
		await expect(handle).toHaveAttribute('aria-valuenow', String(width / 2));
		await expect(toolbar).toBeVisible();
		const before = await positions();
		await detail.getByRole('button', { name: 'Show inspector' }).press('Enter');
		await expect(detail.getByRole('tab', { name: 'Overlays' })).toBeVisible();
		expect(await positions()).toEqual(before);
		await detail.getByRole('button', { name: 'Hide inspector' }).press('Enter');
	}
});

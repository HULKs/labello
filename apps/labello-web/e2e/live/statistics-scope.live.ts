import { expect, type Page, test } from '@playwright/test';
import { navigateInApp, ok, openWorkflow, png, signIn, signInAndSeed, uniqueDataset } from './seed';

test.use({ viewport: { width: 1440, height: 1000 } });

test('Statistics keeps exact dataset IDs distinct from each other and the aggregate', async ({
	page
}) => {
	await signIn(page);
	const datasets = [
		['all', 'Just one dataset'],
		['other', 'Neighbor'],
		[' other', 'Leading space'],
		['dataset:%2Fall+?#', 'Literal escapes']
	] as const;
	for (const [datasetId, name] of datasets) {
		await ok(page, 'POST', '/datasets', { json: { datasetId, name, adminUserId: 'admin' } });
	}

	const bar = page.getByTestId('app-bar');
	const button = bar.getByRole('button', { name: 'Statistics', exact: true });
	const dialog = page.getByRole('dialog', { name: 'Statistics' });
	const scope = dialog.getByLabel('Statistics scope');
	const headline = dialog.getByTestId('progress-headline');
	for (const [id, name] of datasets) {
		const route = `/datasets/${encodeURIComponent(id)}/inspect?view=grid`;
		await page.goto(route);
		await expect(bar.getByText(name, { exact: true })).toBeVisible();
		const summary = page.waitForRequest(
			(req) => new URL(req.url()).pathname === '/api/statistics/summary'
		);
		await button.press('Enter');
		await expect(scope).toHaveAttribute('title', name);
		expect(new URL((await summary).url()).searchParams.get('datasetId')).toBe(id);
		await expect(headline).toBeVisible({ timeout: 15_000 });
		await page.keyboard.press('Escape');
		await expect(button).toBeFocused();
		await expect(page).toHaveURL(route);
	}

	await page.goto('/datasets?stats=all');
	await expect(scope).toHaveAttribute('title', 'All accessible datasets');
	await dialog.getByRole('link', { name: 'Just one dataset' }).click();
	await expect(headline).toBeVisible();
	await expect(scope).toHaveValue('/all');
	await expect(page).toHaveURL('/datasets?stats=%2Fall');
	await page.reload();
	await expect(scope).toHaveAttribute('title', 'Just one dataset');
	await scope.selectOption({ label: 'All accessible datasets' });
	await expect(page).toHaveURL('/datasets?stats=all');
	await expect(dialog.getByTestId('all-progress')).toBeVisible();
	for (const [id, name] of datasets) {
		const ranking = page.waitForRequest(
			(req) => new URL(req.url()).pathname === '/api/statistics/rankings'
		);
		await scope.selectOption({ label: name });
		await expect(scope).toHaveAttribute('title', name);
		await dialog.getByRole('tab', { name: 'Leaderboard' }).click();
		expect(new URL((await ranking).url()).searchParams.get('datasetId')).toBe(id);
		await dialog.getByRole('tab', { name: 'Progress' }).click();
	}
});

test('Open progress keeps the active workflow and item through Back and Escape', async ({
	page
}) => {
	const datasetId = ' progress+scope';
	await signInAndSeed(page, datasetId);
	await expect
		.poll(async () => {
			const progress = await ok(page, 'GET', `/datasets/${encodeURIComponent(datasetId)}/progress`);
			return (progress as { status: string }).status;
		})
		.toBe('ready');
	await page.goto(`/datasets/${encodeURIComponent(datasetId)}/annotate`);
	await openWorkflow(page);
	await expect(page.getByTestId('box-handles')).toBeVisible();
	const item = page.getByTestId('work-item');
	const image = await item.getAttribute('data-image');
	expect(image).toBeTruthy();
	const workflow = new URL(page.url());
	const changes: string[] = [];
	page.on('request', (request) => {
		const path = new URL(request.url()).pathname;
		if (path === '/api/work/leave' || path === '/api/work/display') changes.push(path);
	});

	const rail = page.getByTestId('touchline');
	const dialog = page.getByRole('dialog', { name: 'Statistics' });
	for (const close of ['Back', 'Escape', 'Row']) {
		await rail.press('Enter');
		const link = page.getByRole('link', { name: 'Open progress' });
		const target = new URL(workflow);
		target.searchParams.set('stats', datasetId);
		await expect(link).toHaveAttribute('href', target.pathname + target.search);
		await expect(link).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(dialog.getByTestId('progress-headline')).toBeVisible();
		await expect(page).toHaveURL(target.href);
		const scope = dialog.getByLabel('Statistics scope');
		await expect(scope).toHaveValue(datasetId);
		if (close === 'Back') await page.goBack();
		else {
			await scope.selectOption('all');
			await expect(dialog.getByTestId('all-progress')).toBeVisible();
			if (close === 'Row') {
				await dialog.getByRole('link', { name: 'Upgraded', exact: true }).press('Enter');
				await expect(scope).toHaveValue('e2e-upgraded');
				await expect(dialog.getByTestId('progress-headline')).toBeVisible({ timeout: 15000 });
				await page.goBack();
			} else {
				await scope.selectOption(datasetId);
				await expect(page).toHaveURL(target.href);
				await page.keyboard.press('Escape');
			}
		}
		await expect(dialog).toHaveCount(0);
		await expect(rail).toBeFocused();
		await expect(page).toHaveURL(workflow.href);
		await expect(item).toHaveAttribute('data-image', image!);
		await expect(page.getByTestId('box-handles')).toBeVisible();
		expect(changes).toEqual([]);
	}
});

test('dismissing a direct Statistics link keeps it closed on the next Inspect view', async ({
	page
}) => {
	await signIn(page);
	const path = '/datasets/e2e-upgraded/inspect';
	await page.goto(path + '?stats=e2e-upgraded');
	const dialog = page.getByRole('dialog', { name: 'Statistics' });
	await expect(dialog.getByTestId('progress-headline')).toBeVisible({ timeout: 15_000 });
	await page.keyboard.press('Escape');
	await expect(page).toHaveURL(path);
	await page.getByRole('radio', { name: 'Table', exact: true }).click();
	await expect(page).toHaveURL(path + '?view=table');
	await expect(dialog).toHaveCount(0);
});

test('Progress clears a denied sample through outages, tab switches and catalog removal', async ({
	page
}) => {
	const id = uniqueDataset('progress-denial');
	await signInAndSeed(page, id);
	await page.goto('/datasets/' + id + '/inspect?stats=' + id);
	const rail = page.getByTestId('touchline');
	const dialog = page.getByRole('dialog', { name: 'Statistics' });
	const headline = dialog.getByTestId('progress-headline');
	await expect(headline).toBeVisible({ timeout: 15_000 });
	await expect(dialog.getByRole('link', { name: /img_/ }).first()).toBeVisible();
	let status = 403;
	const progress = '**/api/datasets/' + id + '/progress';
	await page.route(progress, (route) => route.fulfill({ status, json: {} }));
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await expect(page).toHaveURL('/datasets/' + id + '/inspect');
	await rail.press('Enter');
	await expect(page.getByRole('link', { name: 'Open progress' })).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(dialog.getByRole('alert')).toContainText('Statistics unavailable.');
	await expect(headline).toHaveCount(0);
	await expect(rail).toHaveCount(0);
	status = 503;
	const retry = page.waitForResponse((r) => r.status() === 503 && r.url().endsWith('/progress'));
	await dialog.getByRole('button', { name: 'Retry' }).click();
	await retry;
	await expect(headline).toHaveCount(0);
	await dialog.getByRole('tab', { name: 'Activity' }).click();
	await dialog.getByRole('tab', { name: 'Progress' }).click();
	await expect(dialog.getByRole('alert')).toContainText('Statistics unavailable.');
	await expect(headline).toHaveCount(0);
	await page.unroute(progress);
	await dialog.getByRole('button', { name: 'Retry' }).click();
	await expect(headline).toBeVisible();

	const refresh = () =>
		ok(page, 'PUT', '/datasets/' + id + '/roles', {
			json: { userId: 'admin', roles: ['annotator', 'reviewer', 'data_admin'] }
		});
	const datasets = (await ok(page, 'GET', '/datasets')) as { datasetId: string; roles: string[] }[];
	let visible = datasets;
	await page.route('**/api/datasets', (route) => route.fulfill({ json: visible }));
	for (const denied of [
		datasets.filter((d) => d.datasetId !== id),
		datasets.map((d) => (d.datasetId === id ? { ...d, roles: [] } : d))
	]) {
		visible = denied;
		await refresh();
		await expect(dialog.getByText('Statistics unavailable.')).toBeVisible();
		await expect(headline).toHaveCount(0);
		await expect(rail).toHaveCount(0);
		await dialog.getByRole('tab', { name: 'Activity' }).click();
		await expect(dialog.getByText('Statistics unavailable.')).toBeVisible();
		await dialog.getByRole('tab', { name: 'Progress' }).click();
		await expect(headline).toHaveCount(0);
		visible = datasets;
		await refresh();
		await expect(headline).toBeVisible();
	}
});

for (const [source, tab] of [
	['summary', 'Activity'],
	['rankings', 'Leaderboard'],
	['chart', 'Activity']
] as const) {
	test(`a ${source} denial hides cached Progress on every surface through an outage`, async ({
		page
	}) => {
		const id = uniqueDataset('stats-denied');
		await signInAndSeed(page, id);
		await page.goto('/datasets/' + id + '/inspect?stats=' + id);
		const rail = page.getByTestId('touchline');
		const dialog = page.getByRole('dialog', { name: 'Statistics' });
		const headline = dialog.getByTestId('progress-headline');
		await expect(headline).toBeVisible({ timeout: 15000 });
		await expect(dialog.getByRole('link', { name: /img_/ }).first()).toBeVisible();
		await expect(rail).toHaveCount(1);

		const summary = '**/api/statistics/summary**';
		const rejecting = '**/api/statistics/' + source + '**';
		await page.route(rejecting, (route) => route.fulfill({ status: 403, json: {} }));
		const rejected = page.waitForResponse(
			(r) => r.status() === 403 && r.url().includes('/statistics/' + source)
		);
		await dialog.getByRole('tab', { name: tab }).click();
		await rejected;
		await expect(dialog.getByRole('alert').first()).toBeVisible();
		await expect(rail).toHaveCount(0);
		await page.unroute(rejecting);
		// Remounting Progress refetches both reads. Keep both offline so a
		// fresh, authorized response cannot be mistaken for a cached sample.
		const progress = '**/api/datasets/' + id + '/progress';
		for (const path of [progress, summary])
			await page.route(path, (route) => route.fulfill({ status: 503, json: {} }));
		const failed = page.waitForResponse(
			(r) => r.status() === 503 && r.url().includes('/statistics/summary')
		);
		await dialog.getByRole('tab', { name: 'Progress' }).click();
		await failed;
		await expect(dialog.getByRole('alert')).toContainText('Statistics unavailable.');
		await expect(headline).toHaveCount(0);
		await expect(dialog.getByRole('link', { name: /img_/ })).toHaveCount(0);
		await expect(rail).toHaveCount(0);
		await page.unroute(progress);
		const fresh = page.waitForResponse((r) => r.status() === 200 && r.url().endsWith('/progress'));
		await dialog.getByRole('button', { name: 'Retry' }).click();
		await (await fresh).finished();
		await expect(headline).toBeVisible();
		await expect(rail).toHaveCount(1);
		await expect(dialog.getByTestId('progress-pairs')).toHaveCount(0);
		await page.unroute(summary);
		await dialog.getByRole('button', { name: 'Retry' }).click();
		await expect(dialog.getByTestId('progress-pairs')).toBeVisible();
	});
}

test('a rejected image page clears the rail and counts during a progress outage', async ({
	page
}) => {
	const id = uniqueDataset('image-denied');
	await signInAndSeed(page, id);
	await page.goto('/datasets/' + id + '/inspect?stats=' + id);
	const dialog = page.getByRole('dialog', { name: 'Statistics' });
	const rail = page.getByTestId('touchline');
	const images = dialog.getByRole('link', { name: /img_/ });
	await expect(images.first()).toBeVisible({ timeout: 15000 });
	await expect(rail).toHaveCount(1);
	const grid = '**/api/datasets/' + id + '/progress/images**';
	const progress = '**/api/datasets/' + id + '/progress';
	const summary = '**/api/statistics/summary**';
	await page.route(grid, (route) => route.fulfill({ status: 401, json: {} }));
	for (const path of [progress, summary])
		await page.route(path, (route) => route.fulfill({ status: 503, json: {} }));
	const rejected = page.waitForResponse(
		(r) => r.status() === 401 && r.url().includes('/progress/images')
	);
	await ok(page, 'PUT', '/datasets/' + id + '/roles', {
		json: { userId: 'admin', roles: ['annotator', 'reviewer', 'data_admin'] }
	});
	await rejected;
	await expect(images).toHaveCount(0);
	await expect(rail).toHaveCount(0);
	await expect(dialog.getByTestId('progress-headline')).toHaveCount(0);
	for (const path of [grid, progress, summary]) await page.unroute(path);
	await dialog.getByRole('button', { name: 'Retry' }).click();
	await expect(images.first()).toBeVisible();
	await expect(rail).toHaveCount(1);
});

async function refreshStatistics(
	page: Page,
	id: string,
	resource: 'stats/me' | 'progress',
	status: number
) {
	// A second invalidation can cancel a read after its headers arrive.
	// Accept whichever matching read finishes, then check the rendered sample.
	const path = `/api/datasets/${id}/${resource}`;
	await Promise.all([
		page.waitForEvent(
			'requestfinished',
			(request) =>
				new URL(request.url()).pathname === path && request.existingResponse()?.status() === status
		),
		ok(page, 'PUT', '/datasets/' + id + '/roles', {
			json: { userId: 'admin', roles: ['annotator', 'reviewer', 'data_admin'] }
		})
	]);
}

test('the header keeps an outage sample only until membership is denied', async ({ page }) => {
	const id = uniqueDataset('streak-denied');
	await signInAndSeed(page, id);
	await page.goto('/datasets/' + id + '/inspect');
	const header = page.getByRole('banner');
	const streak = header.getByRole('button', { name: /day streak.*Open statistics/i });
	const disabled = header.getByRole('button', { name: /Workspace streak unavailable/ });
	await expect(streak).toBeVisible({ timeout: 15000 });
	await expect(page.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
	const path = '**/api/datasets/' + id + '/stats/me';
	let status = 503;
	await page.route(path, (route) => route.fulfill({ status, json: {} }));
	const refresh = (next: number) => {
		status = next;
		return refreshStatistics(page, id, 'stats/me', next);
	};
	await refresh(503);
	await expect(streak).toHaveAccessibleName(/Last available sample/);
	await refresh(401);
	await expect(disabled).toBeVisible();
	await refresh(503);
	await expect(disabled).toBeVisible();
	await expect(streak).toHaveCount(0);
	await page.unroute(path);
	await refresh(200);
	await expect(streak).toBeVisible();
	await expect(streak).toHaveAccessibleName(/Updated/);
});

for (const mode of ['inspect', 'annotate', 'review']) {
	test(`fresh progress restores the ${mode} rail after closing Statistics`, async ({ page }) => {
		const id = uniqueDataset('rail-recovery');
		await signInAndSeed(page, id);
		await page.goto('/datasets/' + id + '/' + mode + '?stats=' + id);
		const dialog = page.getByRole('dialog', { name: 'Statistics' });
		const rail = page.getByTestId('touchline');
		await expect(dialog.getByTestId('progress-pairs')).toBeVisible({ timeout: 15_000 });
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
		await expect(rail).toBeVisible();
		await expect(page.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();

		const progress = '**/api/datasets/' + id + '/progress';
		const refresh = (status: number) => refreshStatistics(page, id, 'progress', status);
		// During a transport outage the last authorized sample stays visible but is stale.
		await page.route(progress, (route) => route.fulfill({ status: 503, json: {} }));
		await refresh(503);
		await expect(rail).toHaveAccessibleName(/Image counts are out of date/);
		await page.setViewportSize({ width: 320, height: 320 });
		await rail.press('Enter');
		await expect(page.getByText('Image counts are out of date', { exact: true })).toBeVisible();
		const link = page.getByRole('link', { name: 'Open progress', exact: true });
		await expect(link).toBeFocused();
		await expect(link).toBeInViewport({ ratio: 1 });
		await page.keyboard.press('PageDown');
		await page.keyboard.press('Escape');
		await expect(rail).toBeFocused();
		await expect(rail).toBeInViewport();
		await page.unroute(progress);
		// Isolate recovery by progress alone. The closed dialog never retries its summary.
		await page.route('**/api/datasets/' + id + '/stats/me', (route) =>
			route.fulfill({ status: 503, json: {} })
		);
		for (const status of [403, 503]) {
			await page.route(progress, (route) => route.fulfill({ status, json: {} }));
			await refresh(status);
			await expect(rail).toHaveCount(0);
			await page.unroute(progress);
		}
		await refresh(200);
		await expect(rail).toBeVisible({ timeout: 15_000 });
		await expect(rail).toHaveAccessibleName(/0 of 1 image fully labeled/);
		await expect(rail).not.toHaveAccessibleName(/Image counts are out of date/);
		await expect(dialog).toHaveCount(0);
	});
}

test('closing a retry keeps fresh progress through a late summary outage', async ({ page }) => {
	const id = uniqueDataset('rail-retry');
	await signInAndSeed(page, id);
	await page.goto('/datasets/' + id + '/inspect?stats=' + id);
	const rail = page.getByTestId('touchline');
	const dialog = page.getByRole('dialog', { name: 'Statistics' });
	await expect(dialog.getByTestId('progress-pairs')).toBeVisible({ timeout: 15_000 });
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	const progress = '**/api/datasets/' + id + '/progress';
	const summary = '**/api/statistics/summary**';
	await page.route(progress, (route) => route.fulfill({ status: 403, json: {} }));
	await page.route(summary, (route) => route.fulfill({ status: 503, json: {} }));
	await rail.press('Enter');
	await expect(page.getByRole('link', { name: 'Open progress' })).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(dialog.getByRole('alert')).toContainText('Statistics unavailable.');
	await expect(rail).toHaveCount(0);
	await page.unroute(progress);
	const next = Promise.withResolvers<void>();
	const pairs = Promise.withResolvers<void>();
	const waiting = new Set<string>();
	await page.route(progress, async (route) => {
		const response = await route.fetch();
		expect(await response.json()).toMatchObject({ status: 'ready' });
		waiting.add('progress');
		await next.promise;
		await route.fulfill({ response });
	});
	await page.route(summary, async (route) => {
		waiting.add('summary');
		await pairs.promise;
		await route.fulfill({ status: 503, json: {} });
	});
	try {
		await dialog.getByRole('button', { name: 'Retry' }).click();
		await expect.poll(() => waiting.size).toBe(2);
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
		next.resolve();
		await expect(rail).toBeVisible();
		const offline = page.waitForResponse(
			(r) => r.status() === 503 && r.url().includes('/statistics/summary')
		);
		pairs.resolve();
		await (await offline).finished();
		await expect(rail).toBeVisible();
	} finally {
		next.resolve();
		pairs.resolve();
	}
});

test('replaces a delayed first ready sample after another image is indexed', async ({ page }) => {
	const id = uniqueDataset('late-ready');
	const path = '/datasets/' + id;
	await signInAndSeed(page, id);
	await expect(page.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
	await expect
		.poll(() => ok(page, 'GET', path + '/progress'))
		.toMatchObject({
			status: 'ready',
			sample: { indexedImages: 1 }
		});
	const first = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	await page.route(
		'**/api' + path + '/progress',
		async (route) => {
			const response = await route.fetch();
			expect(await response.json()).toMatchObject({
				status: 'ready',
				sample: { indexedImages: 1 }
			});
			first.resolve();
			await release.promise;
			await route.fulfill({ response });
		},
		{ times: 1 }
	);
	const rail = page.getByTestId('touchline');
	try {
		await navigateInApp(page, path + '/annotate');
		await first.promise;
		await ok(page, 'POST', path + '/uploads?root=uploads/e2e&ingest=true', {
			file: {
				field: 'files',
				name: 'extra.png',
				type: 'image/png',
				base64: png(63, 68).toString('base64')
			}
		});
		await expect(rail).toHaveAccessibleName(/0 of 2 images fully labeled/);
	} finally {
		release.resolve();
		await page.unrouteAll({ behavior: 'wait' });
	}
	await expect(rail).toHaveAccessibleName(/0 of 2 images fully labeled/);
});

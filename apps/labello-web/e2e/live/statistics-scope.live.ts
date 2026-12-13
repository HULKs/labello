import { expect, test } from '@playwright/test';
import { ok, openWorkflow, signIn, signInAndSeed, uniqueDataset } from './seed';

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
		await link.press('Enter');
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
	await page.getByRole('link', { name: 'Open progress' }).press('Enter');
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
	const datasets = (await ok(page, 'GET', '/datasets')) as { datasetId: string }[];
	const removed = datasets.filter((d) => d.datasetId !== id);
	let visible = removed;
	await page.route('**/api/datasets', (route) => route.fulfill({ json: visible }));
	await refresh();
	await expect(dialog.getByText('Statistics unavailable.')).toBeVisible();
	await expect(headline).toHaveCount(0);
	visible = datasets;
	await refresh();
	await expect(headline).toBeVisible();
});

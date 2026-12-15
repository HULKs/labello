import { expect, test } from '@playwright/test';
import { ok, signIn } from './seed';

test('dataset links and reads keep URL delimiters and literal escapes distinct from their neighbors', async ({
	page
}) => {
	await signIn(page);
	const cases = [
		['season#1', 'season%231'],
		['season?1', 'season%3F1'],
		['season%41', 'season%2541'],
		['season%231', 'season%25231']
	] as const;
	for (const datasetId of ['season', 'seasonA', ...cases.map(([id]) => id)]) {
		await ok(page, 'POST', '/datasets', {
			json: { datasetId, name: `Matches ${datasetId}`, adminUserId: 'admin' }
		});
	}
	await page.reload();
	const bar = page.getByTestId('app-bar');
	const reads = new Set<string>();
	page.on('response', (response) => {
		if (response.ok()) reads.add(new URL(response.url()).pathname);
	});
	for (const [id, segment] of cases) {
		const name = `Matches ${id}`;
		const path = `/datasets/${segment}`;
		const home = page.getByRole('heading', { name, exact: true }).getByRole('link');
		await home.focus();
		await expect.poll(() => reads.has(`/api${path}/work-availability`)).toBe(true);
		await home.click();
		await expect(page).toHaveURL(`${path}/annotate`);
		await expect(bar.getByText(name, { exact: true })).toBeVisible();
		// Check path encoding in both the handwritten schema read and the generated availability read.
		await expect.poll(() => reads.has(`/api${path}`)).toBe(true);
		await expect.poll(() => reads.has(`/api${path}/work-availability`)).toBe(true);
		await bar.getByRole('link', { name: 'Admin' }).click();
		await expect(page).toHaveURL(`${path}/admin/overview`);
		await expect(page.getByLabel('Dataset name')).toHaveValue(name);
		await page.reload();
		await expect(page.getByLabel('Dataset name')).toHaveValue(name);
		await bar.getByRole('link', { name: 'Labello' }).click();
	}
});

test('registration and the home of a dataset named new remain separate', async ({ page }) => {
	await signIn(page);
	const create = page.getByRole('link', { name: 'New dataset' });
	await create.click();
	await page.getByRole('radio', { name: 'Empty' }).click();
	await page.getByRole('textbox', { name: 'Name' }).fill('New');
	await expect(page.getByRole('textbox', { name: 'ID' })).toHaveValue('new');
	await page.getByRole('button', { name: 'Create dataset' }).click();
	await expect(page).toHaveURL('/datasets/new/annotate');
	await page.getByTestId('app-bar').getByRole('link', { name: 'Labello' }).click();
	await create.click();
	await expect(page).toHaveURL('/datasets/new');
	await expect(page.getByRole('radio', { name: 'Empty' })).toBeVisible();

	await ok(page, 'PUT', '/datasets/new/roles', {
		json: { userId: 'admin', roles: ['reviewer', 'data_admin'] }
	});
	await page.goto('/datasets/new/home');
	await expect(page).toHaveURL('/datasets/new/review');
	await expect(page.getByRole('heading', { name: 'Review', level: 1 })).toBeVisible();
});

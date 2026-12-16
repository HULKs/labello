import { expect, test, type Page } from '@playwright/test';
import { uniqueDataset } from './seed';

/**
 * Sends an authenticated JSON request from inside the page. The CSRF value
 * is read and used in the browser only, so it never reaches Playwright's
 * logs or artifacts.
 */
async function send(page: Page, method: string, path: string, json?: unknown): Promise<number> {
	return page.evaluate(
		async ({ method, path, json }) => {
			const me = (await (await fetch('/api/me')).json()) as { csrfToken: string };
			const response = await fetch(`/api${path}`, {
				method,
				headers: { 'x-csrf-token': me.csrfToken, 'content-type': 'application/json' },
				body: json === undefined ? undefined : JSON.stringify(json)
			});
			return response.status;
		},
		{ method, path, json }
	);
}

async function signInHere(page: Page) {
	await page.getByRole('button', { name: 'Sign in as local administrator' }).click();
}

const connected = (page: Page) => page.getByRole('button', { name: 'Connection: Connected' });

function streams(page: Page) {
	const seen = { count: 0 };
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/api/events') seen.count += 1;
	});
	return seen;
}

test('a deep link survives sign-in, roles gate screens live, and sign-out ends the session', async ({
	page
}) => {
	const datasetId = 'shell-live';
	await page.goto('/');
	await expect(page).toHaveURL(/\/login$/);
	await signInHere(page);
	await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
	// "Connected" means the real session event stream through the same-origin proxy.
	await expect(connected(page)).toBeVisible();
	expect(
		await send(page, 'POST', '/datasets', {
			datasetId,
			name: 'Shell journey',
			adminUserId: 'admin'
		})
	).toBe(200);

	// Sign out, then follow a deep link: it survives the sign-in.
	await page.getByRole('button', { name: /^Account: / }).click();
	await page.getByRole('menuitem', { name: 'Sign out' }).click();
	await expect(page).toHaveURL(/\/login$/);
	await page.goBack();
	await expect(page).toHaveURL(/\/login/);

	await page.goto(`/datasets/${datasetId}/review`);
	await expect(page).toHaveURL(/\/login\?next=%2Fdatasets%2Fshell-live%2Freview$/);
	await expect(page).toHaveTitle('Sign in · Labello');
	await signInHere(page);
	await expect(page).toHaveURL(`/datasets/${datasetId}/review`);
	await expect(page).toHaveTitle('Review · Shell journey · Labello');
	await expect(page.getByRole('heading', { name: 'Review', level: 1 })).toBeVisible();
	await expect(connected(page)).toBeVisible();

	const nav = page.getByRole('navigation', { name: 'Dataset' });
	await nav.getByRole('link', { name: 'Inspect' }).click();
	await expect(page).toHaveTitle('Inspect · Shell journey · Labello');
	await nav.getByRole('link', { name: 'Annotate' }).press('Enter');
	await expect(page).toHaveTitle('Annotate · Shell journey · Labello');
	await page.reload();
	await expect(page).toHaveTitle('Annotate · Shell journey · Labello');
	await nav.getByRole('link', { name: 'Review' }).click();
	await expect(page).toHaveTitle('Review · Shell journey · Labello');
	await page.goBack();
	await expect(page).toHaveTitle('Annotate · Shell journey · Labello');
	await page.goForward();
	await expect(page).toHaveTitle('Review · Shell journey · Labello');
	await expect(connected(page)).toBeVisible();

	// Removing the reviewer role reaches this tab through the stream: the
	// dataset list is read again and the screen closes without a reload.
	expect(
		await send(page, 'PUT', `/datasets/${datasetId}/roles`, {
			userId: 'admin',
			roles: ['annotator', 'data_admin']
		})
	).toBe(200);
	await expect(
		page.getByRole('heading', { name: 'Review isn’t open to you in Shell journey' })
	).toBeVisible();
	await expect(page).toHaveTitle('Labello');
	await expect(nav.getByRole('link')).toHaveText(['Annotate', 'Inspect', 'Admin']);

	await page.getByRole('link', { name: 'Go to datasets' }).click();
	await expect(page).toHaveTitle('Datasets · Labello');
	await page.getByRole('heading', { name: 'Shell journey' }).getByRole('link').click();
	await expect(page).toHaveTitle('Annotate · Shell journey · Labello');

	// The server is the authority: a signed-out read is refused.
	await page.getByRole('button', { name: /^Account: / }).click();
	await page.getByRole('menuitem', { name: 'Sign out' }).click();
	await expect(page).toHaveURL(/\/login$/);
	await expect(page).toHaveTitle('Sign in · Labello');
	const status = await page.evaluate(async () => (await fetch('/api/datasets')).status);
	expect(status).toBe(401);
});

test('a second tab shares the stream and takes it over when the first closes', async ({
	context
}) => {
	const first = await context.newPage();
	const firstStreams = streams(first);
	await first.goto('/');
	await signInHere(first);
	await expect(connected(first)).toBeVisible();

	const second = await context.newPage();
	const secondStreams = streams(second);
	await second.goto('/datasets');
	await expect(connected(second)).toBeVisible();
	expect(firstStreams.count).toBe(1);
	expect(secondStreams.count).toBe(0);

	await first.close();
	await expect.poll(() => secondStreams.count).toBe(1);
	await expect(connected(second)).toBeVisible();

	// Signing out in the remaining tab closes the stream for good.
	await second.getByRole('button', { name: /^Account: / }).click();
	await second.getByRole('menuitem', { name: 'Sign out' }).click();
	await expect(second).toHaveURL(/\/login$/);
});

test('sign-out clears a dataset notification and its live announcement before showing login', async ({
	page
}) => {
	await page.goto('/');
	await signInHere(page);
	await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
	await page.goto('/datasets/new');
	const name = uniqueDataset('private-feedback');
	await page.getByRole('radio', { name: 'Empty' }).click();
	await page.getByRole('textbox', { name: 'Name' }).fill(name);
	await page.getByRole('button', { name: 'Create dataset' }).click();
	const toast = page.getByRole('list', { name: 'Notifications' });
	const live = page.getByTestId('live-polite');
	await expect(toast).toContainText(name);
	await expect(live).toContainText(name);
	await page.getByRole('button', { name: /^Account: / }).click();
	await page.getByRole('menuitem', { name: 'Sign out' }).click();
	await expect(page).toHaveURL(/\/login$/);
	expect(await toast.count()).toBe(0);
	expect(await live.textContent()).not.toContain(name);
});

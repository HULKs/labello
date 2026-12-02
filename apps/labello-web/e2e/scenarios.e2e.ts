import { expect, test, type Page } from '@playwright/test';

const workspace = '/datasets/ds/annotate?workflow=bounding_box:pixel';

/** Counts the work commands this page sends: routes, and command intents. */
function commands(page: Page) {
	const sent = { acquire: 0, display: 0, confirm: 0, save: 0, leave: 0, takeover: 0 };
	page.on('request', (request) => {
		if (request.method() !== 'POST') return;
		const match = /\/api\/work\/(acquire|display|leave|takeover|command)$/.exec(request.url());
		if (!match) return;
		if (match[1] !== 'command') {
			sent[match[1] as 'acquire' | 'display' | 'leave' | 'takeover'] += 1;
			return;
		}
		const kind = (request.postDataJSON() as { intent: { kind: string } }).intent.kind;
		if (kind === 'confirm') sent.confirm += 1;
		if (kind === 'saveDraft') sent.save += 1;
	});
	return sent;
}

/** Client-side navigation, as an in-app link would do it. */
async function navigateInApp(page: Page, href: string) {
	await page.evaluate((target) => {
		const link = document.createElement('a');
		link.href = target;
		document.body.append(link);
		link.click();
		link.remove();
	}, href);
}

const startLabeling = (page: Page) =>
	page.getByRole('main').getByRole('button', { name: 'Start labeling' });

test('confirms the recorded claimed object with the keyboard and reaches the empty state', async ({
	page
}) => {
	await page.goto(`${workspace}&scenario=claimed`);
	await startLabeling(page).click();
	await expect(page.getByRole('heading', { name: 'Box drawn by an annotator' })).toBeVisible();
	const confirm = page.getByRole('button', { name: 'Confirm & next' });
	await expect(confirm).toHaveAttribute('aria-disabled', 'false');
	await page.locator('body').press('Space');
	await expect(page.getByRole('heading', { name: 'No objects need confirming' })).toBeVisible();
	await expect(confirm).toHaveAttribute('aria-disabled', 'true');
});

test('a work URL in a fresh tab reserves nothing until Start labeling', async ({ page }) => {
	const sent = commands(page);
	await page.goto(`${workspace}&scenario=claimed`);
	await expect(page.getByRole('heading', { name: 'Nothing reserved for you yet' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Confirm & next' })).toHaveAttribute(
		'aria-disabled',
		'true'
	);
	await page.locator('body').press('Space');
	await page.waitForTimeout(300);
	expect(sent).toMatchObject({ acquire: 0, display: 0, confirm: 0 });
	await startLabeling(page).click();
	await expect(page.getByRole('heading', { name: 'Box drawn by an annotator' })).toBeVisible();
	expect(sent.acquire).toBe(1);
});

test('the workflow form is the intent: it opens the workflow with its next object', async ({
	page
}) => {
	const sent = commands(page);
	await page.goto('/datasets/ds/annotate?scenario=claimed');
	await page.getByLabel('Workflow ID').fill('bounding_box:pixel');
	await page.getByRole('button', { name: 'Start labeling' }).click();
	await expect(page.getByRole('heading', { name: 'Box drawn by an annotator' })).toBeVisible();
	expect(sent.acquire).toBe(1);
});

test.describe('the workflow form submits only for a press the gate admits', () => {
	const workspaceHeading = (page: Page) =>
		page.getByRole('heading', { name: 'Box drawn by an annotator' });

	test('Space on Start labeling starts on its keydown, once', async ({ page }) => {
		const sent = commands(page);
		await page.goto('/datasets/ds/annotate?scenario=claimed');
		await page.getByLabel('Workflow ID').fill('bounding_box:pixel');
		await startLabeling(page).focus();
		await page.keyboard.down('Space');
		// Work starts while Space is still held, not on its release.
		await expect(workspaceHeading(page)).toBeVisible();
		expect(sent.acquire).toBe(1);
		await page.keyboard.up('Space');
		await page.waitForTimeout(300);
		expect(sent).toMatchObject({ acquire: 1, display: 1, confirm: 0 });
	});

	test('a Space press that began on an unfilled form starts nothing', async ({ page }) => {
		const sent = commands(page);
		await page.goto('/datasets/ds/annotate?scenario=claimed');
		await startLabeling(page).focus();
		await page.keyboard.down('Space');
		await page.getByLabel('Workflow ID').fill('bounding_box:pixel');
		await startLabeling(page).focus();
		await page.keyboard.up('Space');
		await page.waitForTimeout(300);
		await expect(page).toHaveURL(/\/datasets\/ds\/annotate\?scenario=claimed$/);
		expect(sent.acquire).toBe(0);
	});

	test('a mouse press that began on an unfilled form starts nothing', async ({ page }) => {
		const sent = commands(page);
		await page.goto('/datasets/ds/annotate?scenario=claimed');
		await startLabeling(page).hover();
		await page.mouse.down();
		await page.getByLabel('Workflow ID').fill('bounding_box:pixel');
		await page.mouse.up();
		await page.waitForTimeout(300);
		await expect(page).toHaveURL(/\/datasets\/ds\/annotate\?scenario=claimed$/);
		expect(sent.acquire).toBe(0);

		// A fresh click, begun with both fields filled, starts work.
		await startLabeling(page).click();
		await expect(workspaceHeading(page)).toBeVisible();
		expect(sent.acquire).toBe(1);
	});

	test('Enter in the field starts work once', async ({ page }) => {
		const sent = commands(page);
		await page.goto('/datasets/ds/annotate?scenario=claimed');
		await page.getByLabel('Workflow ID').fill('bounding_box:pixel');
		await page.getByLabel('Workflow ID').press('Enter');
		await expect(workspaceHeading(page)).toBeVisible();
		await page.waitForTimeout(300);
		expect(sent).toMatchObject({ acquire: 1, display: 1, confirm: 0 });
	});
});

for (const via of ['Space', 'click'] as const) {
	test(`leaving the workflow for the same route without one blocks confirm by ${via}`, async ({
		page
	}) => {
		const sent = commands(page);
		await page.goto(`${workspace}&scenario=claimed`);
		await startLabeling(page).click();
		const confirm = page.getByRole('button', { name: 'Confirm & next' });
		await expect(confirm).toHaveAttribute('aria-disabled', 'false');

		await navigateInApp(page, '/datasets/ds/annotate');
		await expect(page).toHaveURL(/\/datasets\/ds\/annotate$/);
		await expect(page.getByRole('heading', { name: 'Open a workflow' })).toBeVisible();
		await expect(confirm).toHaveAttribute('aria-disabled', 'true');
		if (via === 'Space') await page.locator('body').press('Space');
		// aria-disabled keeps the button focusable; force the click as a pointer would.
		else await confirm.click({ force: true });
		await page.waitForTimeout(300);
		expect(sent.confirm).toBe(0);

		// Coming back is a fresh visit: it shows the workflow but claims nothing.
		await page.goBack();
		await expect(page.getByRole('heading', { name: 'Nothing reserved for you yet' })).toBeVisible();
		expect(sent.acquire).toBe(1);
	});
}

test('Retry waits for all clear: clicking it while Space is still held sends nothing', async ({
	page
}) => {
	const sent = commands(page);
	await page.goto(`${workspace}&scenario=duplicateReceipt`);
	await startLabeling(page).click();
	await expect(page.getByRole('heading', { name: 'Box drawn by an annotator' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Confirm & next' })).toHaveAttribute(
		'aria-disabled',
		'false'
	);
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

	// Space confirms; the response is lost, so Retry appears while Space is held.
	await page.keyboard.down('Space');
	const retry = page.getByRole('alert').getByRole('button', { name: 'Retry' });
	await expect(retry).toBeVisible();
	expect(sent.confirm).toBe(1);
	await retry.click();
	await page.waitForTimeout(300);
	expect(sent.confirm).toBe(1);
	await expect(retry).toBeVisible();

	// After releasing everything, Retry sends the same confirmation again. Its
	// replayed receipt defers the next claim, which the automatic check finds.
	await page.keyboard.up('Space');
	await retry.click();
	await expect(page.getByRole('heading', { name: 'No objects need confirming' })).toBeVisible({
		timeout: 10_000
	});
	expect(sent.confirm).toBe(2);
});

test('leaving during retryLater stops the automatic checks', async ({ page }) => {
	const sent = commands(page);
	await page.goto(`${workspace}&scenario=retryLater`);
	await startLabeling(page).click();
	await expect(page.getByRole('heading', { name: 'Objects are almost ready' })).toBeVisible();
	expect(sent.acquire).toBe(1);
	await page.getByRole('link', { name: 'Labello' }).click();
	await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
	// The first automatic check would run after two seconds.
	await page.waitForTimeout(3_000);
	expect(sent.acquire).toBe(1);
});

test('signs in through local login, then starts labeling', async ({ page }) => {
	const sent = commands(page);
	await page.goto(`${workspace}&scenario=signedOut`);
	await expect(page).toHaveURL(/\/login\?next=/);
	await page.getByRole('button', { name: 'Sign in as local administrator' }).click();
	await expect(page.getByRole('button', { name: 'Account: Scenario annotator' })).toBeVisible();
	await expect(page).toHaveURL(/\/datasets\/ds\/annotate\?workflow=/);
	await expect(page.getByRole('heading', { name: 'Nothing reserved for you yet' })).toBeVisible();
	expect(sent.acquire).toBe(0);
	await startLabeling(page).click();
	await expect(page.getByRole('heading', { name: 'Box drawn by an annotator' })).toBeVisible();
});

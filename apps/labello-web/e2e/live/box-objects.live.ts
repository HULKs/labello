import { expect, test } from '@playwright/test';
import {
	navigateInApp,
	openWorkflow,
	openWorkflowForm,
	seedOneObject,
	send,
	signIn,
	uniqueDataset
} from './seed';

// The Inspector sits beside the canvas from 1288 px wide.
test.use({ viewport: { width: 1440, height: 900 } });

test('acquires, displays and confirms a real box object across a stale revision', async ({
	page
}) => {
	await signIn(page);
	const datasetId = uniqueDataset('e2e');
	await seedOneObject(page, datasetId);

	await openWorkflowForm(page, datasetId);
	const displayed = page.waitForResponse('**/api/work/display');
	await openWorkflow(page);
	await expect(page.getByTestId('object-source')).toHaveText('Drawn by an annotator.');
	const target = (await displayed).request().postDataJSON() as unknown;
	const confirm = page.getByRole('button', { name: 'Confirm & next' });
	await expect(confirm).toHaveAttribute('aria-disabled', 'false');

	// Displaying again renews the lease, so this tab's revision is stale.
	expect((await send(page, 'POST', '/work/display', { json: target })).status).toBe(200);
	await confirm.click();
	await expect(page.getByRole('alert').filter({ hasText: 'This object changed' })).toBeVisible();
	await expect(confirm).toHaveAttribute('aria-disabled', 'true');

	await page.getByRole('button', { name: 'Reload object' }).click();
	await expect(confirm).toHaveAttribute('aria-disabled', 'false');
	const committed = page.waitForResponse(
		(response) =>
			response.url().endsWith('/api/work/command') &&
			response.status() === 200 &&
			(response.request().postDataJSON() as { intent: { kind: string } }).intent.kind === 'confirm'
	);
	await confirm.click();
	await expect(page.getByRole('heading', { name: 'No objects need confirming' })).toBeVisible();

	// Replaying the committed command returns its original receipt, and never a second claim.
	const first = await committed;
	const original = (await first.json()) as { receipt: unknown };
	const replay = await send(page, 'POST', '/work/command', {
		json: first.request().postDataJSON() as unknown
	});
	expect(replay.status).toBe(200);
	expect(replay.body).toMatchObject({
		outcome: 'confirmed',
		receipt: original.receipt,
		next: { outcome: 'retryLater' }
	});
});

test('shows the real Data Saver preview and swaps in original detail without moving the view', async ({
	page
}) => {
	await signIn(page);
	const datasetId = uniqueDataset('e2e-canvas');
	await seedOneObject(page, datasetId, { width: 1600, height: 1200 });
	await openWorkflowForm(page, datasetId);
	await openWorkflow(page);
	await expect(page.getByTestId('object-source')).toHaveText('Drawn by an annotator.');

	// The server's Data Saver preview (1280 wide), laid out in original pixels.
	const canvas = page.getByRole('application', { name: 'Annotation canvas' });
	const image = canvas.locator('img');
	await expect(image).toHaveAttribute('data-quality', 'preview');
	const pixels = () =>
		image.evaluate((element: HTMLImageElement) => ({
			natural: element.naturalWidth,
			laidOut: element.style.width
		}));
	expect(await pixels()).toEqual({ natural: 1280, laidOut: '1600px' });

	await canvas.focus();
	await page.keyboard.press('+');
	const zoom = await canvas.getAttribute('data-zoom');
	expect(Number(zoom)).toBeCloseTo(1.25, 6);
	const transform = await image.evaluate((element: HTMLImageElement) => element.style.transform);

	await page.keyboard.press('l');
	await expect(image).toHaveAttribute('data-quality', 'original');
	expect(await pixels()).toEqual({ natural: 1600, laidOut: '1600px' });
	await expect(canvas).toHaveAttribute('data-zoom', zoom!);
	expect(await image.evaluate((element: HTMLImageElement) => element.style.transform)).toBe(
		transform
	);
});

for (const leave of ['Back', 'a different workflow'] as const) {
	test(`a held acquire announces nothing after leaving for ${leave}`, async ({ page }) => {
		await signIn(page);
		const datasetId = uniqueDataset(leave === 'Back' ? 'e2e-back' : 'e2e-elsewhere');
		await seedOneObject(page, datasetId);

		// Hold the response to the acquisition Check again sends after the confirmation.
		let acquires = 0;
		let release: () => void = () => {};
		const released = new Promise<void>((done) => (release = done));
		const held = new Promise<void>((resolve) => {
			void page.route('**/api/work/acquire', async (route) => {
				// Reserving the queue ahead opens nothing.
				if ((route.request().postDataJSON() as { prefetch?: boolean }).prefetch) {
					return route.continue();
				}
				acquires += 1;
				if (acquires !== 2) return route.continue();
				const response = await route.fetch();
				resolve();
				await released;
				await route.fulfill({ response });
			});
		});

		await openWorkflowForm(page, datasetId);
		await openWorkflow(page);
		const confirm = page.getByRole('button', { name: 'Confirm & next' });
		await expect(confirm).toHaveAttribute('aria-disabled', 'false');
		const status = page.getByTestId('work-status');
		await confirm.click();
		await expect(page.getByRole('heading', { name: 'No objects need confirming' })).toBeVisible();
		await expect(status).toHaveText('Confirmed.');
		await page.getByRole('button', { name: 'Check again' }).click();
		await held;

		// Leaving does not wait for an acquisition: it carries no input.
		await page.getByRole('link', { name: 'Labello' }).click();
		await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
		if (leave === 'Back') await page.goBack();
		else await navigateInApp(page, `/datasets/${datasetId}/annotate?workflow=bounding_box:other`);
		const idle = page.getByRole('heading', { name: 'Nothing reserved for you yet' });
		await expect(idle).toBeVisible();
		await expect(status).toHaveText('');

		const answered = page.waitForResponse('**/api/work/acquire');
		release();
		expect((await answered).ok()).toBe(true);
		// Give the obsolete continuation every chance to run before checking.
		await page.waitForTimeout(300);
		await expect(status).toHaveText('');
		await expect(idle).toBeVisible();
		expect(acquires).toBe(2);
	});
}

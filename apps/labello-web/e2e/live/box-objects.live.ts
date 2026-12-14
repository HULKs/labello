import { openWorkInspector } from '../work';
import { expect, test } from '@playwright/test';
import {
	navigateInApp,
	openWorkflow,
	openWorkflowForm,
	seedOneObject,
	send,
	signIn,
	taskId,
	uniqueDataset
} from './seed';

type Item = { assignmentId: string; source: unknown; writable: boolean };
type Outcome = { outcome: string; item: Item };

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
	await openWorkInspector(page);
	await expect(page.getByTestId('object-source')).toHaveText('Drawn by an annotator.');
	const target = (await displayed).request().postDataJSON() as unknown;
	const confirm = page.getByRole('button', { name: 'Confirm & next' });
	await expect(confirm).toHaveAttribute('aria-disabled', 'false');

	// Displaying again renews the lease, so this tab's revision is stale.
	// The object itself is unchanged: the confirmation goes through on the fresh one.
	expect((await send(page, 'POST', '/work/display', { json: target })).status).toBe(200);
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

test('a late initial availability answer cannot lock Overview after the last Object', async ({
	page
}) => {
	await signIn(page);
	const datasetId = uniqueDataset('late-availability');
	await seedOneObject(page, datasetId);
	let resume!: () => void;
	const release = new Promise<void>((done) => (resume = done));
	let received!: (closed: boolean) => void;
	const initial = new Promise<boolean>((done) => (received = done));
	const availability = '**/work-availability?kind=annotation';
	await page.route(
		availability,
		async (route) => {
			const response = await route.fetch();
			const { passes } = (await response.json()) as {
				passes: { pass: string; reason?: string }[];
			};
			received(passes.some((pass) => pass.pass === 'overview' && pass.reason === 'objectsPending'));
			await release;
			await route.fulfill({ response });
		},
		{ times: 1 }
	);
	try {
		await page.goto(`/datasets/${datasetId}/annotate?workflow=${taskId}`);
		await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
		await expect(page.getByTestId('box-handles')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
		expect(await initial).toBe(true);
		// The stream refresh reaches the dataset while availability is still outstanding.
		const refreshed = page.waitForResponse(`**/api/datasets/${datasetId}`);
		await page.getByRole('button', { name: 'Confirm & next' }).click();
		await expect(page.getByRole('heading', { name: 'No objects need confirming' })).toBeVisible();
		await refreshed;
	} finally {
		resume();
		await page.unrouteAll({ behavior: 'wait' });
	}
	const overview = page.getByRole('link', { name: 'Ball boxes, Overview' });
	await expect(overview).toHaveAttribute('href', /pass=overview/);
	await overview.click();
	await expect(page.getByRole('button', { name: /Submit & next/ })).toHaveAttribute(
		'aria-disabled',
		'false'
	);
});

test('shows the real Data Saver preview and swaps in original detail without moving the view', async ({
	page
}) => {
	await signIn(page);
	const datasetId = uniqueDataset('e2e-canvas');
	await seedOneObject(page, datasetId, { width: 1600, height: 1200 }, ['ann_e2e', 'ann_next']);
	await openWorkflowForm(page, datasetId);
	await page.evaluate(() => {
		const state = { zooms: [] as number[], frame: 0 };
		(window as unknown as { initialObjectFrames: typeof state }).initialObjectFrames = state;
		const capture = () => {
			const canvas = document.querySelector('[data-testid="viewport"]');
			if (canvas?.querySelector('img')) state.zooms.push(Number(canvas.getAttribute('data-zoom')));
			state.frame = requestAnimationFrame(capture);
		};
		state.frame = requestAnimationFrame(capture);
	});
	await openWorkflow(page);
	await expect(page.getByRole('button', { name: 'Inspector panel' })).toHaveAttribute(
		'aria-expanded',
		'false'
	);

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

	await expect
		.poll(() =>
			page.evaluate(
				() =>
					(window as unknown as { initialObjectFrames: { zooms: number[] } }).initialObjectFrames
						.zooms.length
			)
		)
		.toBeGreaterThan(0);
	const frames = await page.evaluate(() => {
		const state = (window as unknown as { initialObjectFrames: { zooms: number[]; frame: number } })
			.initialObjectFrames;
		cancelAnimationFrame(state.frame);
		return state.zooms;
	});
	expect(frames.every((zoom) => zoom > 1)).toBe(true);
	// Objects appears already framed around its target.
	await expect.poll(async () => Number(await canvas.getAttribute('data-zoom'))).toBeGreaterThan(1);
	const openedTransform = await image.evaluate(
		(element: HTMLImageElement) => element.style.transform
	);
	await page.getByRole('button', { name: 'Refocus', exact: true }).click();
	expect(await image.evaluate((element: HTMLImageElement) => element.style.transform)).toBe(
		openedTransform
	);
	await page.getByRole('button', { name: 'Fit', exact: true }).click();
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

	// The next object on the same decoded image gets its own initial framing.
	const active = canvas.locator('[data-active="true"]');
	const firstId = await active.getAttribute('data-object-id');
	await page.getByRole('button', { name: 'Fit', exact: true }).click();
	await expect(canvas).toHaveAttribute('data-zoom', '1');
	await page.getByRole('button', { name: 'Confirm & next' }).click();
	await expect(active).not.toHaveAttribute('data-object-id', firstId!);
	await expect.poll(async () => Number(await canvas.getAttribute('data-zoom'))).toBeGreaterThan(1);
	const nextTransform = await image.evaluate(
		(element: HTMLImageElement) => element.style.transform
	);
	await page.getByRole('button', { name: 'Refocus', exact: true }).click();
	expect(await image.evaluate((element: HTMLImageElement) => element.style.transform)).toBe(
		nextTransform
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
		const empty = page.getByRole('status', { name: 'No objects need confirming' });
		await expect(empty).toBeVisible();
		await expect(status).toHaveText('Confirmed.');
		// The Workflow panel can also offer Check again to refresh availability.
		await empty.getByRole('button', { name: 'Check again' }).click();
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

test('closing the page gives up the items reserved ahead, and a reload opens the same one', async ({
	page
}) => {
	await signIn(page);
	const datasetId = uniqueDataset('e2e-close');
	await seedOneObject(page, datasetId, undefined, ['ann_e2e', 'ann_next']);
	await openWorkflowForm(page, datasetId);
	const displayed = page.waitForResponse('**/api/work/display');
	const reservation = () =>
		page.waitForResponse(async (response) => {
			if (!response.url().endsWith('/api/work/acquire')) return false;
			const { prefetch } = response.request().postDataJSON() as { prefetch?: boolean };
			return !!prefetch && ((await response.json()) as Outcome).outcome === 'claimed';
		});
	const reserved = reservation();
	await openWorkflow(page);
	const shown = (await (await displayed).json()) as Item;
	const ahead = ((await (await reserved).json()) as Outcome).item;
	expect(ahead.assignmentId).not.toBe(shown.assignmentId);
	const confirm = page.getByRole('button', { name: 'Confirm & next' });
	await expect(confirm).toHaveAttribute('aria-disabled', 'false');

	// Into the back/forward cache and back: released, then reserved anew.
	const released = page.waitForResponse('**/api/work/release?unseenOnly=true');
	const refilled = reservation();
	await page.evaluate(() => {
		for (const type of ['pagehide', 'pageshow'])
			window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }));
	});
	expect((await released).status()).toBe(200);
	expect(((await (await refilled).json()) as Outcome).item.source).toEqual(ahead.source);

	// Another workspace can't have the item ahead while this page is open.
	const acquire = async () => {
		const opened = await send(page, 'POST', '/workspaces');
		const { workspaceToken } = opened.body as { workspaceToken: string };
		const sent = await send(page, 'POST', '/work/acquire', {
			json: {
				selection: { datasetId, taskId, kind: 'annotation', variant: 'objects', workspaceToken },
				prefetch: true,
				excludedAssignmentIds: [shown.assignmentId]
			}
		});
		return sent.body as Outcome;
	};
	expect((await acquire()).item?.writable ?? false).toBe(false);

	// Unloading the document releases it, with a request the server accepts.
	await page.goto('/');
	await expect
		.poll(async () => {
			const outcome = await acquire();
			return outcome.outcome === 'claimed' && outcome.item.writable && outcome.item.source;
		})
		.toEqual(ahead.source);

	// The item that was on screen kept its lease.
	await openWorkflowForm(page, datasetId);
	const again = page.waitForResponse('**/api/work/acquire');
	await openWorkflow(page);
	expect(((await (await again).json()) as Outcome).item.assignmentId).toBe(shown.assignmentId);
});

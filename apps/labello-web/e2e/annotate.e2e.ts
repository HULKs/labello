import { openWorkInspector } from './work';
import { boxLeft, expectBoxLeft } from './box';
import { expect, test, type CDPSession, type Page } from '@playwright/test';

// Package 32 journeys on the production annotation route against the
// workbench scenario: box and pose editors bound to the work coordinator's
// drafts, pointer, pen, touch and keyboard input, recovery after a reload
// (D09, D10), the workflow-switch suggestion (A1) and the viewport matrix.

const annotate = '/datasets/robots/annotate';

interface Command {
	intent: { kind: string; [key: string]: unknown };
}

/** Every work command the scenario server accepted. */
function commands(page: Page): Promise<Command[]> {
	return page.evaluate(
		() => (window.labelloScenario?.workbench.commands() ?? []) as unknown as Command[]
	);
}

async function open(page: Page, link: string) {
	await page.goto(`${annotate}?scenario=workbench`);
	await page.getByRole('link', { name: link }).click();
	await expect(page.getByTestId('work-item')).toBeVisible();
	await expect(canvas(page).locator('img')).toBeVisible();
}

const canvas = (page: Page) => page.getByRole('application', { name: 'Annotation canvas' });
const saveStatus = (page: Page) => page.getByTestId('save-status');
const primary = (page: Page, name: string) => page.getByRole('button', { name, exact: false });

async function expectImageBar(page: Page) {
	const bar = page.getByTestId('image-bar');
	const buttons = bar.getByRole('button');
	for (const [index, label] of [
		'Workflow panel',
		'Instructions',
		'Load original detail'
	].entries()) {
		await expect(buttons.nth(index)).toHaveAccessibleName(label);
		await expect(buttons.nth(index)).toBeInViewport();
	}
	await expect(
		page
			.getByTestId('work-workspace')
			.getByRole('button', { name: /More actions|Zoom in|Zoom out/ })
	).toHaveCount(0);
	const offset = await bar.evaluate((node) => {
		const bounds = node.getBoundingClientRect();
		const name = node.querySelector('p')!.getBoundingClientRect();
		return Math.abs(name.left + name.width / 2 - (bounds.left + bounds.width / 2));
	});
	expect(offset).toBeLessThan(1);
}

/** Leave the canvas so Space reaches the decision, as after clicking elsewhere. */
async function blur(page: Page) {
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

/** Original pixels to page coordinates through the displayed image. */
async function toScreen(page: Page, x: number, y: number) {
	const image = await canvas(page).locator('img').boundingBox();
	if (!image) throw new Error('no image');
	return { x: image.x + (x * image.width) / 1600, y: image.y + (y * image.height) / 1200 };
}

type Input = 'mouse' | 'pen' | 'touch';

async function drag(
	page: Page,
	cdp: CDPSession,
	input: Input,
	from: { x: number; y: number },
	by: { x: number; y: number }
) {
	const steps = 6;
	const at = (step: number) => ({
		x: from.x + (by.x * step) / steps,
		y: from.y + (by.y * step) / steps
	});
	if (input === 'mouse') {
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		for (let step = 1; step <= steps; step += 1) await page.mouse.move(at(step).x, at(step).y);
		await page.mouse.up();
		return;
	}
	if (input === 'pen') {
		const send = (
			type: 'mousePressed' | 'mouseMoved' | 'mouseReleased',
			point: { x: number; y: number },
			buttons: number
		) =>
			cdp.send('Input.dispatchMouseEvent', {
				type,
				x: point.x,
				y: point.y,
				button: 'left',
				buttons,
				clickCount: 1,
				pointerType: 'pen'
			});
		await send('mousePressed', from, 1);
		for (let step = 1; step <= steps; step += 1) await send('mouseMoved', at(step), 1);
		await send('mouseReleased', at(steps), 0);
		return;
	}
	await cdp.send('Input.dispatchTouchEvent', {
		type: 'touchStart',
		touchPoints: [{ x: from.x, y: from.y, id: 0 }]
	});
	for (let step = 1; step <= steps; step += 1)
		await cdp.send('Input.dispatchTouchEvent', {
			type: 'touchMove',
			touchPoints: [{ ...at(step), id: 0 }]
		});
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** After a reload the old tab's lease is still held: take it over, as a person would. */
async function resume(page: Page) {
	await page.getByRole('main').getByRole('button', { name: 'Start labeling' }).click();
	const takeOver = page.getByRole('button', { name: 'Take over' });
	const item = page.getByTestId('work-item');
	await expect(item).toBeVisible();
	if (await takeOver.isVisible()) await takeOver.click();
	await expect(takeOver).toHaveCount(0);
}

test.describe('desktop', () => {
	test.use({ viewport: { width: 1440, height: 900 } });

	test('workflow image counts stay below the selected and unselected pass labels', async ({
		page
	}) => {
		await open(page, 'Robot boxes, Objects');
		for (const [pass, count] of [
			['Objects', '2'],
			['Overview', '1']
		] as const) {
			const link = page.getByRole('link', { name: `Robot boxes, ${pass}` });
			const images = link.getByText(count, { exact: true });
			await expect(images).toBeVisible();
			const label = (await link.getByText(pass, { exact: true }).boundingBox())!;
			const row = (await images.boundingBox())!;
			expect(row.y).toBeGreaterThanOrEqual(label.y + label.height);
		}
	});

	test('names the workspace regions, workflows and canvas for assistive technology', async ({
		page
	}) => {
		await open(page, 'Robot boxes, Objects');
		const workflows = page.getByRole('navigation', { name: 'Workflow' });
		await expect(
			workflows.getByRole('link', { name: 'Robot boxes, Objects' })
		).toHaveAccessibleDescription(/2 images/);
		await expect(
			workflows.getByRole('link', { name: 'Robot boxes, Overview' })
		).toHaveAccessibleDescription(/1 image/);
		await expect(workflows.getByRole('img', { name: '+25% labeling score' })).toBeVisible();
		await expect(
			workflows.getByRole('link', { name: 'Robot pose, Overview' })
		).toHaveAccessibleDescription(/\+25% labeling score/);
		await expect(
			workflows.getByRole('link', { name: 'Robot pose, Objects' })
		).not.toHaveAccessibleDescription(/labeling score/);
		await expect(workflows.getByRole('link', { name: 'Ball boxes, Overview' })).toBeDisabled();
		await expect(workflows).not.toContainText(
			/labeling score until|Last workflow on|need review next|nothing left to annotate|no objects to confirm/i,
			{ useInnerText: true }
		);
		await expect(page.getByRole('link', { name: 'Robot boxes, Objects' })).toHaveAttribute(
			'aria-current',
			'page'
		);
		await openWorkInspector(page);
		await expect(page.getByTestId('geometry-fields')).toHaveCount(0);
		await expect(page.getByRole('toolbar', { name: 'Image view' })).toBeVisible();
		await expect(page.getByRole('toolbar', { name: 'Decisions' })).toBeVisible();
		await expect(canvas(page)).toBeVisible();
		await expect(page.getByTestId('object-source')).toHaveText('Drawn by an annotator.');
		await expect(page.getByRole('heading', { name: 'Objects', level: 1 })).toBeVisible();
		await expect(page.getByText('Bounding box, Robot boxes.')).toBeVisible();
		await canvas(page).press('i');
		await expect(page.getByTestId('work-inspector')).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Inspector panel' })).toHaveAttribute(
			'aria-expanded',
			'false'
		);
	});

	test('the image bar opens instructions and original detail, and zoom stays on the keyboard', async ({
		page
	}) => {
		await open(page, 'Robot boxes, Objects');
		await expectImageBar(page);
		const bar = page.getByTestId('image-bar');
		await bar.getByRole('button', { name: 'Instructions' }).click();
		await expect(page.getByRole('dialog', { name: 'Robot boxes' })).toBeVisible();
		await page.keyboard.press('Escape');
		await bar.getByRole('button', { name: 'Load original detail' }).click();
		await expect(canvas(page).locator('img')).toHaveAttribute('data-quality', 'original');
		await bar.getByRole('button', { name: 'Fit' }).click();
		await canvas(page).focus();
		await page.keyboard.press('+');
		await expect
			.poll(async () => Number(await canvas(page).getAttribute('data-zoom')))
			.toBeGreaterThan(1);
		await page.keyboard.press('-');
		await expect(canvas(page)).toHaveAttribute('data-zoom', '1');
	});

	test('arrow keys move the box, the draft reaches the server and Space confirms it', async ({
		page
	}) => {
		await open(page, 'Robot boxes, Objects');
		await openWorkInspector(page);

		await expectBoxLeft(page, 240);
		await canvas(page).focus();
		for (let press = 0; press < 3; press += 1) await page.keyboard.press('ArrowRight');
		await expectBoxLeft(page, 243);
		await expect(saveStatus(page)).toHaveText('Saved to server');
		await expectImageBar(page);
		await blur(page);
		await page.keyboard.press('Space');
		await expect(page.getByTestId('object-source')).toHaveText(
			/From a prediction\.\s*· 90% confidence/
		);
		const sent = await commands(page);
		const confirm = sent.find((command) => command.intent.kind === 'confirm');
		expect(JSON.stringify(confirm?.intent)).toContain('"annotationId":"robot-1"');
		const changes = confirm?.intent.changes as { geometry: { x: number } }[];
		expect(changes[0]?.geometry.x).toBeCloseTo(243 / 1600, 4);
	});

	for (const input of ['mouse', 'pen', 'touch'] as const) {
		test(`a ${input} drag moves the box and saves it as a draft`, async ({ page }) => {
			const cdp = await page.context().newCDPSession(page);
			await open(page, 'Robot boxes, Objects');

			await expectBoxLeft(page, 240);
			// The centre of robot-1: (0.15 + 0.06) × 1600, (0.2 + 0.15) × 1200.
			const from = await toScreen(page, 336, 420);
			const image = await canvas(page).locator('img').boundingBox();
			await drag(page, cdp, input, from, { x: 60, y: 0 });
			const moved = Math.round(240 + (60 * 1600) / image!.width);
			await expect.poll(() => boxLeft(page)).toBeGreaterThanOrEqual(moved - 2);
			expect(await boxLeft(page)).toBeLessThanOrEqual(moved + 2);
			await expect(saveStatus(page)).toHaveText('Saved to server');
			const saved = (await commands(page)).filter((command) => command.intent.kind === 'saveDraft');
			expect(saved.length).toBeGreaterThan(0);
		});
	}

	test('a prediction: D discards it, and exhausting Objects offers Overview before another workflow (A1)', async ({
		page
	}) => {
		await open(page, 'Robot boxes, Objects');
		await openWorkInspector(page);
		await blur(page);
		await page.keyboard.press('Space');
		await expect(page.getByTestId('object-source')).toHaveText(
			/From a prediction\.\s*· 90% confidence/
		);
		// Decisions open once the server records the item as displayed.
		await expect(page.getByRole('button', { name: 'Confirm & next' })).toHaveAttribute(
			'aria-disabled',
			'false'
		);
		await page.keyboard.press('d');
		await expect(page.getByRole('heading', { name: 'No objects need confirming' })).toBeVisible();
		const kinds = (await commands(page)).map((command) => command.intent.kind);
		expect(kinds).toEqual(['confirm', 'confirmSuggestionDeletion']);

		const strip = page.getByRole('region', { name: 'Workflow suggestion' });
		await expect(strip).toBeVisible();
		await expect(strip.getByRole('status')).toContainText(
			'Robot boxes · Bounding boxes · Overview'
		);
		await expect(strip).toContainText('last workflow needed to finish an image');
		// The suggestion announces politely and never takes focus.
		await expect(strip.getByRole('status')).toHaveAttribute('aria-live', 'polite');
		expect(await strip.evaluate((node) => node.contains(document.activeElement))).toBe(false);
		await strip.getByRole('button', { name: 'Switch to Robot boxes, Overview' }).click();
		await expect(page).toHaveURL(/workflow=robot-boxes&pass=overview/);
		await expect(primary(page, 'Submit & next')).toHaveAttribute('aria-disabled', 'false');
	});

	test('Space submits an Overview image for review, not the disabled Confirm & next', async ({
		page
	}) => {
		await open(page, 'Robot boxes, Overview');
		const submit = primary(page, 'Submit & next');
		await expect(submit).toHaveAttribute('aria-disabled', 'false');
		await blur(page);
		await page.keyboard.press('Space');
		await expect
			.poll(async () => (await commands(page)).map((command) => command.intent.kind))
			.toEqual(['confirm']);
	});

	test('review feedback reaches the annotator, and its failure never blocks the work', async ({
		page
	}) => {
		await open(page, 'Robot boxes, Objects');
		await openWorkInspector(page);
		const heard = page.getByRole('region', { name: 'From review' });
		await expect(heard).toContainText('The box leaves out the raised arm.');
		await expect(heard).toContainText('@rae, 2026-01-02 09:30 UTC');

		await open(page, 'Ball boxes, Objects');
		await openWorkInspector(page);
		await expect(page.getByText('Review feedback didn’t load.')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Confirm & next' })).toHaveAttribute(
			'aria-disabled',
			'false'
		);
	});

	test('Stay here dismisses the suggestion at this boundary, not a later one', async ({ page }) => {
		await open(page, 'Robot boxes, Objects');
		await openWorkInspector(page);
		await blur(page);
		await page.keyboard.press('Space');
		const strip = page.getByRole('region', { name: 'Workflow suggestion' });
		await expect(strip).toBeVisible();
		await expect(strip.getByRole('status')).toContainText(
			'Switching now could help finish images sooner.'
		);
		await expect(
			strip.getByRole('button', { name: 'Switch to Robot boxes, Overview' })
		).toBeVisible();
		await strip.getByRole('button', { name: 'Stay here' }).click();
		await expect(strip).toHaveCount(0);
		await expect(page.getByTestId('object-source')).toHaveText(
			/From a prediction\.\s*· 90% confidence/
		);
		// The server's next suggestion waits for the next item boundary.
		await expect
			.poll(async () =>
				(await commands(page)).length >= 1 ? page.getByTestId('switch-suggestion').count() : -1
			)
			.toBe(0);
		await page.waitForTimeout(300);
		await expect(strip).toHaveCount(0);
		// The queue's end is a new boundary: its suggestion shows.
		await expect(primary(page, 'Confirm & next')).toHaveAttribute('aria-disabled', 'false');
		await page.keyboard.press('Space');
		await expect(page.getByRole('heading', { name: 'No objects need confirming' })).toBeVisible();
		await expect(strip).toBeVisible();
	});

	test('auto-continuation waits for the final object before opening Overview', async ({ page }) => {
		await open(page, 'Robot boxes, Objects');
		await page.evaluate(() => {
			window.labelloScenario!.workbench.continueWithOtherWorkflows = true;
		});
		const confirm = primary(page, 'Confirm & next');
		await expect(confirm).toHaveAttribute('aria-disabled', 'false');
		await confirm.click();
		await expect(page.getByTestId('work-item')).toHaveAttribute('data-image', 'frame-2');
		await expect(
			page.getByRole('button', { name: 'Switch to Robot boxes, Overview' })
		).toBeVisible();
		await expect(confirm).toHaveAttribute('aria-disabled', 'false');
		await confirm.click();
		await expect(page).toHaveURL(/workflow=robot-boxes&pass=overview/);
		await expect(page.getByTestId('work-item')).toHaveAttribute('data-image', 'frame-3');
		await expect(page.getByTestId('switch-suggestion')).toHaveCount(0);
	});

	test('Continue with other workflows opens the suggested workflow when the queue runs out', async ({
		page
	}) => {
		await open(page, 'Ball boxes, Objects');
		await openWorkInspector(page);
		await page.evaluate(() => {
			if (window.labelloScenario)
				window.labelloScenario.workbench.continueWithOtherWorkflows = true;
		});
		await blur(page);
		await page.keyboard.press('Space');
		await expect(page).toHaveURL(/workflow=robot-boxes/);
		await expect(page.getByText('Bounding box, Robot boxes.')).toBeVisible();
		await expect(page.getByTestId('object-source')).toHaveText('Drawn by an annotator.');
	});

	test('Delete clears an Objects answer, H reflects placement and Undo restores the point', async ({
		page
	}) => {
		await open(page, 'Robot pose, Objects');
		await openWorkInspector(page);
		const points = page.getByTestId('point-list');
		const head = points.locator('[data-slot-index="1"]');
		const toggle = page.getByRole('button', { name: 'Occluded', exact: true });
		await head.getByRole('button').first().click();
		await canvas(page).focus();
		await page.keyboard.press('h');
		await expect(toggle).toHaveAttribute('aria-pressed', 'true');
		await expect(head).toHaveAttribute('data-slot-state', 'occluded');
		await page.keyboard.press('Delete');
		await page.keyboard.press('Delete');
		await expect(head).toHaveAttribute('data-slot-state', 'unanswered');
		await expect(points.getByRole('meter')).toHaveAttribute('aria-valuenow', '0');
		await expect(toggle).toHaveAttribute('aria-pressed', 'false');
		await expect(page.getByRole('button', { name: 'Delete pose' })).toHaveCount(0);
		await page.keyboard.press('h');
		await expect(toggle).toHaveAttribute('aria-pressed', 'true');
		await expect(head).toContainText('Next placement is occluded.');
		await page.keyboard.press('Control+z');
		await expect(head).toHaveAttribute('data-slot-state', 'occluded');
		await expect(points.getByRole('meter')).toHaveAttribute('aria-valuenow', '1');
		await head.getByRole('combobox').focus();
		await page.keyboard.press('Delete');
		await expect(head).toHaveAttribute('data-slot-state', 'occluded');
	});

	test('Delete removes the selected Overview box from the object list and Undo restores it', async ({
		page
	}) => {
		await open(page, 'Robot boxes, Overview');
		await openWorkInspector(page);
		const box = page.getByRole('option', { name: /Robot 1/ });
		await box.click();
		await expect(
			page.getByTestId('work-inspector').getByRole('heading', { name: 'Robot 1' })
		).toBeVisible();
		await page.keyboard.press('Delete');
		await expect(box).toHaveCount(0);
		await canvas(page).focus();
		await page.keyboard.press('Control+z');
		await expect(box).toBeVisible();
	});

	test('D09: two Not present answers survive a reload of the production route', async ({
		page
	}) => {
		await open(page, 'Robot pose, Objects');
		await openWorkInspector(page);
		const points = page.getByTestId('point-list');
		const row = (name: string) => points.locator('li').filter({ hasText: name });
		await expect(row('left hand')).toContainText('Placing next');
		await page.keyboard.press('n');
		await expect(row('left hand')).toContainText('Not present');
		await expect(saveStatus(page)).toHaveText('Saved to server');

		await page.reload();
		await resume(page);
		await openWorkInspector(page);
		await expect(row('left hand')).toContainText('Not present');
		await row('right hand').getByRole('button').first().click();
		await page.keyboard.press('n');
		await expect(row('right hand')).toContainText('Not present');
		await expect(saveStatus(page)).toHaveText('Saved to server');

		await page.reload();
		await resume(page);
		await openWorkInspector(page);
		await expect(row('left hand')).toContainText('Not present');
		await expect(row('right hand')).toContainText('Not present');
		const drafts = (await commands(page)).filter((command) => command.intent.kind === 'saveDraft');
		const last = drafts.at(-1)?.intent.draft as { geometry: { slots: { state: string }[] } };
		expect(last.geometry.slots.map((slot) => slot.state)).toEqual([
			'absent',
			'positioned',
			'absent',
			'unanswered',
			'unanswered'
		]);
	});

	test('Overview starts another pose from the button, shortcut or action search without submitting', async ({
		page
	}) => {
		await open(page, 'Robot pose, Overview');
		await openWorkInspector(page);
		const view = canvas(page);
		const add = page.getByRole('button', { name: 'Add missing object', exact: true });
		const points = page.getByTestId('point-list');
		const poses = page.getByTestId('pose-list').getByRole('option');
		await view.press('Enter');
		await expect(add).toBeDisabled();
		await view.press('m');
		await expect(points).toContainText('1 of 5');
		for (let i = 1; i < 5; i++) await view.press('Enter');
		await expect(add).toBeEnabled();
		await add.click();
		await expect(points).toContainText('New pose');
		await poses.first().click();
		await view.press('m');
		await expect(points).toContainText('New pose');
		await poses.first().click();
		await view.press('Control+k');
		await expect(page.getByRole('dialog', { name: 'Search actions' })).toBeVisible();
		await page.keyboard.type('Add missing object');
		await page.keyboard.press('Enter');
		await expect(points).toContainText('New pose');
		await expect(view).toBeFocused();
		for (let i = 0; i < 5; i++) await page.keyboard.press('Enter');
		await expect(poses).toHaveCount(2);
		await expect(points).toContainText('5 of 5');
		expect((await commands(page)).every(({ intent }) => intent.kind === 'saveDraft')).toBe(true);
	});

	test('D10: Not present on the optional first keypoint of an empty pose is kept', async ({
		page
	}) => {
		await open(page, 'Robot pose, Overview');
		await openWorkInspector(page);
		await expect(page.getByRole('button', { name: /Submit image/ })).toBeVisible();
		await page.keyboard.press('n');
		const points = page.getByTestId('point-list');
		await expect(points.locator('li').filter({ hasText: 'left hand' })).toContainText(
			'Not present'
		);
		await expect(saveStatus(page)).toHaveText('Saved to server');
		const save = (await commands(page)).findLast((command) => command.intent.kind === 'saveDraft');
		const draft = save?.intent.draft as {
			kind: string;
			changes: { kind: string; geometry: { slots: { state: string }[] } }[];
		};
		expect(draft.kind).toBe('overview');
		expect(draft.changes[0]?.kind).toBe('add');
		expect(draft.changes[0]?.geometry.slots[0]?.state).toBe('absent');

		await page.reload();
		await resume(page);
		await openWorkInspector(page);
		await expect(points.locator('li').filter({ hasText: 'left hand' })).toContainText(
			'Not present'
		);
		await expect(page.getByRole('button', { name: /Submit image/ })).toBeVisible();
	});
});

test.describe('medium', () => {
	test.use({ viewport: { width: 820, height: 1180 } });

	test('W and I open the panels as drawers and return focus to their toggles', async ({ page }) => {
		await open(page, 'Robot boxes, Objects');
		await blur(page);
		await page.keyboard.press('w');
		const drawer = page.getByRole('dialog', { name: 'Workflow' });
		await expect(drawer).toBeVisible();
		await expect(drawer.getByRole('link', { name: 'Robot boxes, Objects' })).toBeVisible();
		await page.keyboard.press('w');
		await expect(drawer).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Workflow panel' })).toBeFocused();

		await page.keyboard.press('i');
		const inspector = page.getByRole('dialog', { name: 'Inspector' });
		await expect(inspector.getByRole('listbox', { name: 'Objects' })).toBeVisible();
		await expect(inspector.getByTestId('geometry-fields')).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(inspector).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Inspector panel' })).toBeFocused();
	});
});

const matrix = [
	{ name: 'desktop', width: 1440, height: 1000, deviceScaleFactor: 1 },
	{ name: 'ipad', width: 820, height: 1180, deviceScaleFactor: 2 },
	{ name: 'phone', width: 390, height: 844, deviceScaleFactor: 3 },
	{ name: 'zoom200', width: 644, height: 410, deviceScaleFactor: 2 },
	{ name: 'phone320', width: 320, height: 568, deviceScaleFactor: 2 },
	{ name: 'short320', width: 320, height: 320, deviceScaleFactor: 2 }
];

for (const viewport of matrix) {
	test.describe(`viewport ${viewport.name}`, () => {
		test.use({
			viewport: { width: viewport.width, height: viewport.height },
			deviceScaleFactor: viewport.deviceScaleFactor
		});

		for (const [label, link] of [
			['box Objects', 'Robot boxes, Objects'],
			['pose Objects', 'Robot pose, Objects']
		] as const) {
			test(`${label}: canvas, panels and the primary decision fit without sideways scrolling`, async ({
				page
			}, testInfo) => {
				await page.goto(`${annotate}?scenario=workbench`);
				await page.getByRole('link', { name: link }).click();
				await expect(canvas(page)).toBeVisible();
				const confirm = primary(page, 'Confirm & next');
				await expect(confirm).toBeVisible();
				await expect(confirm).toBeInViewport();
				await expectImageBar(page);
				await expect(page.getByRole('button', { name: 'Inspector panel' })).toBeVisible();
				// The workspace never widens the page. (At 644 px the shell's app bar
				// itself overflows; that belongs to package 28.)
				const workspace = page.getByTestId('work-workspace');
				expect(
					await workspace.evaluate(
						(node) => node.getBoundingClientRect().right - document.documentElement.clientWidth
					)
				).toBeLessThanOrEqual(0);
				expect(await workspace.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
				if (label === 'pose Objects' && viewport.width < 1288) {
					await page.getByRole('button', { name: 'Inspector panel' }).click();
					const drawer = page.getByRole('dialog', { name: 'Inspector' });
					const point = drawer.getByRole('combobox', { name: 'left hand answer' });
					await expect(point).toBeVisible();
					await point.selectOption('absent');
					await expect(drawer.getByRole('button', { name: /right hand/ })).toBeFocused();
					await drawer.getByRole('button', { name: /left hand/ }).click();
					await expect(point).toHaveValue('absent');
					await expect(drawer.getByRole('button', { name: 'Clear answer' })).toBeVisible();
					expect(
						await drawer
							.getByTestId('work-inspector')
							.evaluate((node) => node.scrollWidth - node.clientWidth)
					).toBe(0);
					await page.keyboard.press('Escape');
					await expect(page.getByRole('button', { name: 'Inspector panel' })).toBeFocused();
				}
				await testInfo.attach(`${viewport.name}-${label}`, {
					body: await page.screenshot(),
					contentType: 'image/png'
				});
				if (viewport.name === 'short320') {
					await page.evaluate(() => (document.documentElement.style.fontSize = '18px'));
					await expect
						.poll(() => canvas(page).evaluate((el) => el.clientHeight))
						.toBeGreaterThanOrEqual(44);
					await expect(confirm).toBeInViewport({ ratio: 1 });
					await expectImageBar(page);
					expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
				}
			});
		}
	});
}

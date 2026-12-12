import { expect, test, type Page } from '@playwright/test';
import goldenJson from '../src/lib/canvas/golden/box-geometry.json' with { type: 'json' };

// The box canvas in a real browser: golden gestures replayed with real
// pointer events at each device pixel ratio, keyboard geometry, the
// accessible object list, navigation, original detail, pen and touch.

interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}
interface Vector {
	name: string;
	replay?: boolean;
	path: { x: number; y: number }[];
	cancel?: boolean;
	expect: {
		edit: null | { kind: 'add'; rect: Rect } | { kind: 'change'; id: string; rect: Rect };
		selected: string | null;
	};
}
const gestures = goldenJson.gestures as unknown as Vector[];

interface Snapshot {
	objects: { id: string; rect: Rect; classId: string }[];
	selected: string | null;
	changes: number;
	zoom: number;
	offsetX: number;
	offsetY: number;
	quality: string | undefined;
}

async function ready(page: Page, url: string) {
	await page.goto(url);
	await page.waitForFunction(() => {
		const canvas = (window as unknown as { labelloCanvas?: Harness }).labelloCanvas;
		return canvas?.source.phase === 'ready' && !!canvas.controller.frame;
	});
	await expect(page.locator('[data-testid="viewport"] img')).toBeVisible();
}

interface Harness {
	editor: {
		draft: { objects: Snapshot['objects'] };
		selectedId?: string;
		select(id: string): void;
	};
	controller: {
		frame?: unknown;
		view: { zoom: number; offsetX: number; offsetY: number };
		transform?: { scale: number; offsetX: number; offsetY: number };
	};
	source: { phase: string; picture?: { quality: string }; liveUrls: number };
	changes: unknown[];
}

function snapshot(page: Page): Promise<Snapshot> {
	return page.evaluate(() => {
		const canvas = (window as unknown as { labelloCanvas: Harness }).labelloCanvas;
		return {
			objects: canvas.editor.draft.objects.map(({ id, rect, classId }) => ({ id, rect, classId })),
			selected: canvas.editor.selectedId ?? null,
			changes: canvas.changes.length,
			zoom: canvas.controller.view.zoom,
			offsetX: canvas.controller.view.offsetX,
			offsetY: canvas.controller.view.offsetY,
			quality: canvas.source.picture?.quality
		};
	});
}

function expectRect(actual: Rect | undefined, expected: Rect, tolerance = 1e-6) {
	expect(actual).toBeDefined();
	for (const key of ['x', 'y', 'width', 'height'] as const)
		expect(Math.abs(actual![key] - expected[key])).toBeLessThanOrEqual(
			tolerance * Math.max(1, Math.abs(expected[key]))
		);
}

/** An SVG mark's geometry (no stroke) in CSS pixels relative to the viewport. */
function screenGeometry(page: Page, selector: string): Promise<Rect> {
	return page
		.locator(selector)
		.first()
		.evaluate((element: SVGGraphicsElement) => {
			const box = element.getBBox();
			const matrix = element.getScreenCTM()!;
			const surface = element.closest('[data-testid="viewport"]')!.getBoundingClientRect();
			return {
				x: box.x * matrix.a + matrix.e - surface.left,
				y: box.y * matrix.d + matrix.f - surface.top,
				width: box.width * matrix.a,
				height: box.height * matrix.d
			};
		});
}

function setReadOnly(page: Page, value: boolean) {
	return page.evaluate((value) => {
		(
			window as unknown as { labelloCanvas: { editor: { readOnly: boolean } } }
		).labelloCanvas.editor.readOnly = value;
	}, value);
}

async function viewportOrigin(page: Page) {
	const box = await page.getByTestId('viewport').boundingBox();
	expect(box).not.toBeNull();
	return { x: box!.x, y: box!.y };
}

for (const deviceScaleFactor of [1, 2, 3]) {
	test.describe(`golden gestures at DPR ${deviceScaleFactor}`, () => {
		test.use({ viewport: { width: 1288, height: 820 }, deviceScaleFactor });

		gestures.forEach((vector, index) => {
			if (vector.replay === false) return;
			test(vector.name, async ({ page }) => {
				await ready(page, `/dev/canvas?vector=${index}`);
				const origin = await viewportOrigin(page);
				const [first, ...rest] = vector.path;
				await page.mouse.move(origin.x + first!.x, origin.y + first!.y);
				await page.mouse.down();
				for (const point of rest) await page.mouse.move(origin.x + point.x, origin.y + point.y);
				if (vector.cancel) {
					await expect(page.locator('[data-draft="true"]')).toBeVisible();
					await page.keyboard.press('Escape');
				}
				await page.mouse.up();
				const state = await snapshot(page);
				expect(state.selected).toBe(vector.expect.selected);
				const edit = vector.expect.edit;
				if (!edit) {
					expect(state.changes).toBe(0);
					return;
				}
				expect(state.changes).toBe(1);
				const id = edit.kind === 'add' ? 'new-1' : edit.id;
				expectRect(state.objects.find((object) => object.id === id)?.rect, edit.rect);
				// The renderer draws the committed box where the transform puts it.
				const drawn = await screenGeometry(page, `[data-object-id="${id}"] [data-mark="outline"]`);
				const transform = await page.evaluate(
					() =>
						(window as unknown as { labelloCanvas: Harness }).labelloCanvas.controller.transform!
				);
				expectRect(drawn, {
					x: edit.rect.x * transform.scale + transform.offsetX,
					y: edit.rect.y * transform.scale + transform.offsetY,
					width: edit.rect.width * transform.scale,
					height: edit.rect.height * transform.scale
				});
			});
		});

		test('hit tolerance is 12 CSS pixels whatever the device pixel ratio', async ({ page }) => {
			const index = gestures.findIndex((vector) => vector.name === 'a move keeps both extents');
			await ready(page, `/dev/canvas?vector=${index}`);
			const origin = await viewportOrigin(page);
			// Box a's north-west handle is at screen (50, 50); press 10 CSS pixels left of it.
			await page.mouse.move(origin.x + 40, origin.y + 50);
			await page.mouse.down();
			await page.mouse.move(origin.x + 20, origin.y + 30);
			await page.mouse.up();
			const state = await snapshot(page);
			expectRect(state.objects.find((object) => object.id === 'a')?.rect, {
				x: 40,
				y: 60,
				width: 460,
				height: 340
			});
		});
	});
}

test.describe('keyboard geometry', () => {
	test.use({ viewport: { width: 1288, height: 820 } });

	test('moves and resizes in original pixels and undoes the run in one step', async ({ page }) => {
		const index = gestures.findIndex((vector) => vector.name === 'a move keeps both extents');
		await ready(page, `/dev/canvas?vector=${index}`);
		const canvas = page.getByRole('application', { name: 'Annotation canvas' });
		await canvas.focus();
		await expect(canvas).toBeFocused();
		for (let press = 0; press < 3; press += 1) await page.keyboard.press('ArrowRight');
		await page.keyboard.press('Shift+ArrowDown');
		await page.keyboard.press('Alt+ArrowRight');
		await page.keyboard.press('Alt+Shift+ArrowUp');
		let state = await snapshot(page);
		expectRect(state.objects[0]?.rect, { x: 103, y: 110, width: 401, height: 290 });
		await expect(page.getByTestId('active-size')).toHaveText('401 × 290');
		await expect(page.getByLabel('Width', { exact: true })).toHaveValue('401');
		await page.keyboard.press('Control+Z');
		state = await snapshot(page);
		expectRect(state.objects[0]?.rect, { x: 100, y: 100, width: 400, height: 300 });
		await page.keyboard.press('Control+Shift+Z');
		state = await snapshot(page);
		expectRect(state.objects[0]?.rect, { x: 103, y: 110, width: 401, height: 290 });
	});

	test('adds a box with Enter and leaves arrows to object navigation when nothing is selected', async ({
		page
	}) => {
		const index = gestures.findIndex((vector) => vector.name === 'draw toward the bottom right');
		await ready(page, `/dev/canvas?vector=${index}`);
		const canvas = page.getByRole('application', { name: 'Annotation canvas' });
		await canvas.focus();
		await page.keyboard.press('Enter');
		let state = await snapshot(page);
		expect(state.selected).toBe('new-1');
		expectRect(state.objects[0]?.rect, { x: 600, y: 450, width: 400, height: 300 });
		await expect(page.getByRole('option', { name: /Robot 1/ })).toHaveAttribute(
			'aria-selected',
			'true'
		);
		await page.keyboard.press('Delete');
		state = await snapshot(page);
		expect(state.objects).toEqual([]);
		await page.keyboard.press('Control+Z');
		state = await snapshot(page);
		expect(state.objects).toHaveLength(1);
		expect(state.selected).toBeNull();
		// With nothing selected the canvas leaves arrows to the catalogue's object navigation.
		await page.keyboard.press('ArrowDown');
		state = await snapshot(page);
		expect(state.selected).toBe('new-1');
		expect(state.changes).toBe(3);
	});

	test('types exact geometry into labelled fields', async ({ page }) => {
		const index = gestures.findIndex((vector) => vector.name === 'a move keeps both extents');
		await ready(page, `/dev/canvas?vector=${index}`);
		await expect(page.getByRole('group', { name: 'Position and size of Robot 1' })).toBeVisible();
		const left = page.getByLabel('Left', { exact: true });
		await left.fill('250');
		await left.press('Tab');
		await page.getByLabel('Height', { exact: true }).fill('120');
		await page.getByLabel('Height', { exact: true }).press('Tab');
		const state = await snapshot(page);
		expectRect(state.objects[0]?.rect, { x: 250, y: 100, width: 400, height: 120 });
		// Arrow keys in a field step the field, not the box on the canvas.
		await page.getByLabel('Top', { exact: true }).press('ArrowUp');
		expectRect((await snapshot(page)).objects[0]?.rect, {
			x: 250,
			y: 101,
			width: 400,
			height: 120
		});
	});
});

test.describe('accessible object list', () => {
	test.use({ viewport: { width: 1440, height: 1000 } });

	test('mirrors canvas selection and shows list focus on the image', async ({ page }) => {
		await ready(page, '/dev/canvas?mode=overview');
		const canvas = page.getByRole('application', { name: 'Annotation canvas' });
		await expect(canvas).toHaveAttribute('aria-roledescription', 'annotation canvas');
		const list = page.getByRole('listbox', { name: 'Objects' });
		const options = list.getByRole('option');
		await expect(options).toHaveCount(3);
		await expect(options.nth(0)).toHaveAccessibleName(/Robot 1.*Saved, 212 × 404/);
		await expect(options.nth(1)).toHaveAccessibleName(/Robot 2.*Suggested, not confirmed/);

		// Select on the canvas: the list follows and the description names it.
		const origin = await viewportOrigin(page);
		const transform = await page.evaluate(
			() => (window as unknown as { labelloCanvas: Harness }).labelloCanvas.controller.transform!
		);
		await page.mouse.click(
			origin.x + 576 * transform.scale + transform.offsetX,
			origin.y + 532 * transform.scale + transform.offsetY
		);
		await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');
		await expect(canvas).toHaveAccessibleDescription(
			/Robot 1 selected, 1 of 3, 212 by 404 pixels\./
		);

		// Keyboard through the list: focus draws the dotted ring, Enter selects.
		await options.nth(0).focus();
		await page.keyboard.press('ArrowDown');
		await expect(options.nth(1)).toBeFocused();
		await expect(page.locator('[data-focus-ring="robot-2"]')).toBeVisible();
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Enter');
		await expect(options.nth(2)).toHaveAttribute('aria-selected', 'true');
		expect((await snapshot(page)).selected).toBe('ball-1');
		// Arrows in the list never move a box.
		expect((await snapshot(page)).changes).toBe(0);
		// Space selects in the list and never reaches a decision.
		await page.keyboard.press('ArrowUp');
		await page.keyboard.press('Space');
		expect((await snapshot(page)).selected).toBe('robot-2');
	});

	test('a read-only canvas selects without handles or edits', async ({ page }) => {
		await ready(page, '/dev/canvas?mode=readonly');
		await page.getByRole('listbox', { name: 'Objects' }).getByRole('option').first().click();
		await expect(page.locator('[data-handle]')).toHaveCount(0);
		await expect(
			page.getByRole('application', { name: 'Annotation canvas' })
		).toHaveAccessibleDescription(/View only\./);
		await expect(page.getByLabel('Left', { exact: true })).toBeDisabled();
	});
});

test.describe('navigation and original detail', () => {
	test.use({ viewport: { width: 1288, height: 820 } });

	test('wheel zoom anchors under the pointer, panning and Fit', async ({ page }) => {
		await ready(page, '/dev/canvas?vector=0');
		const origin = await viewportOrigin(page);
		await page.mouse.move(origin.x + 200, origin.y + 150);
		await page.mouse.wheel(0, -200);
		let state = await snapshot(page);
		expect(state.zoom).toBeCloseTo(Math.exp(1), 6);
		// The image point under the pointer stays: (200,150) screen was (400,300) image at scale 0.5.
		expect(200 - 400 * 0.5 * state.zoom).toBeCloseTo(state.offsetX, 6);
		// Ctrl-drag pans; Fit (0) returns to the whole image.
		await page.keyboard.down('Control');
		await page.mouse.down();
		await page.mouse.move(origin.x + 260, origin.y + 190);
		await page.mouse.up();
		await page.keyboard.up('Control');
		const panned = await snapshot(page);
		expect(panned.offsetX).toBeCloseTo(state.offsetX + 60, 6);
		expect(panned.changes).toBe(0);
		await page.getByRole('application', { name: 'Annotation canvas' }).focus();
		await page.keyboard.press('0');
		state = await snapshot(page);
		expect(state).toMatchObject({ zoom: 1, offsetX: 0, offsetY: 0 });
	});

	test('a wheel event without a matching mouse position uses its own anchor', async ({ page }) => {
		await ready(page, '/dev/canvas?vector=0');
		const at = await viewportOrigin(page);
		const view = page.getByTestId('viewport');
		const wheel = { clientX: at.x + 200, clientY: at.y + 150, deltaY: -200 };
		for (const change of ['move', 'leave', 'touch', 'pen']) {
			await page.mouse.move(wheel.clientX + 0.75, wheel.clientY + 0.5);
			if (change === 'move')
				await view.dispatchEvent('wheel', { ...wheel, clientX: at.x + 400, deltaY: 100 });
			else if (change === 'leave') await page.mouse.move(0, 0);
			else
				await view.dispatchEvent('pointerover', {
					pointerType: change,
					clientX: wheel.clientX + 0.5,
					clientY: wheel.clientY + 0.5
				});
			await view.dispatchEvent('wheel', wheel);
			const state = await snapshot(page);
			expect(state.offsetX).toBeCloseTo(200 * (1 - state.zoom), 6);
			expect(state.offsetY).toBeCloseTo(150 * (1 - state.zoom), 6);
			await page.keyboard.press('0');
		}
	});

	test('pan mode drags the view instead of drawing, and Escape leaves it', async ({ page }) => {
		await ready(page, '/dev/canvas?vector=0');
		const canvas = page.getByRole('application', { name: 'Annotation canvas' });
		await canvas.focus();
		await page.keyboard.press('+');
		await page.keyboard.press('p');
		await expect(canvas).toHaveAttribute('data-pan-mode', 'true');
		const origin = await viewportOrigin(page);
		const before = await snapshot(page);
		await page.mouse.move(origin.x + 300, origin.y + 300);
		await page.mouse.down();
		await page.mouse.move(origin.x + 340, origin.y + 320);
		await page.mouse.up();
		const after = await snapshot(page);
		expect(after.offsetX).toBeCloseTo(before.offsetX + 40, 6);
		expect(after.changes).toBe(0);
		await page.keyboard.press('Escape');
		await expect(canvas).toHaveAttribute('data-pan-mode', 'false');
	});

	test('original detail swaps the pixels and keeps zoom, pan and geometry', async ({ page }) => {
		await ready(page, '/dev/canvas?vector=7');
		const canvas = page.getByRole('application', { name: 'Annotation canvas' });
		await canvas.focus();
		await page.getByRole('button', { name: 'Zoom in' }).click();
		await page.getByRole('button', { name: 'Zoom in' }).click();
		await canvas.focus();
		const outline = page.locator('[data-object-id="a"] [data-mark="outline"]').first();
		const before = await snapshot(page);
		const drawnBefore = await outline.boundingBox();
		expect(before.quality).toBe('preview');
		await expect(page.getByTestId('detail-status')).toHaveText('Data Saver preview');
		await page.keyboard.press('l');
		await expect(page.locator('[data-testid="viewport"] img')).toHaveAttribute(
			'data-quality',
			'original'
		);
		await expect(page.getByTestId('detail-status')).toHaveText('Showing original pixels');
		const after = await snapshot(page);
		expect(after).toMatchObject({
			zoom: before.zoom,
			offsetX: before.offsetX,
			offsetY: before.offsetY
		});
		expect(after.objects).toEqual(before.objects);
		expect(await outline.boundingBox()).toEqual(drawnBefore);
		const sizes = await page
			.locator('[data-testid="viewport"] img')
			.evaluate((image: HTMLImageElement) => ({
				natural: image.naturalWidth,
				css: image.style.width
			}));
		expect(sizes).toEqual({ natural: 1600, css: '1600px' });
		expect(
			await page.evaluate(
				() => (window as unknown as { labelloCanvas: Harness }).labelloCanvas.source.liveUrls
			)
		).toBe(1);
	});

	test('a cancelled pointer abandons the gesture without an edit', async ({ page }) => {
		await ready(page, '/dev/canvas?vector=0');
		const origin = await viewportOrigin(page);
		await page.mouse.move(origin.x + 100, origin.y + 100);
		await page.mouse.down();
		await page.mouse.move(origin.x + 300, origin.y + 250);
		await expect(page.locator('[data-draft="true"]')).toBeVisible();
		await page
			.getByTestId('viewport')
			.evaluate((element) =>
				element.dispatchEvent(
					new PointerEvent('pointercancel', { pointerId: 1, pointerType: 'mouse', bubbles: true })
				)
			);
		await expect(page.locator('[data-draft="true"]')).toHaveCount(0);
		await page.mouse.up();
		expect((await snapshot(page)).changes).toBe(0);
	});

	// Every navigation request supersedes a drag, including one that clamping
	// turns into a no-op at the fitted, minimum zoom (CNV-18).
	for (const [name, zoomFirst, interrupt] of [
		['Fit after zooming in', true, (page: Page) => page.keyboard.press('0')],
		['wheel zoom-in', true, (page: Page) => page.mouse.wheel(0, -200)],
		['Fit at the initial zoom', false, (page: Page) => page.keyboard.press('0')],
		['zoom out at minimum zoom', false, (page: Page) => page.keyboard.press('-')],
		['wheel zoom-out at minimum zoom', false, (page: Page) => page.mouse.wheel(0, 200)]
	] as const)
		test(`${name} during a drag discards the unfinished box`, async ({ page }) => {
			await ready(page, '/dev/canvas?vector=0');
			await page.getByRole('application', { name: 'Annotation canvas' }).focus();
			if (zoomFirst) await page.keyboard.press('+');
			const before = await snapshot(page);
			const origin = await viewportOrigin(page);
			const draft = page.locator('[data-draft="true"]');
			await page.mouse.move(origin.x + 100, origin.y + 100);
			await page.mouse.down();
			await page.mouse.move(origin.x + 300, origin.y + 250);
			await expect(draft).toBeVisible();
			await interrupt(page);
			await expect(draft).toHaveCount(0);
			await page.mouse.move(origin.x + 320, origin.y + 260);
			await expect(draft).toHaveCount(0);
			await page.mouse.up();
			const after = await snapshot(page);
			expect(after.changes).toBe(0);
			// The no-op requests leave the fitted view exactly as it was.
			if (!zoomFirst)
				expect([after.zoom, after.offsetX, after.offsetY]).toEqual([
					before.zoom,
					before.offsetX,
					before.offsetY
				]);
		});

	test('switching to read-only discards a drag', async ({ page }) => {
		await ready(page, '/dev/canvas?vector=0');
		const origin = await viewportOrigin(page);
		const draft = page.locator('[data-draft="true"]');
		await page.mouse.move(origin.x + 300, origin.y + 300);
		await page.mouse.down();
		await page.mouse.move(origin.x + 450, origin.y + 400);
		await expect(draft).toBeVisible();
		await setReadOnly(page, true);
		await expect(draft).toHaveCount(0);
		await page.mouse.move(origin.x + 460, origin.y + 410);
		await page.mouse.up();
		expect((await snapshot(page)).changes).toBe(0);
	});

	test('undo and redo cannot change a read-only draft', async ({ page }) => {
		await ready(page, '/dev/canvas?vector=0');
		const origin = await viewportOrigin(page);
		await page.mouse.move(origin.x + 100, origin.y + 100);
		await page.mouse.down();
		await page.mouse.move(origin.x + 200, origin.y + 180);
		await page.mouse.up();
		const drawn = await snapshot(page);
		expect(drawn.changes).toBe(1);

		await setReadOnly(page, true);
		await page.getByRole('application', { name: 'Annotation canvas' }).focus();
		await page.keyboard.press('ControlOrMeta+z');
		const results = await page.evaluate(() => {
			const { editor } = (
				window as unknown as { labelloCanvas: { editor: { undo(): boolean; redo(): boolean } } }
			).labelloCanvas;
			return [editor.undo(), editor.redo()];
		});
		expect(results).toEqual([false, false]);
		const after = await snapshot(page);
		expect(after.changes).toBe(1);
		expect(after.objects).toEqual(drawn.objects);
	});
});

test.describe('pen and touch', () => {
	test.use({ viewport: { width: 1288, height: 820 }, hasTouch: true });

	test('a hovering pen stops a finger from drawing', async ({ page }) => {
		await ready(page, '/dev/canvas?vector=0');
		const origin = await viewportOrigin(page);
		const cdp = await page.context().newCDPSession(page);
		await cdp.send('Input.dispatchMouseEvent', {
			type: 'mouseMoved',
			x: origin.x + 500,
			y: origin.y + 300,
			button: 'none',
			buttons: 0,
			pointerType: 'pen'
		});
		const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: [number, number][]) =>
			cdp.send('Input.dispatchTouchEvent', {
				type,
				touchPoints: points.map(([x, y], id) => ({ x: origin.x + x, y: origin.y + y, id }))
			});
		await touch('touchStart', [[100, 100]]);
		await touch('touchMove', [[150, 140]]);
		await touch('touchMove', [[200, 180]]);
		await touch('touchEnd', []);
		expect((await snapshot(page)).changes).toBe(0);
	});

	test('a held pen keeps drawing while two fingers zoom, and fingers never draw after a pen', async ({
		page
	}) => {
		await ready(page, '/dev/canvas?vector=0');
		const origin = await viewportOrigin(page);
		const cdp = await page.context().newCDPSession(page);
		const pen = (
			type: 'mousePressed' | 'mouseMoved' | 'mouseReleased',
			x: number,
			y: number,
			buttons = 1
		) =>
			cdp.send('Input.dispatchMouseEvent', {
				type,
				x: origin.x + x,
				y: origin.y + y,
				button: 'left',
				buttons,
				clickCount: 1,
				pointerType: 'pen'
			});
		await pen('mousePressed', 100, 100);
		await pen('mouseMoved', 200, 180);
		const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: [number, number][]) =>
			cdp.send('Input.dispatchTouchEvent', {
				type,
				touchPoints: points.map(([x, y], id) => ({ x: origin.x + x, y: origin.y + y, id }))
			});
		await touch('touchStart', [
			[500, 300],
			[600, 300]
		]);
		await touch('touchMove', [
			[480, 300],
			[620, 300]
		]);
		await touch('touchEnd', []);
		const zoomed = await snapshot(page);
		expect(zoomed.zoom).toBeGreaterThan(1.3);
		await pen('mouseMoved', 210, 190);
		await pen('mouseReleased', 210, 190, 0);
		const state = await snapshot(page);
		expect(state.changes).toBe(1);
		expect(state.selected).toBe('new-1');

		// After a pen, a single finger on the image neither draws nor selects.
		await touch('touchStart', [[300, 400]]);
		await touch('touchMove', [[360, 460]]);
		await touch('touchEnd', []);
		expect((await snapshot(page)).changes).toBe(1);
	});
});

// The viewport matrix of docs/ui-design-guidelines.md (Verification). 200%
// browser zoom on 1288 × 820 lays out like 644 × 410 CSS pixels at DPR 2.
const matrix = [
	{ name: '1440x1000 DPR 1', width: 1440, height: 1000, deviceScaleFactor: 1 },
	{ name: '1288x820 DPR 2', width: 1288, height: 820, deviceScaleFactor: 2 },
	{ name: '600x800 DPR 1', width: 600, height: 800, deviceScaleFactor: 1 },
	{ name: '390x844 DPR 3', width: 390, height: 844, deviceScaleFactor: 3 },
	{ name: '200% zoom', width: 644, height: 410, deviceScaleFactor: 2 },
	{ name: '320x568 DPR 2', width: 320, height: 568, deviceScaleFactor: 2 },
	{ name: '320x320 DPR 2', width: 320, height: 320, deviceScaleFactor: 2 }
] as const;

for (const size of matrix) {
	test.describe(`canvas at ${size.name}`, () => {
		test.use({
			viewport: { width: size.width, height: size.height },
			deviceScaleFactor: size.deviceScaleFactor
		});

		test('fits the image, draws in original pixels and keeps the page from scrolling sideways', async ({
			page
		}) => {
			await ready(page, '/dev/canvas?scene=empty&mode=overview');
			const overflow = await page.evaluate(
				() => document.documentElement.scrollWidth - document.documentElement.clientWidth
			);
			expect(overflow).toBeLessThanOrEqual(0);
			await expect(page.getByRole('button', { name: 'Fit' })).toBeVisible();
			await expect(page.getByRole('button', { name: 'Load original detail' })).toBeVisible();
			const surface = (await page.getByTestId('viewport').boundingBox())!;
			expect(surface.width).toBeGreaterThan(100);
			expect(surface.height).toBeGreaterThan(80);
			const transform = await page.evaluate(
				() => (window as unknown as { labelloCanvas: Harness }).labelloCanvas.controller.transform!
			);
			// The image fits: one side touches the frame, the other is centred.
			const width = 1600 * transform.scale;
			const height = 1200 * transform.scale;
			expect(
				Math.min(Math.abs(width - surface.width), Math.abs(height - surface.height))
			).toBeLessThan(0.01);
			// Draw from 30% to 60% of the frame on screen; the box lands where the transform says.
			const from = { x: surface.width * 0.3, y: surface.height * 0.3 };
			const to = { x: surface.width * 0.6, y: surface.height * 0.6 };
			await page.mouse.move(surface.x + from.x, surface.y + from.y);
			await page.mouse.down();
			await page.mouse.move(surface.x + to.x, surface.y + to.y, { steps: 4 });
			await page.mouse.up();
			const state = await snapshot(page);
			const clampX = (x: number) =>
				Math.min(1600, Math.max(0, (x - transform.offsetX) / transform.scale));
			const clampY = (y: number) =>
				Math.min(1200, Math.max(0, (y - transform.offsetY) / transform.scale));
			expectRect(
				state.objects[0]?.rect,
				{
					x: clampX(from.x),
					y: clampY(from.y),
					width: clampX(to.x) - clampX(from.x),
					height: clampY(to.y) - clampY(from.y)
				},
				1e-3
			);
			await expect(page.getByTestId('active-tag')).toBeVisible();
		});
	});
}

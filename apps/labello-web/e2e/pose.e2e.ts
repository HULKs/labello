import { expect, test, type CDPSession, type Page } from '@playwright/test';
import poseJson from '../src/lib/canvas/golden/pose-geometry.json' with { type: 'json' };

// The pose tool and the review comparison in a real browser: golden slot
// entry in any order with mouse, pen, touch and keyboard, all four states,
// nearest-hit priority, pinned-template rendering and the comparison toggle.

type WireSlot = { state: string; x?: number; y?: number };
interface Sequence {
	name: string;
	steps: (
		| { select: number }
		| { place: { x: number; y: number } }
		| { absent: true }
		| { occlude: true }
		| { clear: true }
	)[];
	expect: { slots: WireSlot[] | null; active: number | null };
}
const sequences = poseJson.sequences as unknown as Sequence[];

interface Harness {
	editor: {
		selectedId?: string;
		activeSlot?: number;
		draft: {
			objects: { id: string; slots: { state: string; point?: { x: number; y: number } }[] }[];
		};
	};
	controller: { frame?: unknown; view: { zoom: number } };
	source: { phase: string };
	wire(): { id: string; geometry: { slots: WireSlot[] } | undefined }[];
}

async function ready(page: Page, url: string) {
	await page.goto(url);
	await page.waitForFunction(() => {
		const hooks = (window as unknown as { labelloPose?: Harness }).labelloPose;
		return hooks?.source.phase === 'ready' && !!hooks.controller.frame;
	});
	await expect(page.locator('[data-testid="viewport"] img')).toBeVisible();
}

function state(page: Page) {
	return page.evaluate(() => {
		const hooks = (window as unknown as { labelloPose: Harness }).labelloPose;
		return {
			wire: hooks.wire(),
			selected: hooks.editor.selectedId ?? null,
			active: hooks.editor.activeSlot ?? null
		};
	});
}

async function origin(page: Page) {
	const box = await page.getByTestId('viewport').boundingBox();
	return { x: box!.x, y: box!.y };
}

type Input = 'mouse' | 'pen' | 'touch';

async function press(page: Page, cdp: CDPSession, input: Input, x: number, y: number) {
	const at = await origin(page);
	const px = at.x + x;
	const py = at.y + y;
	if (input === 'mouse') {
		await page.mouse.move(px, py);
		await page.mouse.down();
		await page.mouse.up();
	} else if (input === 'pen') {
		for (const [type, buttons] of [
			['mousePressed', 1],
			['mouseReleased', 0]
		] as const)
			await cdp.send('Input.dispatchMouseEvent', {
				type,
				x: px,
				y: py,
				button: 'left',
				buttons,
				clickCount: 1,
				pointerType: 'pen'
			});
	} else {
		await cdp.send('Input.dispatchTouchEvent', {
			type: 'touchStart',
			touchPoints: [{ x: px, y: py, id: 0 }]
		});
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
	}
}

function row(page: Page, index: number) {
	return page.getByTestId('point-list').locator(`li[data-slot-index="${index}"] > button`);
}

async function replay(page: Page, cdp: CDPSession, input: Input, sequence: Sequence) {
	for (const step of sequence.steps) {
		if ('select' in step) await row(page, step.select).click();
		else if ('absent' in step) await page.keyboard.press('n');
		else if ('occlude' in step) await page.keyboard.press('h');
		else if ('clear' in step) await page.getByRole('button', { name: 'Clear answer' }).click();
		// Golden points are original pixels; the 800 × 600 viewport shows them at half size.
		else await press(page, cdp, input, step.place.x / 2, step.place.y / 2);
	}
}

function expectSlots(actual: WireSlot[] | undefined, expected: WireSlot[]) {
	expect(actual?.map((slot) => slot.state)).toEqual(expected.map((slot) => slot.state));
	expected.forEach((slot, index) => {
		if (slot.x === undefined) return;
		expect(actual![index]!.x!).toBeCloseTo(slot.x, 3);
		expect(actual![index]!.y!).toBeCloseTo(slot.y!, 3);
	});
}

for (const input of ['mouse', 'pen', 'touch'] as const) {
	test.describe(`slot entry by ${input}`, () => {
		test.use({ viewport: { width: 1280, height: 820 }, hasTouch: input === 'touch' });
		for (const sequence of sequences) {
			test(sequence.name, async ({ page }) => {
				await ready(page, '/dev/pose?scene=empty&size=800x600');
				const cdp = await page.context().newCDPSession(page);
				await replay(page, cdp, input, sequence);
				const result = await state(page);
				if (sequence.expect.slots === null) expect(result.wire).toHaveLength(0);
				else expectSlots(result.wire[0]?.geometry?.slots, sequence.expect.slots);
				expect(result.active).toBe(sequence.expect.active);
			});
		}
	});
}

interface Saved {
	annotations: {
		annotationId: string;
		classId: string;
		version: number;
		geometry: { kind: 'pose'; templateRevision: string; slots: WireSlot[] };
	}[];
	changes:
		| {
				ok: true;
				changes: {
					kind: string;
					annotationId: string;
					expectedVersion?: number;
					geometry?: { slots: WireSlot[] };
				}[];
		  }
		| { ok: false; invalid: string };
}

/** Saves through the harness's production wire codec, as the draft owner would. */
function save(page: Page): Promise<Saved> {
	return page.evaluate(() =>
		(window as unknown as { labelloPose: { save(): Saved } }).labelloPose.save()
	);
}

async function placeAt(page: Page, x: number, y: number) {
	const at = await origin(page);
	await page.mouse.move(at.x + x, at.y + y);
	await page.mouse.down();
	await page.mouse.up();
}

const states = (slots: WireSlot[] | undefined) => slots?.map((slot) => slot.state);

// D09: a deliberate Not present must stay distinct from unanswered across a
// save, a reopen of that saved draft and a further skip. Real input creates
// every absence; the harness serializes with the production codec and the
// reopened page decodes it as a claim's projection is decoded.
test.describe('Not present survives save, reopen, skip and save (D09)', () => {
	test.use({ viewport: { width: 1280, height: 820 } });

	const cases = [
		{
			where: 'first slot',
			create: async (page: Page) => {
				// Not present on the optional first point of an empty pose, then the neck.
				await page.getByRole('combobox').selectOption('absent');
				await placeAt(page, 300, 300);
			},
			saved: ['absent', 'positioned', 'unanswered', 'unanswered'],
			resaved: ['absent', 'positioned', 'absent', 'unanswered']
		},
		{
			where: 'last slot',
			create: async (page: Page) => {
				await placeAt(page, 300, 300);
				await placeAt(page, 300, 400);
				// Choose the right hand by name and press N on the canvas.
				await row(page, 3).click();
				await page.getByTestId('viewport').focus();
				await page.keyboard.press('n');
			},
			saved: ['positioned', 'positioned', 'unanswered', 'absent'],
			resaved: ['positioned', 'positioned', 'absent', 'absent']
		}
	];

	for (const { where, create, saved, resaved } of cases)
		test(`an absence in the ${where}`, async ({ page }) => {
			await ready(page, '/dev/pose?scene=empty&size=800x600');
			await create(page);
			const first = await save(page);
			expect(first.annotations).toHaveLength(1);
			expect(states(first.annotations[0]!.geometry.slots)).toEqual(saved);

			// Reopen: a fresh page restored from the serialized draft.
			const restore = encodeURIComponent(JSON.stringify(first.annotations));
			await ready(page, `/dev/pose?scene=empty&size=800x600&restore=${restore}`);
			expect(states((await state(page)).wire[0]?.geometry?.slots)).toEqual(saved);
			await page
				.getByTestId('pose-list')
				.getByRole('option', { name: /Robot 1/ })
				.click();
			// The restored cursor passes over the absence to the first open point.
			const points = page.getByTestId('point-list');
			await expect(points.locator('li[aria-current="true"]')).toHaveAttribute(
				'data-slot-index',
				'2'
			);
			const words: Record<string, string> = {
				positioned: 'Visible',
				absent: 'Not present',
				unanswered: 'Unanswered'
			};
			await expect(points.locator('li[data-slot-index]')).toHaveText(
				saved.map((slot, index) => new RegExp(index === 2 ? 'Placing next' : `${words[slot]}\\s*$`))
			);

			// Skip the open left hand from the canvas, then save again.
			await page.getByTestId('viewport').focus();
			await page.keyboard.press('n');
			const second = await save(page);
			expect(states(second.annotations[0]!.geometry.slots)).toEqual(resaved);
			expect(second.changes).toMatchObject({
				ok: true,
				changes: [
					{ kind: 'edit', annotationId: first.annotations[0]!.annotationId, expectedVersion: 1 }
				]
			});
			const change = second.changes.ok ? second.changes.changes[0] : undefined;
			expect(states(change?.geometry?.slots)).toEqual(resaved);
		});
});

test.describe('pose tool', () => {
	test.use({ viewport: { width: 1280, height: 820 } });

	test('enters every slot from the keyboard alone', async ({ page }) => {
		await ready(page, '/dev/pose?scene=empty&size=800x600');
		const canvas = page.getByTestId('viewport');
		await canvas.focus();
		await expect(canvas).toHaveAccessibleDescription(/Answer any point to start a new pose\./);
		// Nose is optional: Not present first (D10), then the neck in the middle of the view.
		await page.keyboard.press('n');
		await page.keyboard.press('Enter');
		await page.keyboard.press(',');
		await page.keyboard.press('ArrowRight');
		await page.keyboard.press('Shift+ArrowDown');
		// Choose the right hand by name with period, then mark it occluded and place it.
		await page.keyboard.press('.');
		await page.keyboard.press('.');
		await page.keyboard.press('h');
		await page.keyboard.press('Enter');
		await expect(canvas).toHaveAccessibleDescription(/Left hand is next\./);
		// The left hand through the point list and its answers, by keyboard.
		await row(page, 2).focus();
		await page.keyboard.press('Enter');
		await page.keyboard.press('Tab');
		await expect(page.getByRole('combobox', { name: 'Left hand answer' })).toBeFocused();
		await page.keyboard.press('ArrowDown');
		await expect(row(page, 2)).toBeFocused();
		const result = await state(page);
		expectSlots(result.wire[0]?.geometry?.slots, [
			{ state: 'absent' },
			{ state: 'positioned', x: 801 / 1600, y: 610 / 1200 },
			{ state: 'positioned', x: 0.5, y: 0.5 },
			{ state: 'occluded', x: 0.5, y: 0.5 }
		]);
		await expect(canvas).toHaveAccessibleDescription(/4 of 4 points answered\./);
		// Grouped undo: the arrow nudges undo in one step.
		await canvas.focus();
		await page.keyboard.press('Control+z');
		await page.keyboard.press('Control+z');
		await page.keyboard.press('Control+z');
		expectSlots((await state(page)).wire[0]?.geometry?.slots, [
			{ state: 'absent' },
			{ state: 'positioned', x: 0.5, y: 0.5 },
			{ state: 'unanswered' },
			{ state: 'unanswered' }
		]);
	});

	for (const via of ['point list', 'N shortcut'] as const)
		test(`marks an optional first point Not present on an empty pose by ${via} (D10)`, async ({
			page
		}) => {
			await ready(page, '/dev/pose?scene=empty&size=800x600');
			if (via === 'point list') await page.getByRole('combobox').selectOption('absent');
			else {
				await page.getByTestId('viewport').focus();
				await page.keyboard.press('n');
			}
			const result = await state(page);
			expectSlots(result.wire[0]?.geometry?.slots, [
				{ state: 'absent' },
				{ state: 'unanswered' },
				{ state: 'unanswered' },
				{ state: 'unanswered' }
			]);
			expect(result.active).toBe(1);
			await expect(
				page.getByTestId('point-list').locator('li[aria-current="true"]')
			).toHaveAttribute('data-slot-index', '1');
		});

	test('Visible from the point list stays Visible with Occluded armed', async ({ page }) => {
		await ready(page, '/dev/pose?scene=empty&size=800x600');
		await page.getByTestId('viewport').focus();
		await page.keyboard.press('h');
		await expect(page.getByTestId('point-tag')).toContainText('occluded');
		await page.getByRole('combobox').selectOption('positioned');
		const slots = (await state(page)).wire[0]?.geometry?.slots;
		expect(slots?.[0]?.state).toBe('positioned');
	});

	test('wheel zoom during a keypoint drag discards the preview and leaves the pose unchanged', async ({
		page
	}) => {
		await ready(page, '/dev/pose?scene=golden&size=800x600');
		const before = (await state(page)).wire;
		const at = await origin(page);
		await page.mouse.move(at.x + 200, at.y + 200);
		await page.mouse.down();
		await page.mouse.move(at.x + 240, at.y + 220);
		const point = page.locator('[data-active-point="0"] [data-mark="point"]');
		await expect(point).toHaveAttribute('cx', '240');
		await page.mouse.wheel(0, -200);
		await expect(page.getByTestId('viewport')).not.toHaveAttribute('data-zoom', '1');
		await page.mouse.up();
		expect((await state(page)).wire).toEqual(before);
		const image = (await page.getByTestId('viewport').locator('img').boundingBox())!;
		const mark = (await point.boundingBox())!;
		expect(mark.x + mark.width / 2).toBeCloseTo(image.x + image.width / 4, 1);
		expect(mark.y + mark.height / 2).toBeCloseTo(image.y + image.height / 3, 1);
	});

	test('the nearest keypoint wins where marks overlap', async ({ page }) => {
		await ready(page, '/dev/pose?scene=golden&size=800x600');
		// a's nose is at 200,200 and b's at 210,200 on screen; 207 is nearer to b.
		await page.mouse.move((await origin(page)).x + 207, (await origin(page)).y + 200);
		await page.mouse.down();
		await page.mouse.up();
		expect(await state(page)).toMatchObject({ selected: 'b', active: 0 });
		// Dragging moves only the nearest point.
		const at = await origin(page);
		await page.mouse.move(at.x + 207, at.y + 200);
		await page.mouse.down();
		await page.mouse.move(at.x + 240, at.y + 220, { steps: 4 });
		await page.mouse.up();
		const poses = (await state(page)).wire;
		expect(poses.find((pose) => pose.id === 'a')?.geometry?.slots[0]).toMatchObject({ x: 0.25 });
		const nose = poses.find((pose) => pose.id === 'b')?.geometry?.slots[0];
		expect(nose?.x).toBeCloseTo(486 / 1600, 3);
		expect(nose?.y).toBeCloseTo(440 / 1200, 3);
		// Just left of the midpoint, a's nose is nearer: it wins over the selected pose.
		await page.mouse.move(at.x + 203, at.y + 200);
		await page.mouse.down();
		await page.mouse.up();
		expect(await state(page)).toMatchObject({ selected: 'a', active: 0 });
	});

	test('poses render with the template revision they pinned', async ({ page }) => {
		await ready(page, '/dev/pose?scene=pinned&size=800x600');
		const old = page.locator('[data-testid="pose-overlay"] [data-pose-id="old"]');
		await expect(old.locator('[data-mark="edge"]')).toHaveCount(2);
		await expect(old.locator('[data-state="occluded"]')).toHaveCount(1);
		const current = page.locator('[data-testid="pose-overlay"] [data-pose-id="new"]');
		// The absent right hand takes its bone with it.
		await expect(current.locator('[data-mark="edge"]')).toHaveCount(2);
		await page
			.getByTestId('pose-list')
			.getByRole('option', { name: /Robot 1/ })
			.click();
		await expect(page.getByTestId('point-list').locator('li[data-slot-index]')).toHaveCount(3);
		await expect(page.getByTestId('point-list')).toContainText('Tail');
		await expect(page.getByTestId('pose-link')).toHaveText('Imported from COCO keypoints import');
	});

	test('exposes the canvas, the pose list and the point list to assistive technology', async ({
		page
	}) => {
		await ready(page, '/dev/pose?scene=golden&size=800x600');
		await page
			.getByTestId('pose-list')
			.getByRole('option', { name: /Robot 2/ })
			.click();
		await expect(
			page.getByRole('application', { name: 'Annotation canvas' })
		).toHaveAccessibleDescription(
			/Robot 2 selected, 2 of 2\. 3 of 4 points answered\. 1 point visible, Neck occluded, Left hand not present, Right hand unanswered\. Right hand is next\./
		);
		await expect(page.getByRole('meter', { name: '3 of 4 points answered' })).toBeVisible();
		await expect(page.getByRole('button', { name: /Right hand/ })).toHaveAttribute(
			'aria-expanded',
			'true'
		);
		await expect(page.getByRole('combobox', { name: 'Right hand answer' })).toBeVisible();
	});
});

test.describe('review comparison', () => {
	test.use({ viewport: { width: 1280, height: 820 } });

	async function open(page: Page) {
		await page.goto('/dev/compare?size=800x600');
		await page.waitForFunction(() => {
			const hooks = (window as unknown as { labelloCompare?: { source: { phase: string } } })
				.labelloCompare;
			return hooks?.source.phase === 'ready';
		});
	}

	test('toggles original, proposed and overlay by pointer and keyboard', async ({ page }) => {
		await open(page);
		const overlay = page.getByTestId('comparison-overlay');
		const canvas = page.getByRole('application', { name: 'Review comparison' });
		await expect(overlay).toHaveAttribute('data-mode', 'overlay');
		await expect(overlay.locator('[data-ghost="true"]')).toHaveCount(3);
		await expect(canvas).toHaveAccessibleDescription(
			/^Showing proposed geometry, with the original dotted behind changed objects\. 4 changes: Edited Robot 1, height from 372 to 404 pixels; Added Robot 4/
		);
		await page.getByRole('radio', { name: 'Original' }).click();
		await expect(overlay).toHaveAttribute('data-mode', 'original');
		await expect(overlay.locator('[data-compare-id="r2"]')).toHaveCount(0);
		await expect(overlay.locator('[data-compare-id="r3"]')).toHaveCount(1);
		// Arrow keys move through the segments; O returns to the view before Original.
		await page.keyboard.press('ArrowRight');
		await expect(overlay).toHaveAttribute('data-mode', 'overlay');
		await page.keyboard.press('ArrowLeft');
		await page.keyboard.press('ArrowLeft');
		await expect(overlay).toHaveAttribute('data-mode', 'proposed');
		await expect(overlay.locator('[data-layer="original"]')).toHaveCount(0);
		await canvas.focus();
		await page.keyboard.press('o');
		await expect(overlay).toHaveAttribute('data-mode', 'original');
		await expect(canvas).toHaveAccessibleDescription(/^Showing the submission before correction\./);
		await page.keyboard.press('o');
		await expect(overlay).toHaveAttribute('data-mode', 'proposed');
	});

	test('the change list describes each change and shows its object', async ({ page }) => {
		await open(page);
		const list = page.getByTestId('change-list');
		await expect(list.locator('li')).toHaveCount(4);
		await expect(list).toContainText(
			'Nose moved 24 px, Neck Visible → Occluded, Left hand Unanswered → Not present'
		);
		const zoom = () =>
			page.evaluate(
				() =>
					(window as unknown as { labelloCompare: { controller: { view: { zoom: number } } } })
						.labelloCompare.controller.view.zoom
			);
		expect(await zoom()).toBe(1);
		await list.getByRole('button', { name: 'Show Robot 4' }).click();
		expect(await zoom()).toBeGreaterThan(1);
	});
});

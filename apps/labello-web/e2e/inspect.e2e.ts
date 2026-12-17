import { expect, test, type Page } from '@playwright/test';
import type { InspectionPage } from '../src/lib/api/contract';
import { contentOverflow, viewports } from './viewports.js';

const results = (page: Page) => page.getByTestId('inspect-results');
const detail = (page: Page) => page.getByTestId('inspect-detail');
const count = (page: Page) => page.getByTestId('inspect-count');

async function openGrid(page: Page, route: string) {
	await page.goto(route);
	// A cold Vite shard can still be loading the route when navigation finishes.
	// Start the normal count and interaction deadlines once the filter bar mounts.
	await expect(page.getByTestId('inspect-filters')).toBeVisible({ timeout: 15_000 });
}

async function seedTimeline(page: Page, variant: 'narrow' | 'edge' | 'short') {
	await page.addInitScript((fixture) => {
		const send = window.fetch.bind(window);
		window.fetch = async (input, init) => {
			const response = await send(input, init);
			if (
				!(input instanceof Request) ||
				!new URL(input.url).pathname.endsWith('/robots/inspect') ||
				!response.ok
			)
				return response;
			const data = (await response.json()) as InspectionPage;
			if (fixture === 'short') {
				return Response.json({
					...data,
					items: data.items.slice(0, 12),
					total: '12',
					nextCursor: null,
					navigator: null
				});
			}
			// Geometry arrives on the navigator. The separate preview read
			// carries marks, and a resync probe carries neither.
			if (fixture === 'narrow' && data.navigator)
				data.navigator.aspectRatios = data.items.map((_, i) => (i === 1 ? 0.05 : 1.5));
			if (new URL(input.url).searchParams.get('previews') !== 'true') return Response.json(data);
			if (fixture === 'narrow') {
				const preview = data.items[1]!.preview!;
				preview.marks.push({ kind: 'box', classId: 'ball', bounds: [0.6, 0.2, 0.3, 0.4] });
				preview.count++;
			} else {
				data.items[2]!.preview = {
					count: 3,
					marks: [
						{ kind: 'box', classId: 'robot', bounds: [0.03, 0.03, 0.94, 0.94] },
						{ kind: 'box', classId: 'ball', bounds: [0, 0.25, 1, 0.5] },
						{ kind: 'pose', classId: 'ball', points: [[0.5, 0.02, true]], edges: [] }
					]
				};
			}
			return Response.json(data);
		};
	}, variant);
}

test.describe('inspect', () => {
	test.use({ viewport: { width: 1440, height: 1000 } });

	test('rechecks the current grid generation on stream resync', async ({ page }) => {
		await openGrid(page, '/datasets/robots/inspect?scenario=dataAdmin');
		await expect(count(page)).toHaveText('96 images');
		await expect(page.getByRole('button', { name: 'Connection: Connected' })).toBeVisible();
		const check = page.waitForRequest(
			(request) => {
				const url = new URL(request.url());
				return (
					url.pathname.endsWith('/robots/inspect') &&
					url.searchParams.has('seek') &&
					url.searchParams.get('limit') === '1'
				);
			},
			{ timeout: 5000 }
		);
		await page.evaluate(() => window.labelloScenario!.resync());
		await check;
		await expect(count(page)).toHaveText('96 images');
	});

	test('opens an image from the grid, steps with J and K, and closes back to its tile', async ({
		page
	}) => {
		await openGrid(page, '/datasets/robots/inspect?scenario=dataAdmin');
		await expect(count(page)).toHaveText('96 images');
		await results(page).getByRole('link', { name: 'frame_0003.png' }).click();
		await expect(page).toHaveURL(/image=img-0003/);
		const heading = detail(page).getByRole('heading', { name: 'frame_0003.png' });
		await expect(heading).toBeFocused();
		const inspector = detail(page).getByRole('complementary', { name: 'Inspector' });
		await expect(inspector).toHaveCount(0);
		const zoom = detail(page).getByRole('button', { name: 'Zoom in' });
		const before = await zoom.boundingBox();
		await detail(page).getByRole('button', { name: 'Show inspector' }).press('Enter');
		await expect(inspector).toBeVisible();
		expect(await zoom.boundingBox()).toEqual(before);
		await expect(inspector.getByRole('checkbox', { name: /Ball/ })).toHaveCount(0);
		const overlays = inspector.getByRole('tab', { name: 'Overlays' });
		await expect(overlays).toHaveAttribute('aria-selected', 'true');
		await overlays.press('End');
		await expect(inspector.getByRole('tab', { name: 'Image details' })).toBeFocused();
		await expect(detail(page).getByRole('heading', { name: 'Workflow status' })).toBeVisible();
		await expect(
			detail(page)
				.getByRole('region', { name: 'Workflow status' })
				.getByText('Robot pose', { exact: true })
		).toBeVisible();
		await detail(page).getByRole('tab', { name: 'History' }).click();
		await expect(
			detail(page).getByRole('list', { name: 'History' }).getByRole('listitem').first()
		).toBeVisible();

		await page.keyboard.press('j');
		await expect(detail(page).getByRole('heading', { name: 'frame_0004.png' })).toBeVisible();
		await expect(inspector.getByRole('tab', { name: 'History' })).toHaveAttribute(
			'aria-selected',
			'true'
		);
		await detail(page).getByRole('button', { name: 'Hide inspector' }).click();
		await expect(inspector).toHaveCount(0);
		await page.keyboard.press('k');
		await page.keyboard.press('k');
		await expect(detail(page).getByRole('heading', { name: 'frame_0002.png' })).toBeVisible();

		await detail(page).getByRole('button', { name: 'Close image' }).click();
		await expect(detail(page)).toHaveCount(0);
		await expect(results(page).getByRole('link', { name: 'frame_0002.png' })).toBeFocused();
	});

	test('anchors the clicked tile across split and resize, then allows independent scrolling', async ({
		page
	}) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin');
		const tile = results(page).getByRole('link', { name: 'frame_0018.png' });
		await expect(tile).toBeInViewport({ ratio: 1 });
		const center = () =>
			tile.evaluate((node) => {
				const box = node.getBoundingClientRect();
				return box.top + box.height / 2;
			});
		const y = await center();
		await tile.click();
		const viewer = detail(page);
		const overlay = viewer.getByRole('group', { name: 'Committed annotations' });
		await expect(overlay).toBeVisible();
		await expect.poll(async () => Math.abs((await center()) - y)).toBeLessThan(1);
		const handle = page.getByRole('separator', { name: 'Image list width' });
		await handle.press('Shift+ArrowRight');
		await expect(handle).toHaveAttribute('aria-valuenow', '410');
		await expect.poll(async () => Math.abs((await center()) - y)).toBeLessThan(1);
		const slider = page.getByRole('slider', { name: 'Image position' });
		const grip = (await handle.boundingBox())!,
			track = (await slider.boundingBox())!;
		expect(track.x).toBe(grip.x);
		expect(track.y).toBeGreaterThanOrEqual(grip.y + grip.height);
		await viewer.getByRole('button', { name: 'Load original detail' }).click();
		const image = viewer.getByTestId('viewport').locator('img');
		await expect(image).toHaveAttribute('data-quality', 'original');
		await slider.press('End');
		await expect(results(page).getByRole('link', { name: 'frame_0096.png' })).toBeInViewport();
		await expect(tile).not.toBeInViewport();
		await expect(image).toHaveAttribute('data-quality', 'original');
		await expect(overlay.getByRole('img')).toHaveCount(2);
	});

	test('keeps the list position when Back closes the image and after leaving the route', async ({
		page
	}) => {
		await openGrid(page, '/datasets/ds/inspect?scenario=claimed');
		await expect(count(page)).toHaveText('240 images');
		await results(page).evaluate((element) => (element.scrollTop = 1850));
		const tile = results(page).getByRole('link', { name: 'frame_0101.png' });
		await expect(tile).toBeVisible();
		await tile.click();
		await expect(detail(page)).toBeVisible();
		// The preview can paint while the image's history entry is still pending.
		await expect(page).toHaveURL(/image=img-0101/);
		await page.goBack();
		await expect(detail(page)).toHaveCount(0);
		await expect(tile).toBeInViewport();

		await page
			.getByRole('navigation', { name: 'Dataset' })
			.getByRole('link', { name: 'Annotate' })
			.click();
		await expect(page).toHaveURL(/annotate/);
		await page.goBack();
		await expect(count(page)).toHaveText('240 images');
		await expect(results(page).getByRole('link', { name: 'frame_0101.png' })).toBeInViewport();
	});

	test('resets the scrubber after a jump when filters shrink the result set', async ({ page }) => {
		await page.setViewportSize({ width: 1288, height: 540 });
		await openGrid(page, '/datasets/robots/inspect?scenario=dataAdmin');
		const slider = page.getByRole('slider', { name: 'Image position' });
		await expect(count(page)).toHaveText('96 images');
		await page.getByRole('button', { name: 'Jump to image' }).click();
		const input = page.getByRole('spinbutton', { name: 'Image position' });
		await input.fill('78');
		await input.press('Enter');
		await expect(slider).toHaveAttribute('aria-valuenow', '78');
		await page.getByLabel('Status', { exact: true }).selectOption('pending');
		await expect(count(page)).toHaveText('27 images');
		await expect(slider).toHaveAttribute('aria-valuetext', '1 / 27');
		await slider.press('ArrowDown');
		await expect(slider).toHaveAttribute('aria-valuenow', '2');
		await page.getByRole('button', { name: 'Clear filters' }).click();
		await expect(slider).toHaveAttribute('aria-valuetext', '1 / 96');
	});

	test('restores visible table focus after closing a distant deep link', async ({ page }) => {
		await page.goto('/datasets/ds/inspect?scenario=claimed&view=table&image=img-0210');
		const viewer = detail(page);
		await expect(viewer.getByRole('heading', { name: 'frame_0210.png' })).toBeVisible();
		await viewer.getByRole('button', { name: 'Close image' }).click();
		const restored = results(page).getByRole('link', { name: 'frame_0210.png' });
		await expect(restored).toBeFocused();
		await expect(restored).toBeInViewport({ ratio: 1 });
	});

	test('filters by status and shows data-admin columns only to data admins', async ({ page }) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&view=table');
		await expect(page.getByRole('columnheader', { name: 'Path' })).toBeVisible();
		await expect(page.getByRole('cell', { name: 'images/day2/frame_0001.png' })).toBeVisible();
		await page.getByLabel('Status', { exact: true }).selectOption('needs_correction');
		await expect(page).toHaveURL(/status=needs_correction/);
		await expect(count(page)).not.toHaveText('96 images');
		await page.getByRole('button', { name: 'Clear filters' }).click();
		await expect(count(page)).toHaveText('96 images');

		await page.goto('/datasets/ds/inspect?scenario=claimed&view=table');
		await expect(page.getByRole('columnheader', { name: 'Image ID' })).toBeVisible();
		await expect(page.getByRole('columnheader', { name: 'Path' })).toHaveCount(0);
	});

	test('shows a linked image outside the results, and absent images safely', async ({ page }) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&status=pending&image=img-0001');
		await expect(detail(page).getByRole('heading', { name: 'frame_0001.png' })).toBeVisible();
		await expect(
			detail(page).getByLabel('Committed annotations').locator('[data-glyph]')
		).toBeVisible();
		await expect(page.getByTestId('outside-results')).toContainText('Not in the current results');

		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&image=img-9999');
		await expect(
			detail(page).getByRole('heading', { name: 'This image isn’t in the dataset' })
		).toBeVisible();
	});

	test('wheel zoom keeps a keypoint under the pointer and on the same image pixel', async ({
		page
	}) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&image=img-0003');
		const view = detail(page).getByTestId('viewport');
		const head = view.locator('[data-annotation-id="pose-1"] circle[data-slot="0"]');
		await expect(head).toBeVisible();
		const center = () =>
			head.evaluate((node) => {
				const box = node.getBoundingClientRect();
				return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
			});
		const before = await center();
		expect((await head.boundingBox())!.width).toBeCloseTo(13, 1);
		await page.mouse.move(before.x, before.y);
		await page.mouse.wheel(0, -500);
		await page.mouse.wheel(0, -500);
		await expect(view).toHaveAttribute('data-zoom', '48');
		const after = await center();
		expect((await head.boundingBox())!.width).toBeCloseTo(13, 1);
		expect(after.x).toBeCloseTo(before.x, 1);
		expect(after.y).toBeCloseTo(before.y, 1);
		const image = (await view.locator('img').boundingBox())!;
		expect(after.x).toBeCloseTo(image.x + 0.38 * image.width, 1);
		expect(after.y).toBeCloseTo(image.y + 0.3 * image.height, 1);

		// With the box edges out of view, the label follows the head and flips inside the viewport.
		const bounds = (await view.boundingBox())!;
		const corner = { x: bounds.x + bounds.width - 12, y: bounds.y + 12 };
		await page.mouse.down({ button: 'middle' });
		await page.mouse.move(corner.x, corner.y);
		await page.mouse.up({ button: 'middle' });
		expect((await center()).x).toBeCloseTo(corner.x, 1);
		const label = view.locator('[data-class-id="robot"]');
		await expect(label).toBeInViewport({ ratio: 1 });
		expect((await label.boundingBox())!.y).toBeGreaterThan(corner.y + 5);
	});

	test('detail overlays keep a group label and the projected edges as layers are hidden', async ({
		page
	}) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&image=img-0003');
		const panel = detail(page);
		await expect(panel.getByRole('heading', { name: 'frame_0003.png' })).toBeVisible();
		const marks = panel.getByRole('group', { name: 'Committed annotations' });
		const pose = marks.locator('[data-annotation-id="pose-1"]');
		await expect(pose).toHaveAccessibleDescription(
			/Skeletons · Robot pose · .+ · pose-1 · robot-1/
		);
		await expect(pose.locator('[data-mark="edge"]')).toHaveCount(1);
		await expect(pose.locator('circle[data-state="positioned"]')).toHaveCount(1);
		await expect(pose.locator('path[data-state="occluded"]')).toHaveAttribute('fill', 'none');
		const label = marks.locator('[data-class-id="robot"]');
		await expect(label).toHaveText('Robot');
		await expect(marks.locator('[data-glyph]')).toHaveCount(1);
		const glyph = label.locator('[data-glyph]');
		await expect(glyph).toHaveCount(1);
		const boxShape = await glyph.getAttribute('data-glyph');
		expect(boxShape).toBeTruthy();
		await panel.getByRole('button', { name: 'Show inspector' }).click();
		await panel.getByRole('checkbox', { name: 'Bounding boxes', exact: true }).uncheck();
		await expect(marks.locator('[data-annotation-id="box-1"]')).toHaveCount(0);
		await expect(marks).toBeInViewport();
		await expect(label).toHaveText('Robot');
		await expect(glyph).toHaveCount(1);
		await expect(glyph).toHaveAttribute('data-glyph', boxShape!);
		await expect(glyph.locator('path')).toHaveAttribute('stroke', '#000000');
		const symbol = await glyph.boundingBox();
		const name = await label.locator('span').boundingBox();
		expect(symbol!.x + symbol!.width).toBeLessThan(name!.x);
		await expect(pose.locator('[data-mark="point"]')).toHaveCount(2);
		await panel.getByRole('checkbox', { name: /Robot pose/ }).uncheck();
		await expect(marks).toHaveCount(0);
		await page.getByRole('button', { name: 'Hide images' }).click();
		await expect(results(page)).toBeHidden();
		await page.getByRole('button', { name: 'Show images' }).click();
		await expect(results(page)).toBeVisible();
		await page.setViewportSize({ width: 390, height: 844 });
		const modal = page.getByRole('dialog', { name: 'Inspector' });
		await expect(modal).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(panel.getByRole('button', { name: 'Show inspector' })).toBeFocused();
		const browse = page.getByRole('button', { name: 'Browse images' });
		await browse.click();
		const images = page.getByRole('dialog', { name: 'Images' });
		await expect(images.getByRole('link', { name: 'frame_0001.png' })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(browse).toBeFocused();
		await browse.click();
		await images.getByRole('link', { name: 'frame_0001.png' }).click();
		await expect(panel.getByRole('heading', { name: 'frame_0001.png' })).toBeFocused();
		await expect(
			panel.getByLabel('Committed annotations').locator('[data-mark="edge"]')
		).toHaveCount(1);
	});
	test('overlay selection stays accurate while the image loads, fails and recovers', async ({
		page
	}) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&image=img-0006');
		const panel = detail(page);
		await expect(panel.getByRole('heading', { name: 'frame_0006.png' })).toBeVisible();
		const preview = await page.evaluateHandle(() => {
			const send = window.fetch.bind(window);
			let held: (() => void) | undefined;
			let refused = false;
			window.fetch = async (input, init) => {
				const url = new URL(input instanceof Request ? input.url : String(input), location.href);
				// The selected image's preview only: grid thumbnails are fetched too.
				if (
					refused ||
					!url.pathname.endsWith('/img-0003/encoded-preview') ||
					url.searchParams.get('profile') !== 'data_saver_v1'
				)
					return send(input, init);
				refused = true;
				await new Promise<void>((resolve) => {
					held = resolve;
				});
				return new Response(null, { status: 503 });
			};
			return { pending: () => !!held, fail: () => held?.() };
		});
		await results(page).getByRole('link', { name: 'frame_0003.png' }).click();
		await expect.poll(() => preview.evaluate((control) => control.pending())).toBe(true);
		await panel.getByRole('button', { name: 'Show inspector' }).click();
		const count = panel.getByText('2 of 2 annotations selected for display', { exact: true });
		const marks = panel.getByRole('group', { name: 'Committed annotations' });
		await expect(count).toBeVisible();
		await expect(marks).toHaveCount(0);
		await preview.evaluate((control) => control.fail());
		await expect(panel.getByText('Image preview unavailable')).toBeVisible();
		await expect(count).toBeVisible();
		await expect(marks).toHaveCount(0);
		await panel.getByRole('button', { name: 'Try again', exact: true }).click();
		await expect(marks.getByRole('img')).toHaveCount(2);
		await expect(count).toBeVisible();
	});

	test('switching images cancels a held annotation page and never borrows the previous image’s marks', async ({
		page
	}) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&image=img-0003');
		const panel = detail(page);
		const marks = panel.getByRole('group', { name: 'Committed annotations' });
		await expect(marks.getByRole('img')).toHaveCount(2);
		const held = await page.evaluateHandle(() => {
			const send = window.fetch.bind(window);
			let signal: AbortSignal | undefined;
			let release: (() => void) | undefined;
			window.fetch = async (input, init) => {
				if (
					!(input instanceof Request) ||
					!new URL(input.url).pathname.endsWith('/img-0002/annotations')
				)
					return send(input, init);
				const response = await send(input, init);
				await new Promise<void>((resolve) => {
					signal = input.signal;
					release = resolve;
				});
				return response;
			};
			return {
				pending: () => !!release,
				canceled: () => signal?.aborted,
				release: () => release?.()
			};
		});
		await results(page).getByRole('link', { name: 'frame_0002.png' }).click();
		await expect.poll(() => held.evaluate((held) => held.pending())).toBe(true);
		await expect(panel).toHaveAttribute('data-image-id', 'img-0002');
		await expect(marks).toHaveCount(0);
		await expect(
			panel.getByRole('status').filter({ hasText: 'Loading annotations…' })
		).toBeVisible();
		await results(page).getByRole('link', { name: 'frame_0004.png' }).click();
		await expect(panel).toHaveAttribute('data-image-id', 'img-0004');
		await expect.poll(() => held.evaluate((held) => held.canceled())).toBe(true);
		await held.evaluate((held) => held.release());
		await expect(marks.getByRole('img')).toHaveCount(2);
		await expect(marks.locator('[data-annotation-id="box-1"]')).toHaveAccessibleDescription(
			'Bounding boxes · Robot boxes · In progress · box-1 · robot-1'
		);
		await expect(panel.getByRole('heading', { name: 'frame_0004.png' })).toBeVisible();
	});

	test('returns to review after the image changed, keeping the reason', async ({ page }) => {
		await page.goto('/datasets/robots/inspect?scenario=inspectStale&image=img-0002');
		await detail(page).getByRole('button', { name: 'Show inspector' }).click();
		await detail(page).getByRole('tab', { name: 'Image details' }).click();
		await expect(detail(page).getByRole('heading', { name: 'Workflow status' })).toBeVisible();
		await page.getByRole('button', { name: 'Return to review' }).click();
		const dialog = page.getByRole('dialog', { name: 'Return to review' });
		await dialog.getByRole('checkbox', { name: /Robot boxes/ }).check();
		await dialog.getByLabel('Reason').fill('Ball box clipped at the edge');
		await dialog.getByRole('button', { name: 'Return to review' }).click();
		await expect(dialog.getByRole('heading', { name: 'This image changed' })).toBeVisible();
		await expect(dialog.getByLabel('Reason')).toHaveValue('Ball box clipped at the edge');
		await dialog.getByRole('button', { name: 'Return again' }).click();
		await expect(dialog).toHaveCount(0);
		await expect(
			page.getByRole('list', { name: 'Notifications' }).getByText('Returned to review.')
		).toBeVisible();
		await expect(page.getByRole('button', { name: 'Return to review' })).toBeFocused();
	});

	test('retries a return whose answer was lost with the same request', async ({ page }) => {
		const bodies: string[] = [];
		page.on('request', (request) => {
			if (request.url().endsWith('/return')) bodies.push(request.postData() ?? '');
		});
		await page.goto('/datasets/robots/inspect?scenario=inspectUnknown&image=img-0001');
		await page.getByRole('button', { name: 'Return to review' }).click();
		const dialog = page.getByRole('dialog', { name: 'Return to review' });
		await dialog.getByRole('checkbox', { name: /Robot pose/ }).check();
		await dialog.getByLabel('Reason').fill('Feet swapped');
		await dialog.getByRole('button', { name: 'Return to review' }).click();
		await expect(
			dialog.getByRole('heading', { name: 'We couldn’t tell whether the return was saved' })
		).toBeVisible();
		await dialog.getByRole('button', { name: 'Retry' }).click();
		await expect(
			page.getByRole('list', { name: 'Notifications' }).getByText('Returned to review.')
		).toBeVisible();
		expect(bodies).toHaveLength(2);
		expect(bodies[1]).toBe(bodies[0]);
	});

	test('a reload after a lost answer still offers the identical retry', async ({ page }) => {
		await page.goto('/datasets/robots/inspect?scenario=inspectUnknown&image=img-0001');
		await page.getByRole('button', { name: 'Return to review' }).click();
		const dialog = page.getByRole('dialog', { name: 'Return to review' });
		await dialog.getByRole('checkbox', { name: /Robot pose/ }).check();
		await dialog.getByLabel('Reason').fill('Feet swapped');
		await dialog.getByRole('button', { name: 'Return to review' }).click();
		await expect(dialog.getByRole('button', { name: 'Retry' })).toBeVisible();
		const kept = () =>
			page.evaluate(() => {
				const key = Object.keys(sessionStorage).find((name) =>
					name.startsWith('labello.inspect.return.')
				);
				const saved = JSON.parse(sessionStorage.getItem(key ?? '') ?? '{}') as {
					unanswered?: { requestId: string; reason: string };
				};
				return saved.unanswered;
			});
		const before = await kept();
		expect(before?.reason).toBe('Feet swapped');
		await page.reload();
		await detail(page).getByRole('button', { name: 'Retry' }).click();
		expect(await kept()).toEqual(before);
		await expect(dialog.getByLabel('Reason')).toHaveValue('Feet swapped');
		await dialog.getByRole('button', { name: 'Retry' }).click();
		await expect(dialog.getByRole('heading', { name: /couldn’t tell/ })).toBeVisible();
	});

	test('a reviewer returns a completed workflow without the admin details', async ({ page }) => {
		await page.goto('/datasets/ds/inspect?scenario=reviewerOnly&image=img-0001');
		await page.getByRole('button', { name: 'Return to review' }).click();
		const dialog = page.getByRole('dialog', { name: 'Return to review' });
		await expect(dialog.getByRole('checkbox')).toHaveCount(3);
		await dialog.getByRole('checkbox', { name: /Robot boxes/ }).check();
		await dialog.getByLabel('Reason').fill('Box too wide');
		await dialog.getByRole('button', { name: 'Return to review' }).click();
		await expect(
			page.getByRole('list', { name: 'Notifications' }).getByText('Returned to review.')
		).toBeVisible();
	});

	test('a reload keeps the typed return reason out of the URL', async ({ page }) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&image=img-0001');
		await page.getByRole('button', { name: 'Return to review' }).click();
		const dialog = page.getByRole('dialog', { name: 'Return to review' });
		await dialog.getByLabel('Reason').fill('Private reason');
		expect(page.url()).not.toContain('Private');
		await page.reload();
		await page.getByRole('button', { name: 'Return to review' }).click();
		await expect(dialog.getByLabel('Reason')).toHaveValue('Private reason');
	});

	test('redraws thumbnail annotations at display resolution when the list narrows', async ({
		page
	}) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin');
		const tile = results(page).getByRole('link', { name: 'frame_0003.png' });
		const canvas = tile.getByTestId('thumbnail-marks');
		async function checkResolution() {
			await expect(canvas).toBeVisible();
			await expect
				.poll(() =>
					canvas.evaluate((node: HTMLCanvasElement) => {
						const rect = node.getBoundingClientRect();
						return (
							node.width === Math.round(rect.width * devicePixelRatio) &&
							node.height === Math.round(rect.height * devicePixelRatio)
						);
					})
				)
				.toBe(true);
		}
		await checkResolution();
		await tile.press('Enter');
		await expect(detail(page)).toBeVisible();
		await checkResolution();
		await page.getByRole('separator', { name: 'Image list width' }).press('End');
		await checkResolution();
	});

	test('a narrow multi-class tile keeps the marks clear on hover and keyboard focus', async ({
		page
	}) => {
		await seedTimeline(page, 'narrow');
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin');
		const tile = results(page).getByRole('link', { name: 'frame_0002.png' });
		const marks = tile.getByTestId('thumbnail-marks');
		await expect(marks).toBeVisible();
		expect((await tile.boundingBox())!.width).toBeLessThan(48);
		await expect(tile).toHaveAccessibleDescription('3 annotations');
		const checkMarks = async () => {
			await expect(marks).toBeVisible();
			await expect(tile.locator('[data-glyph]')).toHaveCount(0);
			await expect(tile).not.toContainText(/Robot|Ball/);
			await expect(page.getByRole('tooltip')).toHaveCount(0);
		};
		await tile.hover();
		await checkMarks();
		await page.mouse.move(0, 0);
		await results(page).getByRole('link', { name: 'frame_0001.png' }).press('Tab');
		await expect(tile).toBeFocused();
		await checkMarks();
		await page.getByRole('button', { name: 'Show annotations on thumbnails' }).click();
		await expect(tile).toHaveAccessibleDescription('');
		await expect(marks).toHaveCount(0);
	});

	test('keyboard focus stays distinct on the selected tile and its neighbor without marks', async ({
		page
	}) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin');
		await page.getByRole('button', { name: 'Show annotations on thumbnails' }).click();
		const tile = results(page).getByRole('link', { name: 'frame_0003.png' });
		await tile.click();
		await expect(tile).toHaveAttribute('aria-current', 'true');
		await expect(tile.getByTestId('thumbnail-marks')).toHaveCount(0);
		const frame = () => tile.evaluate((node) => getComputedStyle(node).boxShadow);
		const selected = await frame();
		expect(selected).not.toBe('none');
		await results(page).getByRole('link', { name: 'frame_0002.png' }).press('Tab');
		await expect(tile).toBeFocused();
		expect(await frame()).not.toBe(selected);
		await page.keyboard.press('Tab');
		const neighbor = results(page).getByRole('link', { name: 'frame_0004.png' });
		await expect(neighbor).toBeFocused();
		await expect(tile).toHaveAttribute('aria-current', 'true');
		expect(await frame()).toBe(selected);
		// Shape must distinguish focus even when the palette uses identical colors.
		await expect(neighbor).toHaveCSS('outline-style', 'dashed');
		await expect(neighbor).toHaveCSS('outline-offset', '1px');
		await expect(tile).not.toHaveCSS('outline-style', 'dashed');
		await page.keyboard.press('Shift+Tab');
		await expect(tile).toBeFocused();
		await expect(tile).toHaveCSS('outline-style', 'dashed');
		await expect(tile).toHaveCSS('outline-offset', '3px');
		await expect(neighbor).not.toHaveCSS('outline-style', 'dashed');
	});

	test('selection and keyboard focus leave edge annotations visible on the last tile in a row', async ({
		page
	}) => {
		await seedTimeline(page, 'edge');
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&image=img-0002');
		const tile = results(page).getByRole('link', { name: 'frame_0003.png' });
		const canvas = tile.getByTestId('thumbnail-marks');
		await expect(canvas).toBeVisible();
		await expect
			.poll(() =>
				canvas.evaluate(
					(c: HTMLCanvasElement) =>
						c.getContext('2d')!.getImageData(Math.floor(c.width / 2), 1, 1, 1).data[3]
				)
			)
			.toBe(255);
		// Compare only complete image pixels. Fractional boundaries include the outer frame.
		const rect = (await tile.boundingBox())!;
		const x = Math.ceil(rect.x),
			y = Math.ceil(rect.y);
		const clip = {
			x,
			y,
			width: Math.floor(rect.x + rect.width) - x,
			height: Math.floor(rect.y + rect.height) - y
		};
		const pixels = () => page.screenshot({ clip, animations: 'disabled' });
		const plain = await pixels();
		await tile.click();
		await expect(tile).toHaveAttribute('aria-current', 'true');
		await expect(detail(page).getByRole('heading', { name: 'frame_0003.png' })).toBeVisible();
		expect((await pixels()).equals(plain)).toBe(true);
		await results(page).getByRole('link', { name: 'frame_0002.png' }).press('Tab');
		await expect(tile).toBeFocused();
		expect((await pixels()).equals(plain)).toBe(true);
	});

	test('short split grids keep the full focus frame and share the divider only on overflow', async ({
		page
	}) => {
		await seedTimeline(page, 'short');
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&image=img-0003');
		await expect(count(page)).toHaveText('12 images');
		const tile = results(page).getByRole('link', { name: 'frame_0003.png' });
		const handle = page.getByRole('separator', { name: 'Image list width' });
		const rail = page.getByRole('slider', { name: 'Image position' });
		await results(page).getByRole('link', { name: 'frame_0002.png' }).press('Tab');
		await expect(tile).toBeFocused();
		await expect(rail).toHaveCount(0);
		const edge = (await tile.boundingBox())!;
		const area = (await results(page).boundingBox())!;
		const outside = await tile.evaluate((node) => {
			const style = getComputedStyle(node);
			return parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
		});
		expect(outside).toBe(5);
		expect(area.x + area.width - edge.x - edge.width).toBeGreaterThanOrEqual(outside);
		expect((await handle.boundingBox())!.height).toBe(area.height);
		await page.setViewportSize({ width: 1100, height: 320 });
		await handle.press('Home');
		await expect(rail).toBeVisible();
		await expect.poll(async () => (await handle.boundingBox())!.height).toBe(44);
		await rail.press('End');
		await expect(rail).toHaveAttribute('aria-valuenow', '12');
		await expect(results(page).getByRole('link', { name: 'frame_0012.png' })).toBeInViewport();
	});

	test('gives the open image most of the space and remembers a resized list', async ({ page }) => {
		await page.goto('/datasets/robots/inspect?scenario=dataAdmin&image=img-0003');
		const panel = detail(page);
		await expect(panel.getByRole('heading', { name: 'frame_0003.png' })).toBeVisible();
		const width = async (target: ReturnType<typeof results>) => (await target.boundingBox())!.width;
		const handle = page.getByRole('separator', { name: 'Image list width' });
		await expect(handle).toHaveAttribute('aria-valuenow', '346');
		const navigator = page.locator('#' + (await handle.getAttribute('aria-controls')));
		expect(await width(navigator)).toBe(346);
		expect(await width(panel)).toBeGreaterThan(2.5 * (await width(navigator)));
		// The grip and rail share a column outside the list and image.
		const list = (await navigator.boundingBox())!;
		const bar = (await handle.boundingBox())!;
		const image = (await panel.boundingBox())!;
		expect(bar.width).toBe(24);
		const rail = page.getByRole('slider', { name: 'Image position' });
		const track = (await rail.boundingBox())!;
		expect(track.x).toBe(bar.x);
		expect(track.width).toBe(bar.width);
		expect(track.y).toBeGreaterThanOrEqual(bar.y + bar.height);
		const line = (await rail.locator(':scope > div').boundingBox())!;
		const tiles = (await results(page).getByRole('list').boundingBox())!;
		expect(line.x - (tiles.x + tiles.width)).toBeCloseTo(image.x - (line.x + line.width), 1);
		expect(image.x - (tiles.x + tiles.width)).toBe(24);
		expect(list.x + list.width).toBeLessThanOrEqual(bar.x + 0.5);
		expect(bar.x + bar.width).toBeLessThanOrEqual(image.x + 0.5);
		const grip = (await page.getByTestId('inspect-resizer-grip').boundingBox())!;
		expect(grip.width).toBe(bar.width);
		expect(grip.height).toBeGreaterThanOrEqual(44);
		// Dragging the grip resizes; the list's own scrolling stays with the list.
		await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
		await page.mouse.down();
		await page.mouse.move(grip.x + grip.width / 2 + 40, grip.y + grip.height / 2, { steps: 4 });
		await page.mouse.up();
		await expect(handle).toHaveAttribute('aria-valuenow', '386');
		await handle.focus();
		await page.keyboard.press('Enter');
		await expect(handle).toHaveAttribute('aria-valuenow', '346');
		// The image fills the detail column instead of a fixed 30rem box.
		const marks = panel.getByRole('group', { name: 'Committed annotations' });
		await expect.poll(async () => (await marks.boundingBox())?.height ?? 0).toBeGreaterThan(500);
		await handle.focus();
		await page.keyboard.press('ArrowRight');
		await page.keyboard.press('Shift+ArrowRight');
		await expect(handle).toHaveAttribute('aria-valuenow', '426');
		await page.reload();
		await expect(handle).toHaveAttribute('aria-valuenow', '426');
		await handle.focus();
		await page.keyboard.press('Enter');
		await expect(handle).toHaveAttribute('aria-valuenow', '346');
		await page.getByRole('button', { name: 'Hide images' }).click();
		await expect(results(page)).toBeHidden();
		await expect(handle).toHaveCount(0);
	});
});

for (const viewport of viewports) {
	test.describe(`inspect at ${viewport.name}`, () => {
		test.use({
			viewport: { width: viewport.width, height: viewport.height },
			deviceScaleFactor: viewport.deviceScaleFactor
		});

		test('reflows the list and the open image without horizontal scrolling', async ({ page }) => {
			await page.goto('/datasets/robots/inspect?scenario=dataAdmin');
			await expect(count(page)).toHaveText('96 images');
			expect(await page.evaluate(contentOverflow)).toBeLessThanOrEqual(0);
			await results(page).getByRole('link', { name: 'frame_0001.png' }).click();
			const close = detail(page).getByRole('button', { name: 'Close image' });
			await expect(close).toBeVisible();
			await expect(detail(page).getByRole('button', { name: 'Next image' })).toBeVisible();
			expect(await page.evaluate(contentOverflow)).toBeLessThanOrEqual(0);
			await detail(page).getByRole('button', { name: 'Show inspector' }).click();
			const controls =
				viewport.width >= 1024 ? detail(page) : page.getByRole('dialog', { name: 'Inspector' });
			await expect(controls.getByRole('checkbox', { name: /Robot pose/ })).toBeVisible();
			await expect
				.poll(() =>
					page.evaluate(contentOverflow, viewport.width >= 1024 ? 'main' : '[role="dialog"]')
				)
				.toBeLessThanOrEqual(0);
			if (viewport.width < 1024)
				await controls.getByRole('button', { name: 'Close', exact: true }).click();
			await close.click();
			await page.getByRole('radio', { name: 'Table' }).click();
			await expect(page.getByRole('link', { name: 'frame_0001.png' })).toBeVisible();
			expect(await page.evaluate(contentOverflow)).toBeLessThanOrEqual(0);
		});
	});
}

test('Inspect seeks directly, keeps a linked selection pinned and returns focus after reflow', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	await page.goto('/datasets/ds/inspect?scenario=claimed&image=img-0210');
	const viewer = detail(page);
	await expect(viewer.getByRole('heading', { name: 'frame_0210.png' })).toBeVisible();
	const slider = page.getByRole('slider', { name: 'Image position' });
	await expect(results(page).getByRole('heading')).toHaveCount(0);
	await slider.press('Home');
	await expect(slider).toHaveAttribute('aria-valuetext', '1 / 240');
	await expect(results(page).getByRole('link', { name: 'frame_0001.png' })).toBeInViewport();
	await viewer.getByRole('button', { name: 'Next image' }).click();
	await expect(viewer.getByRole('heading', { name: 'frame_0211.png' })).toBeVisible();
	await viewer.getByRole('button', { name: 'Close image' }).click();
	const restored = results(page).getByRole('link', { name: 'frame_0211.png' });
	await expect(restored).toBeInViewport();
	await expect(restored).toBeFocused();
	await expect(results(page).getByRole('heading')).toHaveCount(0);
	await slider.press('End');
	await expect(slider).toHaveAttribute('aria-valuetext', '240 / 240');
	await expect(results(page).getByRole('link', { name: 'frame_0240.png' })).toBeInViewport();
	await page.getByRole('button', { name: 'Jump to image' }).click();
	await page.getByRole('spinbutton', { name: 'Image position' }).fill('105');
	await page.getByRole('spinbutton', { name: 'Image position' }).press('Enter');
	await expect(results(page).getByRole('link', { name: 'frame_0105.png' })).toBeInViewport();
});

test.describe('Inspect touch navigation', () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
	test('opens a tile on the first tap after dragging the rail', async ({ page }) => {
		await page.goto('/datasets/ds/inspect?scenario=claimed');
		const slider = page.getByRole('slider', { name: 'Image position' });
		await expect(slider).toBeVisible();
		const track = (await slider.boundingBox())!;
		expect(track.width).toBeGreaterThanOrEqual(44);
		const cdp = await page.context().newCDPSession(page);
		for (let i = 0; i <= 12; i++) {
			await cdp.send('Input.dispatchTouchEvent', {
				type: i ? 'touchMove' : 'touchStart',
				touchPoints: [
					{ x: track.x + track.width / 2, y: track.y + 22 + ((track.height - 44) * i) / 12 }
				]
			});
		}
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await results(page).getByRole('link', { name: 'frame_0240.png' }).tap();
		await expect(detail(page).getByRole('heading', { name: 'frame_0240.png' })).toBeVisible();
	});
});

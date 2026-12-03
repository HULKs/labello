import { expect, test } from '@playwright/test';
import type { AnnotationCommand } from '../../src/lib/api/contract';
import { openWorkflow, openWorkflowForm, signInAndSeed, uniqueDataset } from '../live/seed';

test.use({ viewport: { width: 1440, height: 900 } });

test('losing pointer capture cancels the box drag and the next contact saves normally', async ({
	page,
	browserName
}) => {
	const dataset = uniqueDataset('capture');
	await signInAndSeed(page, dataset);
	await openWorkflowForm(page, dataset);
	await openWorkflow(page);
	const canvas = page.getByRole('application', { name: 'Annotation canvas' });
	const image = canvas.locator('img');
	await expect(image).toBeVisible();
	const left = page.getByLabel('Left', { exact: true });
	await expect(left).toHaveValue('400');
	const box = (await image.boundingBox())!;
	const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	const cdp = browserName === 'chromium' ? await page.context().newCDPSession(page) : null;
	async function contact(type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', offset = 0) {
		const x = center.x + offset;
		if (cdp) {
			await cdp.send('Input.dispatchMouseEvent', {
				type,
				x,
				y: center.y,
				pointerType: 'pen',
				button: 'left',
				buttons: type === 'mouseReleased' ? 0 : 1,
				clickCount: 1
			});
		} else {
			await page.mouse.move(x, center.y);
			if (type === 'mousePressed') await page.mouse.down();
			if (type === 'mouseReleased') await page.mouse.up();
		}
	}
	const writes: string[] = [];
	page.on('request', (request) => {
		if (request.url().endsWith('/api/work/command'))
			writes.push((request.postDataJSON() as AnnotationCommand).intent.kind);
	});
	await canvas.evaluate((element) => {
		element.addEventListener(
			'gotpointercapture',
			(event) => {
				element.setAttribute('data-probe-captured', String((event as PointerEvent).pointerId));
			},
			{ once: true }
		);
		element.addEventListener(
			'lostpointercapture',
			(event) => {
				element.setAttribute('data-probe-lost', String((event as PointerEvent).pointerId));
			},
			{ once: true }
		);
	});
	await contact('mousePressed');
	await contact('mouseMoved', 25);
	await expect(canvas).toHaveAttribute('data-probe-captured', /^\d+$/);
	await expect.poll(async () => Number(await left.inputValue())).toBeGreaterThan(400);
	const captured = (await canvas.getAttribute('data-probe-captured'))!;
	await canvas.evaluate((element, id) => element.releasePointerCapture(Number(id)), captured);
	await contact('mouseMoved', 40);
	await expect(canvas).toHaveAttribute('data-probe-lost', captured);
	await contact('mouseReleased', 40);
	await expect(left).toHaveValue('400');
	expect(writes).toEqual([]);

	const saved = page.waitForResponse(
		(response) =>
			response.url().endsWith('/api/work/command') &&
			(response.request().postDataJSON() as AnnotationCommand).intent.kind === 'saveDraft'
	);
	await contact('mousePressed');
	await contact('mouseMoved', 40);
	await contact('mouseReleased', 40);
	expect(await (await saved).json()).toMatchObject({ outcome: 'committed' });
	await expect(page.getByTestId('save-status')).toHaveText('Saved to server');
	expect(Number(await left.inputValue())).toBeGreaterThan(400);
	expect(writes).toEqual(['saveDraft']);
});

test.describe('a pen edit during a two-finger pinch', () => {
	test.use({ hasTouch: true });
	for (const first of ['pen', 'touch'] as const) {
		test(`${first} makes contact first`, async ({ page, browserName }) => {
			test.skip(
				browserName !== 'chromium',
				'This probe needs Chromium CDP pen and multi-touch input'
			);
			const dataset = uniqueDataset('mixed');
			await signInAndSeed(page, dataset);
			await openWorkflowForm(page, dataset);
			await openWorkflow(page);
			const canvas = page.getByRole('application', { name: 'Annotation canvas' });
			const image = canvas.locator('img');
			await expect(image).toBeVisible();
			const left = page.getByLabel('Left', { exact: true });
			await expect(left).toHaveValue('400');
			const box = (await image.boundingBox())!;
			const x = box.x + box.width / 2;
			const y = box.y + box.height / 2;
			const cdp = await page.context().newCDPSession(page);
			const pen = (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', offset = 0) =>
				cdp.send('Input.dispatchMouseEvent', {
					type,
					x: x + offset,
					y,
					pointerType: 'pen',
					button: 'left',
					buttons: type === 'mouseReleased' ? 0 : 1,
					clickCount: 1
				});
			const pinch = (type: 'touchStart' | 'touchMove' | 'touchEnd', span: number) =>
				cdp.send('Input.dispatchTouchEvent', {
					type,
					touchPoints:
						type === 'touchEnd'
							? []
							: [
									{ x: x - span, y: y - 35, id: 0 },
									{ x: x + span, y: y - 35, id: 1 }
								]
				});
			if (first === 'pen') {
				await pen('mousePressed');
				await pinch('touchStart', 40);
			} else {
				await pinch('touchStart', 40);
				await pen('mousePressed');
			}
			await pinch('touchMove', 65);
			await expect
				.poll(async () => Number(await canvas.getAttribute('data-zoom')))
				.toBeGreaterThan(1.3);
			await pinch('touchEnd', 0);
			const saved = page.waitForResponse(
				(response) =>
					response.url().endsWith('/api/work/command') &&
					(response.request().postDataJSON() as AnnotationCommand).intent.kind === 'saveDraft'
			);
			await pen('mouseMoved', 55);
			await pen('mouseReleased', 55);
			expect(await (await saved).json()).toMatchObject({ outcome: 'committed' });
			await expect(page.getByTestId('save-status')).toHaveText('Saved to server');
			expect(Number(await left.inputValue())).toBeGreaterThan(400);
		});
	}
});

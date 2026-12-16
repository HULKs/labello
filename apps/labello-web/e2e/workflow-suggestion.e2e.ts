import { expect, test, type Page } from '@playwright/test';
import { boxLeft } from './box';
import { openWorkInspector } from './work';

const confirm = (page: Page) => page.getByRole('button', { name: 'Confirm & next' });

async function openObjects(page: Page) {
	await page.goto('/datasets/robots/annotate?scenario=workbench');
	await page.getByRole('link', { name: 'Robot boxes, Objects' }).click();
	await expect(confirm(page)).toHaveAttribute('aria-disabled', 'false');
}

test('a late workflow suggestion keeps the image, decision and in-progress drag in place', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await openObjects(page);
	await openWorkInspector(page);
	const gate = await page.evaluateHandle(() => {
		const send = window.fetch.bind(window);
		let pending = false;
		let release!: () => void;
		const wait = new Promise<void>((resolve) => {
			release = resolve;
		});
		window.fetch = async (input, init) => {
			const response = await send(input, init);
			if (
				input instanceof Request &&
				new URL(input.url).pathname.endsWith('/work/queue-choices') &&
				((await response.clone().json()) as { suggestedTaskId?: string }).suggestedTaskId
			) {
				pending = true;
				await wait;
			}
			return response;
		};
		return { pending: () => pending, show: release };
	});
	await confirm(page).click();
	await expect(page.getByTestId('work-item')).toHaveAttribute('data-image', 'frame-2');
	await expect(confirm(page)).toHaveAttribute('aria-disabled', 'false');
	await expect.poll(() => gate.evaluate((control) => control.pending())).toBe(true);
	const canvas = page.getByTestId('viewport');
	const image = canvas.locator('img');
	const layout = () =>
		Promise.all([canvas.boundingBox(), image.boundingBox(), confirm(page).boundingBox()]);
	const suggestion = page.getByRole('region', { name: 'Workflow suggestion' });
	await expect(suggestion).toHaveCount(0);
	const before = await layout();
	const frame = before[1]!;
	const x = frame.x + frame.width * 0.47;
	const y = frame.y + frame.height * 0.46;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x + 10, y);
	await expect(canvas).toBeFocused();
	await gate.evaluate((control) => control.show());
	await expect(suggestion).toBeVisible();
	// Let layout and the viewport ResizeObserver run before checking the gesture.
	await page.evaluate(
		() =>
			new Promise<void>((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
			)
	);
	await expect(canvas).toBeFocused();
	expect(await layout()).toEqual(before);
	await page.mouse.move(x + 30, y);
	await page.mouse.up();
	await expect.poll(() => boxLeft(page)).toBeGreaterThan(640);
});

test('the short-screen suggestion opens in Workflow and Stay here restores the toggle', async ({
	page
}) => {
	await page.setViewportSize({ width: 320, height: 320 });
	await openObjects(page);
	await confirm(page).click();
	const toggle = page.getByRole('button', { name: /Workflow panel/ });
	await expect(toggle).toHaveText(/Switch\?/);
	await expect(confirm(page)).toBeInViewport({ ratio: 1 });
	await toggle.press('Enter');
	const drawer = page.getByRole('dialog', { name: 'Workflow' });
	await expect(drawer.getByRole('status')).toContainText(
		'Switching now could help finish images sooner.'
	);
	await expect(
		drawer.getByRole('button', { name: 'Switch to Robot boxes, Overview' })
	).toBeInViewport({ ratio: 1 });
	const stay = drawer.getByRole('button', { name: 'Stay here' });
	await expect(stay).toBeInViewport({ ratio: 1 });
	await stay.press('Enter');
	await expect(drawer).toHaveCount(0);
	await expect(toggle).toBeFocused();
	await expect(page.getByTestId('work-item')).toHaveAttribute('data-image', 'frame-2');
});

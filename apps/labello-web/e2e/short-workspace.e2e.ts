import { expect, test, type Page } from '@playwright/test';
import { expectBoxLeft } from './box';
import { openWorkInspector } from './work';

async function expectClearBox(page: Page) {
	const viewport = page.getByTestId('viewport');
	await expect(viewport.locator('[data-handle]')).toHaveCount(8);
	await expect(page.getByTestId('active-tag')).toBeInViewport({ ratio: 1 });
	await expect
		.poll(() =>
			viewport.evaluate((node) => {
				const handles = node.querySelector<SVGSVGElement>('[data-testid="box-handles"]')!.getBBox();
				const frame = node.getBoundingClientRect();
				const label = node.querySelector('[data-testid="active-tag"]')!.getBoundingClientRect();
				const left = frame.left + handles.x;
				const top = frame.top + handles.y;
				const right = left + handles.width;
				const bottom = top + handles.height;
				return {
					inside:
						left >= frame.left &&
						right <= frame.right &&
						top >= frame.top &&
						bottom <= frame.bottom,
					clear:
						label.bottom <= top || label.top >= bottom || label.right <= left || label.left >= right
				};
			})
		)
		.toEqual({ inside: true, clear: true });
}

for (const kind of ['annotate', 'review']) {
	test(`${kind} keeps the focused box clear through a short resize and back`, async ({ page }) => {
		const desktop = { width: 1440, height: 1000 };
		await page.setViewportSize(desktop);
		await page.goto(`/datasets/robots/${kind}?scenario=workbench`);
		const reviewing = kind === 'review';
		const name = reviewing ? 'Robot boxes, Overview' : 'Robot boxes, Objects';
		await page.getByRole('link', { name }).click();
		const canvas = page.getByTestId('viewport');
		await expect(canvas.locator('img')).toBeVisible();
		if (reviewing) {
			await openWorkInspector(page);
			await page.getByRole('option', { name: /Robot 1/ }).click();
			await page.getByRole('button', { name: 'Inspector panel' }).click();
			await canvas.press('r');
		}
		await expectClearBox(page);
		await page.setViewportSize({ width: 320, height: 320 });
		await expectClearBox(page);
		await expect(
			page.getByRole('button', { name: reviewing ? /Approve/ : /Confirm & next/ })
		).toBeInViewport();
		await canvas.press('ArrowRight');
		await expectBoxLeft(page, reviewing ? 401 : 241);
		await page.setViewportSize(desktop);
		await expectClearBox(page);
		await expectBoxLeft(page, reviewing ? 401 : 241);
	});
}

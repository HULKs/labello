import { expect, type Page } from '@playwright/test';

/** The active outline is in screen pixels. Undo the overlay's image transform. */
export function boxLeft(page: Page) {
	return page
		.getByTestId('box-overlay')
		.locator('[data-active] [data-mark="outline"]')
		.evaluate((mark: SVGGraphicsElement) => {
			const image = mark.ownerSVGElement!.querySelector<SVGGElement>('g[transform]')!;
			const transform = image.transform.baseVal.getItem(0).matrix;
			return Math.round((mark.getBBox().x - transform.e) / transform.a);
		});
}

export async function expectBoxLeft(page: Page, pixels: number) {
	await expect.poll(() => boxLeft(page)).toBe(pixels);
}

export async function nudgeBox(page: Page) {
	await expect(page.getByTestId('box-handles')).toBeVisible();
	await page.getByTestId('viewport').press('Shift+ArrowRight');
}

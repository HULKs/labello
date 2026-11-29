import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

// Visual smoke for the design-system gallery at the product's viewport classes
// (decision 15, Viewports). It checks reflow and the shared behaviour, and keeps
// a full-page capture per width. Set LABELLO_GALLERY_SHOTS to also write them there.
const viewports = [
	{ name: 'desktop', width: 1440, height: 1000, deviceScaleFactor: 1 },
	{ name: 'ipad', width: 820, height: 1180, deviceScaleFactor: 2 },
	{ name: 'phone', width: 390, height: 844, deviceScaleFactor: 3 },
	// 1288 × 820 at 200% browser zoom lays out like 644 × 410 CSS pixels at DPR 2.
	{ name: 'zoom200', width: 644, height: 410, deviceScaleFactor: 2 }
] as const;

for (const viewport of viewports) {
	test.describe(`gallery at ${viewport.name}`, () => {
		test.use({
			viewport: { width: viewport.width, height: viewport.height },
			deviceScaleFactor: viewport.deviceScaleFactor
		});

		test('reflows without page-level horizontal scrolling', async ({ page }, testInfo) => {
			await page.goto('/dev/gallery');
			await expect(page.getByRole('heading', { name: 'Touchline components' })).toBeVisible();
			await page.evaluate(() => document.fonts.ready);
			const overflow = await page.evaluate(
				() => document.documentElement.scrollWidth - document.documentElement.clientWidth
			);
			expect(overflow).toBeLessThanOrEqual(0);
			await expect(
				page.getByRole('button', { name: /^Dataset progress: 94 of 240 images fully labeled/ })
			).toBeVisible();
			await expect(page.getByRole('button', { name: 'Confirm & next' }).first()).toBeVisible();
			const shot = await page.screenshot({ fullPage: true, animations: 'disabled' });
			await testInfo.attach(`gallery-${viewport.name}`, { body: shot, contentType: 'image/png' });
			const directory = process.env.LABELLO_GALLERY_SHOTS;
			if (directory) {
				await mkdir(directory, { recursive: true });
				await page.screenshot({
					path: join(directory, `gallery-${viewport.name}.png`),
					fullPage: true,
					animations: 'disabled'
				});
			}
		});
	});
}

test.describe('gallery keyboard', () => {
	test.use({ viewport: { width: 1440, height: 1000 } });

	test('confirms once per Space press and keeps the decision label while busy', async ({
		page
	}) => {
		await page.goto('/dev/gallery');
		const decision = page
			.getByTestId('decision-sample')
			.getByRole('button', { name: 'Confirm & next' });
		await expect(decision).toHaveAttribute('aria-keyshortcuts', 'Space');
		await page.locator('body').press('Space');
		await expect(decision).toHaveAttribute('aria-busy', 'true');
		await expect(decision).toHaveAccessibleName('Confirm & next');
		await expect(page.getByTestId('live-polite')).toHaveText('Confirmed. Opened the next object.');
		await expect(decision).not.toHaveAttribute('aria-busy');
	});

	test('opens command search, runs an action and returns focus', async ({ page }) => {
		await page.goto('/dev/gallery');
		const search = page.getByRole('banner').getByRole('button', { name: 'Search actions' });
		await search.focus();
		await page.keyboard.press('Control+k');
		const dialog = page.getByRole('dialog', { name: 'Search actions' });
		await expect(dialog).toBeVisible();
		await page.keyboard.type('save');
		await page.keyboard.press('Enter');
		await expect(dialog).toBeHidden();
		await expect(search).toBeFocused();
		await expect(page.getByTestId('live-polite')).toHaveText('Saved on this device');
	});

	test('opens and closes the Workflow drawer with W and restores focus', async ({ page }) => {
		await page.goto('/dev/gallery');
		const toggle = page.getByRole('button', { name: 'Workflow panel' });
		await expect(toggle).toHaveAttribute('aria-disabled', 'false');
		await page.locator('body').press('w');
		const drawer = page.getByRole('dialog', { name: 'Workflow panel' });
		await expect(drawer).toBeVisible();
		await expect(drawer.getByText('Goal post')).toBeVisible();
		await page.keyboard.press('w');
		await expect(drawer).toBeHidden();
		await expect(toggle).toBeFocused();
	});

	test('moves overflowed actions into More when the bar narrows', async ({ page }) => {
		await page.goto('/dev/gallery');
		const sample = page.getByTestId('decision-sample');
		await expect(sample.getByRole('button', { name: 'Instructions' })).toBeVisible();
		await sample.evaluate((element) => (element.style.width = '22rem'));
		await expect(sample.getByRole('button', { name: 'More actions' })).toBeVisible();
		await expect(sample.getByRole('button', { name: 'Instructions' })).toBeHidden();
		await expect(sample.getByRole('button', { name: 'Confirm & next' })).toBeVisible();
		await sample.getByRole('button', { name: 'More actions' }).click();
		await expect(page.getByRole('menuitem', { name: 'Instructions' })).toBeVisible();
	});
});

test.describe('reduced motion', () => {
	test.use({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });

	test('jumps the touchline instead of animating it', async ({ page }) => {
		await page.goto('/dev/gallery');
		const segment = page.locator('[data-testid="touchline"] [data-segment="done0"]');
		const duration = await segment.evaluate(
			(element) => getComputedStyle(element).transitionDuration
		);
		expect(duration).toBe('0s');
	});
});

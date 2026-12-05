import { expect, test } from '@playwright/test';
import { signInAndSeed, uniqueDataset } from './seed';

const schemes = {
	graphite: 'dark',
	'touchline-plum': 'dark',
	ember: 'dark',
	tidewater: 'dark',
	floodlight: 'dark',
	paper: 'light',
	porcelain: 'light'
};

test('Settings applies all themes to the dialog and synchronizes browser tabs', async ({
	page,
	context
}) => {
	const dataset = uniqueDataset('themes');
	await signInAndSeed(page, dataset);
	await page.goto(`/datasets/${dataset}/admin/overview`);
	const other = await context.newPage();
	await other.goto('/about');
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	await page.keyboard.press('Control+,');
	const dialog = page.getByRole('dialog', { name: 'Settings' });
	const picker = dialog.getByLabel('Color theme');
	await expect(picker).toHaveValue('graphite');
	await expect(picker.locator('option')).toHaveCount(7);
	await picker.focus();
	for (const [theme, scheme] of Object.entries(schemes)) {
		await picker.press(theme === 'graphite' ? 'Home' : 'ArrowDown');
		await expect(picker).toBeFocused();
		await expect(picker).toHaveValue(theme);
		await expect(picker.locator('option:checked')).toContainText(`(${scheme})`);
		await expect(dialog).toHaveCSS('color-scheme', scheme);
		await expect(other.locator('html')).toHaveAttribute('data-theme', theme);
	}
	await page.evaluate(() => {
		Storage.prototype.setItem = () => {
			throw new DOMException('Unavailable', 'SecurityError');
		};
	});
	await picker.selectOption('paper');
	await expect(picker).toHaveValue('graphite');
	await expect(dialog).toHaveCSS('color-scheme', 'dark');
	await page.reload();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'porcelain');
});

for (const value of ['paper', 'toString', 'unavailable']) {
	test(`bootstrap restores ${value} before the application loads`, async ({ page }) => {
		await page.addInitScript((value) => {
			if (value === 'unavailable') {
				Object.defineProperty(window, 'localStorage', {
					get() {
						throw new DOMException('Unavailable', 'SecurityError');
					}
				});
			} else localStorage.setItem('labello.theme', value);
		}, value);
		await page.route('**/_app/**/*.js', (route) => route.abort());
		await page.goto('/about');
		const root = page.locator('html');
		await expect(root).toHaveAttribute('data-theme', value === 'paper' ? 'paper' : 'graphite');
		await expect(root).toHaveCSS('color-scheme', value === 'paper' ? 'light' : 'dark');
		if (value === 'unavailable')
			expect(await page.evaluate(() => window.labelloTheme.select('paper'))).toBe('graphite');
	});
}

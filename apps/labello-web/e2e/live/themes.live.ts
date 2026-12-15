import { expect, test } from '@playwright/test';
import { signInAndSeed, uniqueDataset } from './seed';

const themes = [
	['graphite', 'Graphite (dark)', 'dark'],
	['touchline-plum', 'Touchline plum (dark)', 'dark'],
	['ember', 'Ember (dark)', 'dark'],
	['tidewater', 'Tidewater (dark)', 'dark'],
	['floodlight', 'Floodlight (dark)', 'dark'],
	['autumn', 'Autumn (dark)', 'dark'],
	['autumn-night', 'Autumn Night (dark)', 'dark'],
	['gruvbox-dark-medium', 'Gruvbox Dark Medium', 'dark'],
	['catppuccin-frappe', 'Catppuccin Frappé (dark)', 'dark'],
	['catppuccin-macchiato', 'Catppuccin Macchiato (dark)', 'dark'],
	['catppuccin-mocha', 'Catppuccin Mocha (dark)', 'dark'],
	['catppuccin-latte', 'Catppuccin Latte (light)', 'light'],
	['paper', 'Paper (light)', 'light'],
	['porcelain', 'Porcelain (light)', 'light']
] as const;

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
	const picker = dialog.getByRole('combobox', { name: 'Color theme' });
	await expect(picker).toHaveValue('Graphite (dark)');
	await picker.focus();
	await picker.press('ArrowDown');
	const options = page.getByRole('listbox').getByRole('option');
	await expect(options).toHaveText(themes.map(([, label]) => label));
	await picker.press('Escape');
	const surfaces = new Set<string>();
	for (const [theme, label, scheme] of themes) {
		await picker.press('ArrowDown');
		await expect(page.getByRole('listbox')).toBeVisible();
		if (theme !== 'graphite') await picker.press('ArrowDown');
		await expect(page.getByRole('option', { name: label, exact: true })).toBeInViewport();
		await picker.press('Enter');
		await expect(picker).toBeFocused();
		await expect(picker).toHaveValue(label);
		await expect(dialog).toHaveCSS('color-scheme', scheme);
		surfaces.add(await dialog.evaluate((element) => getComputedStyle(element).backgroundColor));
		await expect(other.locator('html')).toHaveAttribute('data-theme', theme);
	}
	// A missing CSS selector would silently reuse Graphite, also a dark theme.
	expect(surfaces.size).toBe(themes.length);
	await page.evaluate(() => {
		Storage.prototype.setItem = () => {
			throw new DOMException('Unavailable', 'SecurityError');
		};
	});
	await picker.fill('paper');
	await page.getByRole('option', { name: 'Paper (light)' }).click();
	await expect(picker).toHaveValue('Graphite (dark)');
	await expect(dialog).toHaveCSS('color-scheme', 'dark');
	await page.reload();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'porcelain');
});

test('filtering themes leaves the applied choice alone until selection', async ({ page }) => {
	const dataset = uniqueDataset('filter-themes');
	await signInAndSeed(page, dataset);
	await page.goto(`/datasets/${dataset}/admin/overview`);
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	await page.keyboard.press('Control+,');
	const picker = page.getByRole('combobox', { name: 'Color theme' });
	const options = page.getByRole('listbox').getByRole('option');
	const root = page.locator('html');
	await picker.click();
	await expect(options).toHaveCount(themes.length);
	await picker.pressSequentially('CATP');
	await expect(options).toHaveCount(4);
	await picker.fill('light');
	await expect(options).toHaveText([
		'Catppuccin Latte (light)',
		'Paper (light)',
		'Porcelain (light)'
	]);
	await picker.fill('no-such-theme');
	await expect(options).toHaveCount(0);
	await expect(page.getByText('No matching themes.', { exact: false })).toBeVisible();
	await picker.press('Escape');
	await expect(picker).toHaveValue('Graphite (dark)');
	await expect(root).toHaveAttribute('data-theme', 'graphite');
	await picker.pressSequentially('frappe');
	await expect(options).toHaveText(['Catppuccin Frappé (dark)']);
	await picker.press('Enter');
	await expect(root).toHaveAttribute('data-theme', 'catppuccin-frappe');
	await picker.fill('catp');
	await expect(options).toHaveCount(4);
	await picker.press('Escape');
	await expect(picker).toHaveValue('Catppuccin Frappé (dark)');
	await page.getByRole('button', { name: 'Show color themes' }).click();
	await expect(options).toHaveCount(themes.length);
	await picker.fill('autumn');
	await expect(options).toHaveText(['Autumn (dark)', 'Autumn Night (dark)']);
	await options.last().click();
	await expect(root).toHaveAttribute('data-theme', 'autumn-night');
	await page.reload();
	await expect(root).toHaveCSS('background-color', 'rgb(9, 9, 9)');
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

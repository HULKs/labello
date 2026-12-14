import { expect, test } from '@playwright/test';
import { png, signInAndSeed } from './seed';

// Package 40 against a real server: a refused class color and its fix, a
// folder upload with its scan, and shortcuts that follow the account.

test.use({ viewport: { width: 1440, height: 900 } });

test('a refused color is fixed and saved, then images and settings', async ({ page }) => {
	const datasetId = `e2e-admin-${Date.now()}`;
	await signInAndSeed(page, datasetId);
	await page.goto(`/datasets/${datasetId}/admin/schema`);
	const color = page.getByRole('textbox', { name: 'Color' }).first();
	await color.fill('#3fb95f');
	const save = page.getByTestId('save-bar').getByRole('button', { name: 'Save changes' });
	await save.click();
	await expect(page.getByTestId('save-bar')).toContainText('Fix before saving: Schema');
	await page.getByRole('button', { name: /^Use #/ }).click();
	const chosen = await color.inputValue();
	await save.click();
	await expect(page.getByTestId('save-bar')).toHaveCount(0);
	await page.reload();
	await expect(color).toHaveValue(chosen);

	await page.goto(`/datasets/${datasetId}/admin/images`);
	const bytes = png(640, 480).toString('base64');
	await page.getByTestId('folder-input').evaluate((element: HTMLInputElement, data) => {
		const files = new DataTransfer();
		const image = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
		files.items.add(new File([image], 'second.png', { type: 'image/png' }));
		element.files = files.files;
		element.dispatchEvent(new Event('change', { bubbles: true }));
	}, bytes);
	await expect(page.getByRole('list', { name: 'Scans' })).toContainText('1 new', {
		timeout: 20_000
	});

	await page.keyboard.press('Control+,');
	const dialog = page.getByRole('dialog', { name: 'Settings' });
	const key = dialog.locator('[data-binding="toggle_inspector_panel"] button').last();
	await key.click();
	await key.click({ button: 'right' });
	await dialog.getByRole('button', { name: 'Save settings', exact: true }).click();
	await expect(page.getByText('Settings saved.').first()).toBeVisible();
	await page.reload();
	await expect(page.getByTestId('images-panel')).toBeVisible();
	await page.keyboard.press('Control+,');
	await expect(key).toHaveText('Right-click');
	await dialog.getByRole('button', { name: 'Reset all to defaults' }).click();
	await dialog.getByRole('button', { name: 'Save settings', exact: true }).click();
	await expect(key).toHaveText('I');
});

test('a data admin can set the dwell in assignments and see queue coverage', async ({ page }) => {
	const datasetId = `e2e-queue-${Date.now()}`;
	await signInAndSeed(page, datasetId);
	await page.goto(`/datasets/${datasetId}/admin/automation`);
	const dwell = page.getByRole('spinbutton', {
		name: 'Confirmed assignments before suggesting a switch'
	});
	await expect(dwell).toHaveValue('8');
	await dwell.focus();
	await page.keyboard.press('ArrowUp');
	await expect(dwell).toHaveValue('9');
	const save = page.getByTestId('save-bar').getByRole('button', { name: 'Save changes' });
	await save.press('Enter');
	await expect(page.getByTestId('save-bar')).toHaveCount(0);
	await page.reload();
	await expect(dwell).toHaveValue('9');
	const panel = page.getByRole('region', { name: 'Queue diagnostics' });
	await expect(panel.getByText('Configured reviewers')).toBeVisible({ timeout: 20000 });
	await expect(panel.getByText('Whole images complete')).toBeVisible();
	await expect(panel.getByText('Suggestions followed')).toBeVisible();
});

import { expect, type Page } from '@playwright/test';

/** Open the initially collapsed Inspector in a wide workspace. */
export async function openWorkInspector(page: Page) {
	const toggle = page.getByRole('button', { name: 'Inspector panel' });
	await expect(toggle).toHaveAttribute('aria-expanded', 'false');
	await expect(page.getByTestId('work-inspector')).toHaveCount(0);
	await toggle.click();
	await expect(toggle).toHaveAttribute('aria-expanded', 'true');
	await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
}

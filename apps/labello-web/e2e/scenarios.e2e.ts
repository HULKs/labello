import { expect, test } from '@playwright/test';

const workspace = '/datasets/ds/annotate?workflow=bounding_box:pixel';

test('confirms the recorded claimed object with the keyboard and reaches the empty state', async ({
	page
}) => {
	await page.goto(`${workspace}&scenario=claimed`);
	await expect(page.getByRole('heading', { name: 'Box drawn by an annotator' })).toBeVisible();
	const confirm = page.getByRole('button', { name: 'Confirm & next' });
	await expect(confirm).toHaveAttribute('aria-disabled', 'false');
	await page.locator('body').press('Space');
	await expect(page.getByRole('heading', { name: 'No objects need confirming' })).toBeVisible();
	await expect(confirm).toHaveAttribute('aria-disabled', 'true');
});

test('signs in through local login before acquiring work', async ({ page }) => {
	await page.goto(`${workspace}&scenario=signedOut`);
	await page.getByRole('button', { name: 'Sign in as local administrator' }).click();
	await expect(page.getByText('Signed in as Scenario annotator')).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Box drawn by an annotator' })).toBeVisible();
});

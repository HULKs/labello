import { expect, test, type Page } from '@playwright/test';
import { navigateInApp, openWorkflow, openWorkflowForm, signIn } from './seed';
import { upgradedDataset } from './upgraded';

// Packages 32 and 34 against a real dataset on the v4 storage version: a
// pose's Not present answers persist (D09/D10), then the dataset's boxes are
// converted: one posed, one excluded, and the whole image submitted.

test.use({ viewport: { width: 1440, height: 900 } });

const canvas = (page: Page) => page.getByRole('application', { name: 'Annotation canvas' });
const row = (page: Page, name: string) =>
	page.getByTestId('point-list').locator('li').filter({ hasText: name });

async function blur(page: Page) {
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

/** Press Space once the primary decision is available, outside any control. */
async function decide(page: Page, name: RegExp) {
	const primary = page.getByRole('button', { name });
	await expect(primary).toHaveAttribute('aria-disabled', 'false');
	await blur(page);
	await page.keyboard.press('Space');
}

async function placeHead(page: Page) {
	await row(page, 'head').getByRole('button').first().click();
	await canvas(page).focus();
	await page.keyboard.press('Enter');
	await expect(row(page, 'head')).not.toContainText('Unanswered');
}

test('D09/D10: Not present on the first keypoint is stored and survives a reload', async ({
	page
}) => {
	await signIn(page);
	await openWorkflowForm(page, upgradedDataset);
	await openWorkflow(page, 'Robot pose', 'Overview');
	await expect(canvas(page).locator('img')).toBeVisible();
	await blur(page);
	await page.keyboard.press('n');
	await expect(row(page, 'left hand')).toContainText('Not present');
	await placeHead(page);
	await expect(page.getByTestId('save-status')).toHaveText('Saved to server');

	await page.reload();
	await page.getByRole('button', { name: /^Start/ }).click();
	// The reloaded tab is a new workspace; the old one still holds the image.
	await page.getByRole('button', { name: 'Take over' }).click();
	await page.getByRole('option', { name: /Robot 1/ }).click();
	await expect(row(page, 'left hand')).toContainText('Not present');
	await decide(page, /Confirm & next|Submit & next/);
	await expect(page.getByTestId('work-item')).toHaveCount(0);
});

test('boxes are converted: one posed, one excluded, then the image submitted', async ({ page }) => {
	await signIn(page);
	await navigateInApp(page, `/datasets/${upgradedDataset}/admin/automation`);
	const panel = page.getByTestId('conversion-panel');
	await expect(panel.getByLabel('Boxes from')).toHaveValue('robot-boxes');
	// The pose workflow holds the pose above, so the server refuses to fill it.
	await expect(panel.getByTestId('conversion-blockers')).toContainText(
		'already has work of its own'
	);
	await panel.getByLabel('Poses go to').selectOption({ label: 'A new workflow' });
	await panel.getByLabel('New workflow ID').fill('posed-robots');
	await expect(panel.getByTestId('conversion-summary')).toContainText('Left to pose 2');
	const start = panel.getByRole('button', { name: 'Start conversion' });
	await expect(start).toHaveAttribute('aria-disabled', 'false');
	await start.click();
	await expect(panel.getByRole('list', { name: 'Conversions' })).toContainText('Ready to pose', {
		timeout: 20_000
	});

	await openWorkflowForm(page, upgradedDataset);
	await openWorkflow(page, 'posed-robots');
	await expect(page.getByTestId('guide-panel')).toContainText('From Robot boxes, box version 1.');
	await expect(canvas(page).locator('img')).toBeVisible();
	await placeHead(page);
	await expect(page.locator('#decision-unavailable')).toHaveText('Answer 1 more point.');
	await page.keyboard.press('n');
	await decide(page, /Save object/);

	await expect(row(page, 'head')).toContainText('Unanswered');
	const exclude = page.getByRole('button', { name: 'Exclude object' });
	await expect(exclude).toHaveAttribute('aria-disabled', 'false');
	await exclude.click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Reason').selectOption({ label: 'Duplicate source object' });
	await dialog.getByRole('button', { name: 'Exclude object' }).click();
	await expect(page.getByTestId('work-item')).toHaveCount(0);

	await openWorkflow(page, 'posed-robots', 'Overview');
	await decide(page, /Submit image/);
	await expect(page.getByTestId('work-item')).toHaveCount(0);

	await navigateInApp(page, `/datasets/${upgradedDataset}/admin/automation`);
	const summary = page.getByTestId('conversion-summary');
	await page.getByLabel('Poses go to').selectOption({ label: 'posed-robots' });
	await expect(summary).toContainText('Already posed 1');
	await expect(summary).toContainText('Excluded 1');
	await expect(summary).toContainText('Left to pose 0');
});

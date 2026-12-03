import { expect, test } from '@playwright/test';
import type { WorkspaceHeader } from '#lib/api/contract.js';
import { ok, openWorkflow, openWorkflowForm, seedOneObject, signIn, uniqueDataset } from './seed';

test('workspace header shows the current holder and the server’s confirmed-item goals', async ({
	page
}) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await signIn(page);
	const datasetId = uniqueDataset('header');
	await seedOneObject(page, datasetId);
	await openWorkflowForm(page, datasetId);
	await openWorkflow(page);
	await expect(
		page.getByRole('application', { name: 'Annotation canvas' }).locator('img')
	).toBeVisible();
	const sample = (await ok(page, 'GET', '/datasets/' + datasetId + '/stats/me')) as WorkspaceHeader;
	const trigger = page.getByRole('button', { name: 'Presence: 1 active labeler' });
	await expect(trigger).toBeVisible({ timeout: 25_000 });
	await trigger.focus();
	await page.keyboard.press('Enter');
	const popover = page.getByRole('dialog', { name: 'Presence' });
	await expect(popover).toContainText('admin (you)');
	await expect(popover).toContainText('Playwright');
	await page.keyboard.press('Escape');
	await expect(trigger).toBeFocused();
	const badge = page.getByRole('button', { name: /day streak.*Open statistics/i });
	await expect(badge).toHaveAccessibleName(
		new RegExp(sample.confirmedAnnotationItems + '/' + sample.annotationGoal + ' annotation items')
	);
	await expect(badge).toHaveAccessibleName(
		new RegExp(sample.confirmedReviewItems + '/' + sample.reviewGoal + ' review items')
	);
	await expect(badge).toHaveAccessibleName(new RegExp(sample.serverDay + ' UTC'));
	await badge.click();
	await expect(page.getByRole('dialog', { name: /Statistics/ })).toBeVisible();
});

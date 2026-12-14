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
	const header = page.getByRole('banner');
	await header.getByRole('link', { name: 'Admin' }).focus();
	for (const name of [
		'Search actions',
		'Statistics',
		/day streak/,
		/^Presence:/,
		/^Activity:/,
		/^Connection:/,
		/^Account:/
	]) {
		await page.keyboard.press('Tab');
		await expect(header.getByRole('button', { name, exact: true })).toBeFocused();
	}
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

test('compact Automation keeps Presence on screen and keyboard-accessible beside a long dataset name', async ({
	page
}) => {
	await signIn(page);
	const datasetId = 'compact-automation';
	const name = 'Regional training and validation frames for both camera positions';
	await ok(page, 'POST', '/datasets', { json: { datasetId, name, adminUserId: 'admin' } });
	await page.goto('/datasets/' + datasetId + '/admin/automation');
	const header = page.getByRole('banner');
	const chip = header.getByTitle(name, { exact: true });
	const menu = header.getByRole('button', { name: 'Open navigation' });
	const presence = header.getByRole('button', { name: 'Presence: No active labelers' });
	await expect(presence).toBeVisible();
	await expect(chip).toHaveText(name);
	for (const [width, height] of [
		[644, 410],
		[320, 568],
		[320, 320]
	] as const) {
		await page.setViewportSize({ width, height });
		await expect
			.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
			.toBe(0);
		const cell = await presence.boundingBox();
		expect(cell!.x + cell!.width).toBeLessThanOrEqual(width);
		expect(await chip.locator('span').evaluate((span) => span.scrollWidth > span.clientWidth)).toBe(
			true
		);
		await menu.focus();
		for (
			let index = 0;
			index < 8 && !(await presence.evaluate((el) => el === document.activeElement));
			index++
		)
			await page.keyboard.press('Tab');
		await expect(presence).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(page.getByRole('dialog', { name: 'Presence' })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(presence).toBeFocused();
		expect(await page.evaluate(() => window.scrollX)).toBe(0);
	}
});

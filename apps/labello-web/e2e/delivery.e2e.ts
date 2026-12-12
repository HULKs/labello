import { expect, test, type Page } from '@playwright/test';
import { contentOverflow, viewports } from './viewports.js';

const exportButton = (page: Page) => page.getByRole('button', { name: 'Export', exact: true });
const summary = (page: Page) => page.getByTestId('export-summary');
const previewState = (page: Page) => page.getByTestId('export-preview-state');
const recent = (page: Page) => page.getByRole('list', { name: 'Recent exports' });
const notifications = (page: Page) => page.getByRole('list', { name: 'Notifications' });

async function openExports(page: Page, scenario = 'dataAdmin') {
	await page.goto(`/datasets/robots/admin/exports?scenario=${scenario}`);
	// Both workers can open Exports on a cold Vite shard. Allow for route startup.
	await expect(page.getByRole('heading', { level: 1, name: 'Exports' })).toBeVisible({
		timeout: 15_000
	});
	await expect(previewState(page)).toHaveText('Matches the options above.');
}

test.describe('exports', () => {
	test.use({ viewport: { width: 1440, height: 1000 } });

	test('previews every change live and exports with one action', async ({ page }) => {
		await openExports(page);
		const robot = page
			.getByRole('group', { name: 'Classes from Robot boxes' })
			.getByRole('checkbox', { name: 'Robot' });
		await expect(robot).toBeChecked();
		await expect(summary(page)).toContainText(/Images\s*14/);
		await expect(summary(page)).toContainText(/Left out\s*82/);
		await expect(page.getByTestId('export-omissions')).toContainText(/Not finished\s*82/);

		await page.getByRole('checkbox', { name: 'Test' }).uncheck();
		await expect(summary(page)).toContainText(/Images\s*13/);
		await expect(page.getByTestId('export-omissions')).toContainText(
			/In a split you didn’t choose\s*1/
		);

		await exportButton(page).click();
		await expect(notifications(page).getByText(/Export started/)).toBeVisible();
		const row = recent(page).getByRole('listitem').first();
		await expect(row).toContainText('Ready', { timeout: 15_000 });
		await expect(row).toContainText('13 images, 31 objects, 83 left out');
		await expect(
			row.getByRole('link', { name: 'Download export: 13 images, 31 objects, 83 left out' })
		).toHaveAttribute('href', /\/api\/datasets\/robots\/exports\/export-1\/download$/);
	});

	test('names what is missing instead of exporting', async ({ page }) => {
		await openExports(page);
		await page.getByRole('checkbox', { name: 'Robot', exact: true }).uncheck();
		await page.getByRole('checkbox', { name: 'Ball', exact: true }).uncheck();
		await expect(page.getByText('Choose at least one class.')).toBeVisible();
		await expect(exportButton(page)).toHaveAttribute('aria-disabled', 'true');
		await expect(exportButton(page)).toHaveAccessibleDescription(
			'Choose at least one class to export.'
		);
		// Pose offers only the skeleton workflow's classes.
		await page.getByRole('radio', { name: 'YOLO pose' }).click();
		await expect(page.getByRole('group', { name: 'Classes from Robot pose' })).toBeVisible();
		await expect(page.getByRole('group', { name: 'Classes from Robot boxes' })).toHaveCount(0);
		await expect(previewState(page)).toHaveText('Matches the options above.');
		await expect(exportButton(page)).not.toHaveAttribute('aria-disabled', 'true');
	});

	test('a blocker stops the export and says why', async ({ page }) => {
		await openExports(page, 'exportQuota');
		await expect(page.getByTestId('export-blockers')).toContainText(
			/would exceed the 2(\.0)? GB limit/
		);
		await expect(exportButton(page)).toHaveAccessibleDescription(
			'Resolve what stops the export first.'
		);
	});

	test('a moved dataset is previewed again silently when nothing changed', async ({ page }) => {
		await openExports(page, 'exportStale');
		await exportButton(page).click();
		await expect(notifications(page).getByText(/Export started/)).toBeVisible();
		await expect(page.getByText('The export changed')).toHaveCount(0);
	});

	test('a changed outcome shows the new preview and asks again', async ({ page }) => {
		await openExports(page, 'exportChanged');
		await expect(summary(page)).toContainText(/Images\s*14/);
		await exportButton(page).click();
		await expect(page.getByRole('heading', { name: 'The export changed' })).toBeVisible();
		await expect(summary(page)).toContainText(/Images\s*13/);
		await expect(recent(page).getByRole('listitem')).toHaveCount(2);
		await exportButton(page).click();
		await expect(notifications(page).getByText(/Export started/)).toBeVisible();
		await expect(recent(page).getByRole('listitem')).toHaveCount(3);
	});

	test('lists ready, expired and running exports; cancel stops the running one', async ({
		page
	}) => {
		await openExports(page);
		const rows = recent(page).getByRole('listitem');
		await expect(rows.filter({ hasText: 'Expired' })).toHaveCount(1);
		await expect(rows.filter({ hasText: 'Expired' }).getByRole('link')).toHaveCount(0);
		await exportButton(page).click();
		const cancel = page.getByRole('button', { name: 'Cancel export' });
		await expect(cancel).toBeVisible();
		await cancel.click();
		await expect(rows.first()).toContainText(/Cancell(ing|ed)/);
		await expect(rows.first()).toContainText('Cancelled');
	});

	test('details read omitted images page by page', async ({ page }) => {
		await openExports(page);
		const ready = recent(page).getByRole('listitem').filter({ hasText: 'Ready' });
		await ready.getByRole('button', { name: 'Details for export export-ready' }).click();
		const details = ready.getByTestId('export-details');
		await expect(details.getByRole('listitem')).toHaveCount(50);
		await details.getByRole('button', { name: 'Show more' }).click();
		await expect(details.getByRole('listitem')).toHaveCount(84);
		await expect(details.getByRole('button', { name: 'Show more' })).toHaveCount(0);
		await expect(details).toContainText('Left out: In a split you didn’t choose');
	});

	test('options are reachable by keyboard', async ({ page }) => {
		await openExports(page);
		await page.getByRole('radio', { name: 'YOLO detection' }).focus();
		await page.keyboard.press('ArrowRight');
		await expect(page.getByRole('radio', { name: 'YOLO pose' })).toBeChecked();
		await page.keyboard.press('Tab');
		await expect(page.getByRole('checkbox', { name: 'Robot', exact: true })).toBeFocused();
	});
});

test.describe('snapshots', () => {
	test.use({ viewport: { width: 1440, height: 1000 } });

	test('lists snapshots with downloads and creates one with a single action', async ({ page }) => {
		await page.goto('/datasets/robots/admin/snapshots?scenario=dataAdmin');
		await expect(page.getByRole('heading', { level: 1, name: 'Snapshots' })).toBeVisible();
		await expect(page.getByRole('heading', { name: 'Not included' })).toBeVisible();
		await expect(page.getByText('User keybindings')).toBeVisible();
		const table = page.getByRole('table', { name: 'Snapshots' });
		await expect(table.getByRole('row')).toHaveCount(3);
		await expect(
			table.getByRole('link', { name: 'Archive of the snapshot from 2 Nov 2026, 08:30 UTC' })
		).toHaveAttribute('href', '/api/datasets/robots/snapshots/snapshot-2026-11-02/archive');
		await expect(
			table.getByRole('link', { name: 'Manifest of the snapshot from 2 Nov 2026, 08:30 UTC' })
		).toHaveAttribute('href', '/api/datasets/robots/snapshots/snapshot-2026-11-02/manifest');

		await page.getByRole('button', { name: 'Create snapshot' }).click();
		await expect(notifications(page).getByText('Snapshot created.')).toBeVisible({
			timeout: 15_000
		});
		await expect(table.getByRole('row')).toHaveCount(4);
		await expect(page.getByRole('button', { name: 'Create snapshot' })).not.toHaveAttribute(
			'aria-disabled',
			'true'
		);
	});
});

for (const viewport of viewports) {
	test.describe(`delivery at ${viewport.name}`, () => {
		test.use({
			viewport: { width: viewport.width, height: viewport.height },
			deviceScaleFactor: viewport.deviceScaleFactor
		});

		test('exports and snapshots reflow without horizontal scrolling', async ({ page }) => {
			await openExports(page);
			await expect(recent(page).getByRole('listitem').first()).toBeVisible();
			expect(await page.evaluate(contentOverflow)).toBeLessThanOrEqual(0);
			await page.goto('/datasets/robots/admin/snapshots?scenario=dataAdmin');
			await expect(page.getByRole('table', { name: 'Snapshots' })).toBeVisible();
			expect(await page.evaluate(contentOverflow)).toBeLessThanOrEqual(0);
		});
	});
}

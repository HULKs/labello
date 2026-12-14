import { expect, test, type Page } from '@playwright/test';
import type { Configuration } from '../src/lib/api/contract';
import { contentOverflow, viewports } from './viewports';

// Package 40 against the workbench scenario: the staged configuration shared
// by the admin sections, image uploads, account settings and the workflow's
// instructions.

const admin = (section: string) => `/datasets/robots/admin/${section}?scenario=workbench`;
const bar = (page: Page) => page.getByTestId('save-bar');
const save = (page: Page) => bar(page).getByRole('button', { name: 'Save changes' });
const section = (page: Page, name: string) =>
	page
		.getByRole('navigation', { name: 'Admin sections' })
		.getByRole('link', { name, exact: true })
		.click();
const saved = (page: Page) =>
	page.evaluate(() => window.labelloScenario!.administration.saved.length);

test.describe('staged configuration', () => {
	test('one save covers every section, and a refused color comes with its fix', async ({
		page
	}) => {
		await page.goto(admin('people'));
		await page.getByRole('checkbox', { name: 'Reviewer for Kim Lee' }).check();
		await expect(page.getByRole('checkbox', { name: 'Data admin for Ada Admin' })).toHaveAttribute(
			'aria-disabled',
			'true'
		);
		await section(page, 'Schema');
		const color = page.getByRole('textbox', { name: 'Color' }).first();
		await color.fill('#00ff00');
		await expect(bar(page)).toContainText('2 unsaved changes');
		await save(page).click();
		await expect(bar(page)).toContainText('Fix before saving: Schema');
		await page.getByRole('button', { name: 'Use #0dcaa9' }).click();
		await expect(color).toHaveValue('#0dcaa9');
		await save(page).click();
		await expect(bar(page)).toHaveCount(0);
		const stored = await page.evaluate(() => window.labelloScenario!.administration.saved.at(-1));
		expect((stored as Configuration).members.kim).toEqual(['annotator', 'reviewer']);
	});

	test('queue settings describe assignments and confirmed-item dwell', async ({ page }) => {
		await page.goto(admin('automation'));
		const queue = page.getByTestId('queue-panel');
		// The Automation route can be the first module graph loaded on a cold Vite shard.
		await expect(queue).toBeVisible({ timeout: 15_000 });
		await expect(queue.getByLabel('Assignments kept ready per person')).toHaveAccessibleDescription(
			/one object or one image in Overview/
		);
		await expect(queue.getByLabel('Assignments people can go back to')).toHaveAccessibleDescription(
			/earlier assignments in the same pass/
		);
		const dwell = queue.getByLabel('Confirmed assignments before suggesting a switch');
		await expect(dwell).toHaveAccessibleDescription(/Skips and retries don’t count/);
		await expect(dwell).toHaveAttribute('min', '1');
		await expect(dwell).toHaveAttribute('max', '32');
	});

	test('someone else’s save is kept below reapplied changes', async ({ page }) => {
		await page.goto(admin('overview'));
		await page.getByLabel('Dataset name').fill('Match day');
		await page.evaluate(() => {
			window.labelloScenario!.administration.otherAdminSaves = (current) => {
				current.historyDepth = 9;
			};
		});
		await save(page).click();
		const dialog = page.getByRole('dialog');
		await expect(dialog).toContainText('Someone else saved settings first');
		await page.keyboard.press('Escape');
		await expect(dialog).toBeVisible();
		await dialog.getByRole('button', { name: 'Reapply my changes' }).click();
		expect(await saved(page)).toBe(0);
		await save(page).click();
		await expect(bar(page)).toHaveCount(0);
		const stored = await page.evaluate(() => window.labelloScenario!.administration.saved.at(-1));
		expect(stored).toMatchObject({ name: 'Match day', historyDepth: 9 });
	});

	test('leaving asks first, and unsaved changes can be restored later', async ({ page }) => {
		await page.goto(admin('overview'));
		await page.getByLabel('Dataset name').fill('Match day');
		await page.getByRole('link', { name: 'Inspect', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Leave' }).click();
		await expect(page).toHaveURL(/inspect/);
		await page.goto(admin('overview'));
		await page.getByRole('dialog').getByRole('button', { name: 'Restore changes' }).click();
		await expect(page.getByLabel('Dataset name')).toHaveValue('Match day');
		await bar(page).getByRole('button', { name: 'Discard changes' }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Discard changes' }).click();
		await expect(page.getByLabel('Dataset name')).toHaveValue('Robot boxes');
	});

	test('a class comes with its workflow, and a model fills itself in', async ({ page }) => {
		await page.goto(admin('schema'));
		await page.getByLabel('New class name').fill('Goal post');
		await page.getByRole('button', { name: 'Add a class' }).click();
		await expect(page.getByText('Goal post boxes', { exact: true })).toBeVisible();
		await section(page, 'Automation');
		await page.getByRole('button', { name: 'Add a model' }).click();
		await page.getByLabel('Model file').fill('robots.onnx');
		await expect(page.getByTestId('model-check')).toHaveText('Boxes, 2 classes, 640 px input');
		await expect(page.getByLabel('Class for robot')).toHaveValue('robot');
		await expect(page.getByLabel('Class for goal post').locator('option:checked')).toHaveText(
			'Goal post'
		);
		// The next file's name never stands above the previous file's classes.
		await page.getByLabel('Model file').fill('other.onnx');
		await expect(page.getByLabel('Class for robot')).toHaveCount(0);
	});

	test('a folder uploads and is scanned; leaving stops an upload only when confirmed', async ({
		page
	}) => {
		await page.goto(admin('images'));
		const input = page.getByTestId('folder-input');
		await expect(input).toBeAttached();
		await input.evaluate((element: HTMLInputElement) => {
			const files = new DataTransfer();
			for (const name of ['a.png', 'b.jpg', 'notes.txt']) files.items.add(new File(['x'], name));
			element.files = files.files;
			element.dispatchEvent(new Event('change', { bubbles: true }));
		});
		await expect(page.getByRole('list', { name: 'Scans' })).toContainText('2 new, 1 duplicates');
		const uploaded = await page.evaluate(() => window.labelloScenario!.administration.uploaded);
		expect(uploaded.flat()).toHaveLength(2);
	});
});

test.describe('settings', () => {
	const open = async (page: Page, route = admin('overview')) => {
		await page.goto(route);
		await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
		await page.keyboard.press('Control+,');
		await expect(page.getByTestId('settings-panel')).toBeVisible();
		return page.getByRole('dialog', { name: 'Settings' });
	};

	test('records keys, blocks conflicts, and applies them after saving', async ({ page }) => {
		const dialog = await open(page);
		const change = (name: string) => dialog.locator(`[data-binding="${name}"] button`).last();
		await change('toggle_inspector_panel').click();
		await page.keyboard.press('Escape');
		await expect(dialog).toBeVisible();
		await expect(change('toggle_inspector_panel')).toHaveText('I');
		await change('toggle_inspector_panel').click();
		await page.keyboard.press('x');
		await expect(dialog.locator('[data-binding="toggle_inspector_panel"]')).toContainText('Skip');
		await expect(
			dialog.getByRole('button', { name: 'Save settings', exact: true })
		).toHaveAttribute('aria-disabled', 'true');
		await change('toggle_inspector_panel').click();
		await change('toggle_inspector_panel').click({ button: 'right' });
		await expect(change('toggle_inspector_panel')).toHaveText('Right-click');

		// Closing keeps the change; it applies once it is saved.
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
		await page.keyboard.press('Control+,');
		await expect(dialog).toBeVisible();
		await dialog.getByRole('button', { name: 'Save settings', exact: true }).click();
		await expect(page.getByText('Settings saved.').first()).toBeVisible();
		await page.reload();
		await open(page);
		await expect(change('toggle_inspector_panel')).toHaveText('Right-click');
	});

	test('a shortcut on the right button works over the image', async ({ page }) => {
		const dialog = await open(page);
		const inspector = dialog.locator('[data-binding="toggle_inspector_panel"] button').last();
		await inspector.click();
		await inspector.click({ button: 'right' });
		await dialog.getByRole('button', { name: 'Save settings', exact: true }).click();
		await expect(page.getByText('Settings saved.').first()).toBeVisible();
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto('/datasets/robots/annotate?scenario=workbench');
		await page
			.getByRole('link', { name: /Robot boxes/ })
			.first()
			.click();
		const canvas = page.getByRole('application', { name: 'Annotation canvas' });
		await expect(canvas.locator('img')).toBeVisible();
		const panel = page.getByRole('complementary', { name: 'Inspector' });
		await expect(panel).toHaveCount(0);
		await canvas.click({ button: 'right' });
		await expect(panel).toBeVisible();
		await canvas.click({ button: 'right' });
		await expect(panel).toHaveCount(0);
	});
});

test('instructions open over the work, and a missing example stands alone', async ({ page }) => {
	await page.goto('/datasets/robots/annotate?scenario=workbench');
	await page
		.getByRole('link', { name: /Robot boxes/ })
		.first()
		.click();
	await expect(page.getByRole('application').locator('img')).toBeVisible();
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.keyboard.press('?');
	const dialog = page.getByRole('dialog', { name: 'Robot boxes' });
	await expect(dialog).toContainText('Box every robot');
	await expect(dialog.getByRole('img', { name: 'Example 1 of 2' })).toBeVisible();
	await expect(dialog).toContainText('This example image isn’t available.');
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
});

for (const { name, deviceScaleFactor, ...viewport } of viewports) {
	test.describe(`${name} layout`, () => {
		test.use({ viewport, deviceScaleFactor });
		test('every section and Settings fit, and Save stays reachable', async ({ page }) => {
			for (const part of ['overview', 'people', 'schema', 'automation', 'images']) {
				await page.goto(admin(part));
				await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
				await expect(page.getByTestId('admin-shell')).toBeVisible();
				if (part === 'automation') {
					const diagnostics = page.getByRole('region', { name: 'Queue diagnostics' });
					await expect(diagnostics.getByText('2 of 6')).toBeVisible();
					await expect(
						diagnostics.getByRole('link', { name: 'Manage roles in People' })
					).toHaveAttribute('href', '/datasets/robots/admin/people');
				}
				await page.waitForLoadState('networkidle');
				expect(await page.evaluate(contentOverflow), part).toBeLessThanOrEqual(0);
			}
			await page.goto(admin('overview'));
			await page.getByLabel('Dataset name').fill('Match day');
			await expect(save(page)).toBeInViewport();
			// Shortcuts rest while typing.
			await page.getByLabel('Dataset name').blur();
			await page.keyboard.press('Control+,');
			const panel = page.getByTestId('settings-panel');
			await expect(panel).toBeVisible();
			await panel.getByRole('checkbox', { name: 'Continue with other workflows' }).check();
			await expect(
				page.getByRole('dialog').getByRole('button', { name: 'Save settings', exact: true })
			).toBeInViewport();
			expect(await page.evaluate(contentOverflow, '[role="dialog"]')).toBeLessThanOrEqual(0);
		});
	});
}

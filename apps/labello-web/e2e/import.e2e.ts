import { expect, test, type Page } from '@playwright/test';
import { yoloFolder } from './folders.js';
import { contentOverflow, viewports } from './viewports.js';

const panel = (page: Page) => page.getByTestId('import-panel');
const notifications = (page: Page) => page.getByRole('list', { name: 'Notifications' });
const importButton = (page: Page) => page.getByRole('button', { name: 'Import dataset' });

async function startImport(page: Page, scenario: string, folder: string) {
	await page.goto(`/datasets/new?scenario=${scenario}`);
	await expect(page.getByRole('heading', { level: 1, name: 'New dataset' })).toBeVisible();
	await page.getByTestId('folder-input').setInputFiles(folder);
	await expect(page).toHaveURL(/\/imports\/import-1$/);
	await expect(panel(page).getByText('All files uploaded.')).toBeVisible({ timeout: 15_000 });
}

/** Settles the one finding the YOLO folder has: two frames without labels. */
async function resolveFinding(page: Page) {
	const findings = page.getByTestId('findings');
	await expect(findings).toContainText('2 images have no matching label file');
	await findings
		.getByRole('combobox', { name: 'What to do: Yolo missing labels' })
		.selectOption('incomplete');
	await findings.getByRole('checkbox', { name: 'I understand what happens to these.' }).check();
}

test.describe('new dataset', () => {
	test.use({ viewport: { width: 1440, height: 1000 } });

	test('opens an authorized server root or creates an empty dataset', async ({ page }) => {
		await page.goto('/datasets?scenario=dataAdmin');
		await page.getByRole('link', { name: 'New dataset' }).click();
		const sources = page.getByRole('radiogroup', { name: 'Start from' });
		await expect(sources.getByRole('radio', { name: 'Empty' })).toBeEnabled();
		await expect(sources.getByRole('radio', { name: 'Import from folder' })).toBeChecked();
		const location = page.getByRole('radiogroup', { name: 'Folder' });
		await location.getByRole('radio', { name: 'On the server' }).click();
		await expect(page.getByLabel('Import root')).toHaveValue('training');
		await page.getByRole('button', { name: 'Open folder' }).click();
		await expect(page).toHaveURL(/imports\/import-1$/);
		await page.goto('/datasets/new?scenario=dataAdmin');
		await sources.getByRole('radio', { name: 'Empty' }).click();
		await page.getByRole('textbox', { name: 'Name' }).fill('Empty season');
		await expect(page.getByRole('textbox', { name: 'ID' })).toHaveValue('empty-season');
		await page.getByRole('button', { name: 'Create dataset' }).click();
		await expect(page).toHaveURL(/datasets\/empty-season/);
	});

	test('copies a schema with an ID that follows the name, and retries a moved source silently', async ({
		page
	}) => {
		await page.goto('/datasets/new?scenario=importConflicts');
		await page.getByRole('radio', { name: 'Copy schema from…' }).click();
		const create = page.getByRole('button', { name: 'Create dataset' });
		await expect(create).toHaveAttribute('aria-disabled', 'true');
		await page
			.getByRole('combobox', { name: 'Copy classes and workflows from' })
			.selectOption('robots');
		await expect(page.getByText('2 classes · 3 workflows')).toBeVisible();
		await page.getByRole('textbox', { name: 'Name' }).fill('Robot boxes 2027');
		await expect(page.getByRole('textbox', { name: 'ID' })).toHaveValue('robot-boxes-2027');
		await create.click();
		// The source moved once without changing its schema: no question, just the dataset.
		await expect(page).toHaveURL(/\/datasets\/robot-boxes-2027/);
		await expect(notifications(page).getByText('Robot boxes 2027 created.')).toBeVisible();
	});

	test('says when the copy ID is taken', async ({ page }) => {
		await page.goto('/datasets/new?scenario=dataAdmin');
		await page.getByRole('radio', { name: 'Copy schema from…' }).click();
		await page
			.getByRole('combobox', { name: 'Copy classes and workflows from' })
			.selectOption('robots');
		await page.getByRole('textbox', { name: 'Name' }).fill('Robots');
		await page.getByRole('textbox', { name: 'ID' }).fill('robots');
		await page.getByRole('button', { name: 'Create dataset' }).click();
		await expect(page.getByRole('textbox', { name: 'ID' })).toHaveAccessibleDescription(
			/Another dataset or import already uses this ID/
		);
		await expect(page).toHaveURL(/\/datasets\/new/);
	});
});

test.describe('import from a folder', () => {
	test.use({ viewport: { width: 1440, height: 1000 } });

	test('uploads, detects and fills the form, then imports with one action', async ({
		page
	}, info) => {
		await startImport(page, 'dataAdmin', yoloFolder(info.outputPath('folders')));
		const view = panel(page);
		await expect(view.getByText('4 images, 4 label files, 1 descriptor')).toBeVisible();
		await expect(view.getByText('1 hidden file is left out.')).toBeVisible();
		await expect(view.getByRole('textbox', { name: 'Name' })).toHaveValue('Pitch frames');
		await expect(view.getByRole('textbox', { name: 'ID' })).toHaveValue('pitch-frames');
		await expect(view.getByRole('checkbox', { name: 'train' })).toBeChecked();
		await expect(view.getByRole('checkbox', { name: 'val' })).toBeChecked();
		await expect(view.getByRole('textbox', { name: 'Where the labels come from' })).toHaveValue(
			'Browser folder “pitch_frames”'
		);

		// Import names what is missing until the settings make sense.
		await expect(importButton(page)).toHaveAttribute('aria-disabled', 'true');
		await view.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
		await expect(view.getByTestId('check-state')).toHaveText('Checked against the uploaded files.');
		await expect(view.getByRole('table', { name: 'Class mapping' })).toBeVisible();
		await expect(view.getByRole('textbox', { name: 'Class name for 0' })).toHaveValue('Robot');
		await expect(importButton(page)).toHaveAccessibleDescription(
			'Resolve the findings above to import.'
		);

		await resolveFinding(page);
		await expect(view.getByTestId('summary')).toContainText(/Images\s*10/);
		await view.getByRole('checkbox', { name: 'Import 1' }).uncheck();
		await expect(view.getByTestId('summary')).toContainText(/Objects\s*18/);
		const consent = view.getByRole('checkbox', { name: 'I understand what happens to these.' });
		await expect(consent).not.toBeChecked();
		await expect(importButton(page)).toHaveAttribute('aria-disabled', 'true');
		await consent.check();
		await expect(importButton(page)).not.toHaveAttribute('aria-disabled', 'true');
		await importButton(page).click();
		await expect(page).toHaveURL(/\/datasets\/pitch-frames/);
		await expect(notifications(page).getByText('Pitch frames created.')).toBeVisible();
	});

	test('a taken ID is shown on the field, and final labels need every object', async ({
		page
	}, info) => {
		await startImport(page, 'dataAdmin', yoloFolder(info.outputPath('folders')));
		const view = panel(page);
		await view.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
		await view.getByRole('textbox', { name: 'ID' }).fill('robots');
		await expect(view.getByRole('textbox', { name: 'ID' })).toHaveAccessibleDescription(
			/Another dataset or import already uses this ID/
		);
		await view.getByRole('textbox', { name: 'ID' }).fill('robots-2');
		await expect(view.getByTestId('check-state')).toHaveText('Checked against the uploaded files.');

		await view.getByRole('radio', { name: 'Final ground truth' }).click();
		await expect(importButton(page)).toHaveAccessibleDescription(
			'Fix the highlighted fields to import.'
		);
		await view.getByRole('checkbox', { name: /Every object of these classes/ }).check();
		await expect(view.getByTestId('check-state')).toHaveText('Checked against the uploaded files.');
	});

	test('moved revisions re-check silently and import without asking', async ({ page }, info) => {
		await startImport(page, 'importConflicts', yoloFolder(info.outputPath('folders')));
		const view = panel(page);
		await view.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
		await resolveFinding(page);
		await expect(view.getByTestId('check-state')).toHaveText('Checked against the uploaded files.');
		await importButton(page).click();
		await expect(page).toHaveURL(/\/datasets\/pitch-frames/);
		await expect(page.getByText('The import changed')).toHaveCount(0);
	});

	test('a changed outcome at Import asks again instead of importing', async ({ page }, info) => {
		await startImport(page, 'importChanged', yoloFolder(info.outputPath('folders')));
		const view = panel(page);
		await view.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
		await resolveFinding(page);
		await expect(view.getByTestId('summary')).toContainText(/Images\s*10/);
		await importButton(page).click();
		await expect(view.getByText('The import changed')).toBeVisible();
		await expect(view.getByTestId('summary')).toContainText(/Images\s*9/);
		await expect(page).toHaveURL(/\/imports\/import-1$/);
		await importButton(page).click();
		await expect(page).toHaveURL(/\/datasets\/pitch-frames/);
	});

	test('Import waits for the upload and check before resolving findings', async ({
		page
	}, info) => {
		await page.goto('/datasets/new?scenario=dataAdmin');
		// Detection enables Import only after upload. Hold both phases so a fast
		// dry run cannot replace the waiting message before the assertion.
		const folder = page.getByTestId('folder-input');
		await expect(folder).toBeAttached();
		const gate = await page.evaluateHandle(() => {
			const send = window.fetch.bind(window);
			const upload = Promise.withResolvers<void>();
			const check = Promise.withResolvers<void>();
			window.fetch = async (input, init) => {
				if (input instanceof Request) {
					const path = new URL(input.url).pathname;
					if (path.endsWith('/chunks')) await upload.promise;
					if (path.endsWith('/dry-run')) await check.promise;
				}
				return send(input, init);
			};
			return { upload: upload.resolve, check: check.resolve };
		});
		await folder.setInputFiles(yoloFolder(info.outputPath('f'), 'p'));
		await expect(page).toHaveURL(/\/imports\/import-1$/);
		const view = panel(page);
		await view.getByRole('textbox', { name: 'Name' }).fill('Pitch frames');
		await view.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
		await expect(view.getByRole('progressbar')).toBeVisible();
		await expect(view.getByText('Import waits for the upload.', { exact: true })).toBeVisible();
		await gate.evaluate((gate) => gate.upload());
		await importButton(page).click();
		await expect(
			view.getByText('Import starts when the upload and the check finish.')
		).toBeVisible();
		await gate.evaluate((gate) => gate.check());
		// The finding blocks it once checked: the wait ends and says why.
		await expect(importButton(page)).toHaveAccessibleDescription(
			'Resolve the findings above to import.',
			{ timeout: 15_000 }
		);
		await resolveFinding(page);
		await importButton(page).click();
		await expect(page).toHaveURL(/\/datasets\/pitch-frames/);
	});

	test('a stalled upload stops and says so', async ({ page }, info) => {
		await page.goto('/datasets/new?scenario=importStalled');
		await page.getByTestId('folder-input').setInputFiles(yoloFolder(info.outputPath('folders')));
		await expect(panel(page).getByRole('alert')).toHaveText(
			'The server accepted no bytes for a chunk, so the upload stopped instead of repeating it.'
		);
		await expect(panel(page).getByRole('button', { name: 'Choose another folder' })).toBeVisible();
	});

	test('cancel waits for the server, then offers a new start', async ({ page }, info) => {
		await startImport(page, 'dataAdmin', yoloFolder(info.outputPath('folders')));
		await page.getByRole('button', { name: 'Cancel import' }).click();
		await expect(panel(page).getByRole('heading', { name: 'Import cancelled' })).toBeVisible();
		await expect(panel(page).getByRole('link', { name: 'New dataset' }).last()).toBeVisible();
	});

	test('after a reload the folder is chosen again and the upload resumes', async ({
		page
	}, info) => {
		const folder = yoloFolder(info.outputPath('folders'));
		await startImport(page, 'dataAdmin', folder);
		await page.reload();
		const view = panel(page);
		await expect(view.getByRole('heading', { name: 'Choose the folder again' })).toBeVisible();
		await view.getByTestId('folder-input').setInputFiles(folder);
		await expect(view.getByText('All files uploaded.')).toBeVisible();
		await expect(view.getByRole('textbox', { name: 'Name' })).toHaveValue('Pitch frames');
	});

	test('a folder that changed since the upload starts over with the same name', async ({
		page
	}, info) => {
		const folder = yoloFolder(info.outputPath('folders'));
		await startImport(page, 'dataAdmin', folder);
		await panel(page).getByRole('textbox', { name: 'Name' }).fill('Field frames');
		await page.reload();
		await panel(page)
			.getByTestId('folder-input')
			.setInputFiles(yoloFolder(info.outputPath('other'), 'pitch_frames', 2));
		// The uploaded import is kept until the user decides.
		await expect(panel(page).getByRole('alert')).toContainText(
			'isn’t the one this import uploaded'
		);
		await page.getByRole('button', { name: 'Start over with this folder' }).click();
		await expect(page).toHaveURL(/\/imports\/import-2$/);
		await expect(panel(page).getByText('All files uploaded.')).toBeVisible();
		await expect(panel(page).getByText('2 images, 2 label files, 1 descriptor')).toBeVisible();
	});

	test('a folder named like a dataset uploads, and its ID is corrected on the field', async ({
		page
	}, info) => {
		await startImport(page, 'dataAdmin', yoloFolder(info.outputPath('folders'), 'robots'));
		const view = panel(page);
		await view.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
		const id = view.getByRole('textbox', { name: 'ID' });
		await expect(id).toHaveValue('robots');
		await expect(id).toHaveAccessibleDescription(/already uses this ID/);
		await view.getByRole('textbox', { name: 'Name' }).fill('Robots 2027');
		await expect(id).toHaveValue('robots-2027');
		await expect(view.getByTestId('check-state')).toHaveText('Checked against the uploaded files.');
	});

	test('consent does not carry over to another consequence', async ({ page }, info) => {
		await startImport(page, 'dataAdmin', yoloFolder(info.outputPath('folders')));
		const view = panel(page);
		await view.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
		await resolveFinding(page);
		await expect(importButton(page)).not.toHaveAttribute('aria-disabled', 'true');
		await view
			.getByRole('combobox', { name: 'What to do: Yolo missing labels' })
			.selectOption('missing_is_background');
		const consent = view.getByRole('checkbox', { name: 'I understand what happens to these.' });
		await expect(consent).not.toBeChecked();
		await expect(importButton(page)).toHaveAccessibleDescription(
			'Resolve the findings above to import.'
		);
		await consent.check();
		await expect(importButton(page)).not.toHaveAttribute('aria-disabled', 'true');
	});

	test('a refused class name is shown on its row, and class choices survive a reload', async ({
		page
	}, info) => {
		await startImport(page, 'dataAdmin', yoloFolder(info.outputPath('folders')));
		const view = panel(page);
		await view.getByRole('checkbox', { name: /These labels are ground truth/ }).check();
		const name = view.getByRole('textbox', { name: 'Class name for 0' });
		await name.fill('');
		await name.blur();
		await expect(name).toHaveAccessibleDescription('Enter a class name.');
		await expect(view.getByTestId('check-state')).toHaveText('The server refused a setting.');
		await name.fill('Player');
		await name.blur();
		await view.getByText('Labels and workflows for Player').click();
		await view.getByRole('combobox', { name: 'Keypoints' }).selectOption('guide');
		const points = view.getByRole('textbox', { name: 'Keypoint names' });
		await points.fill('head, foot');
		await points.blur();
		await view.getByRole('checkbox', { name: /Every object of these classes/ }).check();
		await view.getByRole('combobox', { name: 'Imported labels' }).selectOption('final');
		await expect(view.getByTestId('check-state')).toHaveText('Checked against the uploaded files.');
		await page.reload();
		await view.getByText('Labels and workflows for Player').click();
		await expect(points).toHaveValue('head, foot');
		await expect(view.getByRole('combobox', { name: 'Imported labels' })).toHaveValue('final');
	});

	test('an unknown import says so', async ({ page }) => {
		await page.goto('/imports/nope?scenario=dataAdmin');
		await expect(
			panel(page).getByRole('heading', { name: 'This import doesn’t exist' })
		).toBeVisible();
	});

	test('the form is reachable by keyboard in order', async ({ page }, info) => {
		await startImport(page, 'dataAdmin', yoloFolder(info.outputPath('folders')));
		const name = panel(page).getByRole('textbox', { name: 'Name' });
		await name.focus();
		await page.keyboard.press('Tab');
		await expect(panel(page).getByRole('textbox', { name: 'ID' })).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(panel(page).getByRole('checkbox', { name: 'train' })).toBeFocused();
		await page.keyboard.press('Space');
		await expect(panel(page).getByRole('checkbox', { name: 'train' })).not.toBeChecked();
	});
});

for (const viewport of viewports) {
	test.describe(`import at ${viewport.name}`, () => {
		test.use({
			viewport: { width: viewport.width, height: viewport.height },
			deviceScaleFactor: viewport.deviceScaleFactor
		});

		test('the panel reflows without horizontal scrolling', async ({ page }, info) => {
			await startImport(page, 'dataAdmin', yoloFolder(info.outputPath('folders')));
			await panel(page)
				.getByRole('checkbox', { name: /These labels are ground truth/ })
				.check();
			await expect(panel(page).getByTestId('findings')).toBeVisible();
			expect(
				await page.evaluate(contentOverflow, '[data-testid="import-panel"]')
			).toBeLessThanOrEqual(0);
			await page.goto('/datasets/new?scenario=dataAdmin');
			await page.getByRole('radio', { name: 'Copy schema from…' }).click();
			expect(await page.evaluate(contentOverflow)).toBeLessThanOrEqual(0);
		});
	});
}

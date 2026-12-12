import { openWorkInspector } from './work';
import { expect, test, type Page } from '@playwright/test';
import { contentOverflow, viewports } from './viewports';

// Package 34 against the workbench scenario: the conversion panel (live count,
// inline blockers, one Start, stale revisions, cancel), then the annotator's
// four distinct decisions and the reviewer's correction of an exclusion.

const automation = '/datasets/robots/admin/automation?scenario=workbench';

interface Command {
	intent: { kind: string; [key: string]: unknown };
}
const commands = (page: Page): Promise<Command[]> =>
	page.evaluate(() => (window.labelloScenario?.workbench.commands() ?? []) as unknown as Command[]);
const canvas = (page: Page) => page.getByRole('application', { name: 'Annotation canvas' });
const blur = (page: Page) =>
	page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

async function openConversionPanel(page: Page) {
	await page.goto(automation);
	const panel = page.getByTestId('conversion-panel');
	// A shard can start here with a cold Vite server. Wait for the route to
	// mount before starting the preview and interaction assertions.
	await expect(panel).toBeVisible({ timeout: 15_000 });
	return panel;
}

async function open(page: Page, route: string, link: string) {
	await page.goto(`/datasets/robots/${route}?scenario=workbench`);
	await page.getByRole('link', { name: link }).click();
	await expect(canvas(page).locator('img')).toBeVisible();
}

/** Place a named point with the keyboard: select it in the list, then move it. */
async function place(page: Page, name: string) {
	await page
		.getByTestId('point-list')
		.locator('li')
		.filter({ hasText: name })
		.getByRole('button')
		.first()
		.click();
	await canvas(page).focus();
	await page.keyboard.press('Enter');
}

test.describe('conversion panel', () => {
	test('fills in the workflows, names what blocks it, and starts into a new workflow', async ({
		page
	}) => {
		const panel = await openConversionPanel(page);
		await expect(panel.getByLabel('Boxes from')).toHaveValue('robot-boxes');
		await expect(panel.getByLabel('Poses go to')).toHaveValue('robot-pose');
		await expect(panel.getByTestId('conversion-blockers')).toContainText(
			'The pose workflow already has work of its own. Choose a new workflow instead.'
		);
		const start = panel.getByRole('button', { name: 'Start conversion' });
		await expect(start).toHaveAttribute('aria-disabled', 'true');
		await expect(start).toHaveAccessibleDescription('Resolve what’s listed above.');

		await panel.getByLabel('Poses go to').selectOption({ label: 'A new workflow' });
		await expect(panel.getByLabel('New workflow ID')).toHaveValue('robot-boxes-poses');
		await panel.getByLabel('New workflow ID').fill('robot-pose');
		await expect(panel.getByText('A workflow with this ID exists.')).toBeVisible();
		await panel.getByLabel('New workflow ID').fill('robot-poses');
		await expect(panel.getByTestId('conversion-summary')).toContainText('Left to pose 210');

		// The boxes changed but the count did not: the start goes through unnoticed.
		await page.evaluate(() => {
			window.labelloScenario!.administration.staleNext = 'same';
		});
		await expect(start).toHaveAttribute('aria-disabled', 'false');
		await start.click();
		const runs = panel.getByRole('list', { name: 'Conversions' });
		await expect(runs).toContainText('38 of 96 images prepared');
		await runs.getByRole('button', { name: 'Cancel conversion' }).click();
		await expect(runs).toContainText('Canceled');
		await expect(runs).toContainText('finished poses count');
		await expect(panel.getByText(/dry run|preflight|revision/i)).toHaveCount(0);
	});

	test('shows the new count when the boxes changed', async ({ page }) => {
		const panel = await openConversionPanel(page);
		await panel.getByLabel('Poses go to').selectOption({ label: 'A new workflow' });
		const start = panel.getByRole('button', { name: 'Start conversion' });
		await expect(start).toHaveAttribute('aria-disabled', 'false');
		await page.evaluate(() => {
			window.labelloScenario!.administration.staleNext = 'different';
		});
		await start.click();
		await expect(panel.getByRole('heading', { name: 'The boxes changed' })).toBeVisible();
		await expect(panel.getByTestId('conversion-summary')).toContainText('Left to pose 214');
		await expect(panel.getByRole('list', { name: 'Conversions' })).toHaveCount(0);
	});

	test('a start without an answer stays open until the server answers for it', async ({ page }) => {
		const panel = await openConversionPanel(page);
		await panel.getByLabel('Poses go to').selectOption({ label: 'A new workflow' });
		const start = panel.getByRole('button', { name: 'Start conversion' });
		const id = panel.getByLabel('New workflow ID');
		const first = await id.inputValue();
		await expect(start).toHaveAttribute('aria-disabled', 'false');
		await page.evaluate(() => {
			window.labelloScenario!.administration.loseNext = 'sent';
		});
		await start.click();
		const alert = panel.getByRole('alert');
		await expect(alert).toContainText(`to ${first} may have started`);
		await expect(panel.getByText('Nothing changed')).toHaveCount(0);

		// Starting another conversion says nothing about that one.
		await id.fill('other-poses');
		await expect(start).toHaveAttribute('aria-disabled', 'false');
		await start.click();
		await expect(page.getByText('Conversion started.', { exact: true }).first()).toBeVisible();
		await expect(alert).toContainText(`to ${first} may have started`);

		await panel.getByRole('button', { name: 'Send again' }).click();
		await expect(alert).toHaveCount(0);
		const started = await page.evaluate(() =>
			window.labelloScenario!.administration.started.map((body) => body.task.destinationTask)
		);
		expect(started).toEqual([first, 'other-poses']);
	});
});

test.describe('converting in the workspace', () => {
	test.use({ viewport: { width: 1440, height: 900 } });

	async function openGuide(page: Page) {
		await open(page, 'annotate', 'Robot pose, Objects');
		await openWorkInspector(page);
		// The queue starts with an ordinary pose; skip it to reach the boxes.
		await expect(page.getByRole('button', { name: /Skip/ })).toHaveAttribute(
			'aria-disabled',
			'false'
		);
		await blur(page);
		await page.keyboard.press('x');
		await expect(page.getByTestId('guide-panel')).toBeVisible();
	}

	test('a blank pose opens on its dashed source box and Refocus keeps the guide after placement', async ({
		page
	}) => {
		await openGuide(page);
		const view = canvas(page);
		const guide = view.locator('[data-role="guide"] [data-mark="outline"]');
		await expect(guide).toBeVisible();
		await expect(guide).toHaveAttribute('stroke-dasharray', /\d/);
		await expect(guide).toBeInViewport({ ratio: 1 });
		const zoom = await view.getAttribute('data-zoom');
		expect(Number(zoom)).toBeGreaterThan(1);
		const bounds = await guide.boundingBox();
		await view.focus();
		await page.keyboard.press('0');
		await expect(view).toHaveAttribute('data-zoom', '1');
		await page.keyboard.press('r');
		await expect(view).toHaveAttribute('data-zoom', zoom!);
		await page.keyboard.press('-');
		const manualZoom = await view.getAttribute('data-zoom');
		expect(Number(manualZoom)).toBeLessThan(Number(zoom));
		await page.keyboard.press('Enter');
		await expect(view.locator('[data-mark="point"]').first()).toBeVisible();
		await expect(guide).toBeVisible();
		await expect(view).toHaveAttribute('data-zoom', manualZoom!);
		await page.keyboard.press('r');
		await expect.poll(() => guide.boundingBox()).toEqual(bounds);
	});

	test('Delete clears the active conversion point and leaves its source box intact', async ({
		page
	}) => {
		await openGuide(page);
		await place(page, 'head');
		const head = page.getByTestId('point-list').locator('[data-slot-index="1"]');
		await head.getByRole('button').first().click();
		await canvas(page).focus();
		await page.keyboard.press('Delete');
		await expect(head).toHaveAttribute('data-slot-state', 'unanswered');
		await expect(canvas(page).locator('[data-role="guide"] [data-mark="outline"]')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Delete pose' })).toHaveCount(0);
		await expect(page.locator('#decision-unavailable')).toHaveText('Place at least one point.');
		await page.keyboard.press('Control+z');
		await expect(head).toHaveAttribute('data-slot-state', 'positioned');
	});

	test('Save object, Skip for now and Exclude object stay distinct', async ({ page }) => {
		await openGuide(page);
		await expect(page.getByTestId('guide-panel')).toContainText('From Robot boxes, box version 1.');
		const save = page.getByRole('button', { name: /Save object/ });
		// An empty pose is no answer.
		await expect(save).toHaveAttribute('aria-disabled', 'true');
		await expect(page.locator('#decision-unavailable')).toHaveText('Place at least one point.');

		// Skipping records no exclusion and keeps the box in the queue.
		await page.getByRole('button', { name: /Skip for now/ }).click();
		await expect(page.getByTestId('guide-panel')).toContainText('The box changed after');
		await page.getByRole('button', { name: 'Exclude object' }).click();
		const dialog = page.getByRole('dialog', { name: 'Exclude this object?' });
		const confirm = dialog.getByRole('button', { name: 'Exclude object' });
		await expect(confirm).toHaveAttribute('aria-disabled', 'true');
		await dialog.getByLabel('Reason').selectOption({ label: 'Other' });
		await expect(confirm).toHaveAttribute('aria-disabled', 'true');
		await dialog.getByLabel('Note').fill('A reflection in the glass.');
		await confirm.click();
		await expect(dialog).toHaveCount(0);
		await expect
			.poll(async () => (await commands(page)).map((command) => command.intent.kind))
			.toContain('resolveGuide');
		const sent = await commands(page);
		expect(sent.find((command) => command.intent.kind === 'resolveGuide')?.intent).toEqual({
			kind: 'resolveGuide',
			disposition: { kind: 'exclude', reason: 'other', note: 'A reflection in the glass.' },
			reconcileVersion: 2
		});
		expect(sent.filter((command) => command.intent.kind === 'skip')).toHaveLength(2);
	});

	test('Submit image is the whole-image decision', async ({ page }) => {
		await open(page, 'annotate', 'Robot pose, Overview');
		await expect(page.getByRole('button', { name: /Submit image/ })).toHaveAttribute(
			'aria-disabled',
			'false'
		);
	});

	test('a reviewer changes the reason, or places the missing pose', async ({ page }) => {
		await open(page, 'review', 'Robot pose, Objects');
		await openWorkInspector(page);
		const list = page.getByTestId('disposition-list');
		await expect(list).toContainText('Excluded: Too few visible features');
		await expect(list).toContainText('Only an arm shows.');
		await list.getByRole('button', { name: 'Source box 1: Change reason' }).click();
		const dialog = page.getByRole('dialog');
		await expect(dialog.getByLabel('Reason')).toHaveValue('insufficientVisibleFeatures');
		await dialog.getByLabel('Reason').selectOption({ label: 'Object not present' });
		await dialog.getByRole('button', { name: 'Exclude object' }).click();
		await expect(page.getByTestId('change-list')).toContainText('Excluded: Object not present');
		await expect(page.getByRole('button', { name: /Submit correction/ })).toBeVisible();

		await list.getByRole('button', { name: 'Source box 1: Keep as submitted' }).click();
		await expect(page.getByRole('button', { name: /Approve/ })).toBeVisible();

		await page.getByRole('option', { name: /Robot 1/ }).click();
		await place(page, 'head');
		await expect(list).toContainText('Skeleton proposed');
		const submit = page.getByRole('button', { name: /Submit correction/ });
		await expect(submit).toHaveAccessibleDescription(/Answer 4 more points\./);
		for (let left = 4; left > 0; left -= 1) await page.keyboard.press('n');
		await expect(submit).toHaveAttribute('aria-disabled', 'false');
		await blur(page);
		await page.keyboard.press('Space');
		await expect
			.poll(async () => (await commands(page)).map((command) => command.intent.kind))
			.toContain('submitCorrection');
		const sent = (await commands(page)).find((entry) => entry.intent.kind === 'submitCorrection');
		expect(sent?.intent).toMatchObject({
			changes: [
				{
					kind: 'disposition',
					objectGroupId: 'group-10',
					expectedVersion: 2,
					replacement: { kind: 'skeleton' }
				}
			]
		});
	});
});

for (const viewport of viewports) {
	test.describe(`viewport ${viewport.name}`, () => {
		test.use({
			viewport: { width: viewport.width, height: viewport.height },
			deviceScaleFactor: viewport.deviceScaleFactor
		});
		test('the conversion panel fits', async ({ page }, testInfo) => {
			const panel = await openConversionPanel(page);
			await expect(panel.getByTestId('conversion-blockers')).toBeVisible();
			expect(
				await page.evaluate(contentOverflow, '[data-testid="conversion-panel"]')
			).toBeLessThanOrEqual(0);
			await testInfo.attach(`${viewport.name}-conversion`, {
				body: await page.screenshot({ fullPage: true }),
				contentType: 'image/png'
			});
		});
	});
}

import { openWorkInspector } from './work';
import { expectBoxLeft } from './box';
import { expect, test, type Page } from '@playwright/test';

// Package 33 against the workbench scenario on the production review route:
// approval by keyboard, a correction with its comment and change list, the
// Proposed / Original / Overlay comparison (O), the context a reviewer reads
// (effective decision, inspection returns, self-review exception), the
// comment budget, and the viewport matrix.

const review = '/datasets/robots/review';

interface Command {
	intent: { kind: string; [key: string]: unknown };
}

function commands(page: Page): Promise<Command[]> {
	return page.evaluate(
		() => (window.labelloScenario?.workbench.commands() ?? []) as unknown as Command[]
	);
}

const canvas = (page: Page) => page.getByRole('application', { name: 'Annotation canvas' });
const primary = (page: Page, name: string) => page.getByRole('button', { name, exact: false });

async function open(page: Page, link: string) {
	await page.goto(`${review}?scenario=workbench`);
	await page.getByRole('link', { name: link }).click();
	await expect(page.getByTestId('work-item')).toBeVisible();
	await expect(canvas(page).locator('img')).toBeVisible();
}

async function blur(page: Page) {
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

/** Move the first box right by 20 px with the keyboard. */
async function correct(page: Page) {
	await page.getByRole('option', { name: /Robot 1/ }).click();
	await canvas(page).focus();
	await page.keyboard.press('Shift+ArrowRight');
	await page.keyboard.press('Shift+ArrowRight');
	await expectBoxLeft(page, 420);
	await expect(page.getByTestId('geometry-fields')).toHaveCount(0);
}

test.describe('desktop', () => {
	test.use({ viewport: { width: 1440, height: 900 } });

	test('a reviewer reads why the image is back and what stays in force, then approves with Y', async ({
		page
	}) => {
		await open(page, 'Robot boxes, Overview');
		await openWorkInspector(page);
		const panel = page.getByTestId('review-panel');
		await expect(panel.getByTestId('effective-decision')).toHaveText(
			'The last review approved this submission. That stays in force until you approve or submit a correction.'
		);
		const returned = panel.getByRole('region', { name: 'Returned from Inspect' });
		await expect(returned).toContainText('The left robot’s box cuts off its arm.');
		await expect(returned).toContainText('inspector, 2026-01-02 09:30 UTC');
		// Nothing changed yet: the comment waits for a correction, approval sends none.
		await expect(page.getByLabel('Comment for the annotator')).toBeDisabled();
		await expect(panel.getByTestId('change-list')).toContainText('No changes');
		await expect(page.getByText('You’re reviewing your own work')).toHaveCount(0);

		const approve = primary(page, 'Approve');
		await expect(approve).toHaveAttribute('aria-disabled', 'false');
		await blur(page);
		await page.keyboard.press('y');
		await expect(
			page.getByRole('heading', { name: 'This workflow is done for now' })
		).toBeVisible();
		const strip = page.getByRole('region', { name: 'Workflow suggestion' });
		await expect(strip.getByRole('status')).toContainText('Robot pose · Keypoints');
		await expect(strip).toContainText('last workflow needed to finish an image');
		await expect(strip).not.toContainText(/\d|review after labeling/i);
		expect((await commands(page)).map((command) => command.intent.kind)).toEqual([
			'approveUnchanged'
		]);
	});

	test('a correction lists its change, compares with O, keeps undo and sends the comment', async ({
		page
	}) => {
		await open(page, 'Robot boxes, Overview');
		await openWorkInspector(page);
		await correct(page);
		const changes = page.getByTestId('change-list');
		await expect(changes).toContainText('Edited');
		await expect(changes).toContainText('Left 400 → 420 px');
		const submit = primary(page, 'Submit correction');
		await expect(submit).toBeVisible();
		await expect(submit).toHaveAccessibleDescription(
			/Submit your corrections to this image and open the next image\./
		);

		// O shows the submission read-only; the editing canvas is inert under it.
		const compare = page.getByRole('radiogroup', { name: /Compare/ });
		await expect(compare.getByRole('radio', { name: 'Proposed' })).toBeChecked();
		await page.keyboard.press('o');
		await expect(compare.getByRole('radio', { name: 'Original' })).toBeChecked();
		await expect(page.getByTestId('comparison')).toBeVisible();
		const compared = page.getByRole('application', { name: 'Review comparison' });
		await expect(compared).toBeVisible();
		await expect(canvas(page).locator('xpath=ancestor::*[@inert]')).toHaveCount(1);
		// The comparison itself is not inert: it takes focus and pans.
		await expect(compared.locator('xpath=ancestor-or-self::*[@inert]')).toHaveCount(0);
		await compared.focus();
		await expect(compared).toBeFocused();
		await page.keyboard.press('+');
		const picture = compared.locator('img');
		const before = await picture.boundingBox();
		const middle = (await compared.boundingBox())!;
		await page.mouse.move(middle.x + middle.width / 2, middle.y + middle.height / 2);
		await page.mouse.down({ button: 'middle' });
		await page.mouse.move(middle.x + middle.width / 2 + 60, middle.y + middle.height / 2, {
			steps: 3
		});
		await page.mouse.up({ button: 'middle' });
		expect((await picture.boundingBox())!.x).not.toBe(before!.x);
		await compare.getByRole('radio', { name: 'Overlay' }).click();
		await expect(page.getByRole('application', { name: 'Review comparison' })).toBeVisible();
		await page.keyboard.press('o');
		await expect(compare.getByRole('radio', { name: 'Original' })).toBeChecked();
		await page.keyboard.press('o');
		await expect(compare.getByRole('radio', { name: 'Overlay' })).toBeChecked();
		await compare.getByRole('radio', { name: 'Proposed' }).click();
		await expect(page.getByTestId('comparison')).toHaveCount(0);

		// The editor survived the comparison: its undo history (one grouped nudge) is intact.
		await canvas(page).focus();
		await page.keyboard.press('Control+z');
		await expectBoxLeft(page, 400);
		await page.keyboard.press('Control+Shift+z');
		await expectBoxLeft(page, 420);

		const comment = page.getByLabel('Comment for the annotator');
		await expect(comment).toBeEnabled();
		await comment.fill('Include the raised arm.');
		await expect(page.getByTestId('save-status')).toHaveText('Saved to server');
		await expect(submit).toHaveAttribute('aria-disabled', 'false');
		await blur(page);
		await page.keyboard.press('Space');
		await expect(
			page.getByRole('heading', { name: 'This workflow is done for now' })
		).toBeVisible();
		const sent = (await commands(page)).find(
			(command) => command.intent.kind === 'submitCorrection'
		);
		expect(sent?.intent).toMatchObject({
			comment: 'Include the raised arm.',
			changes: [{ kind: 'annotation', change: { kind: 'edit', annotationId: 'robot-8' } }]
		});
		// Saved drafts carried the comment too, so a reload recovers it.
		const saved = (await commands(page)).filter(
			(command) => command.intent.kind === 'saveReviewDraft'
		);
		expect(saved.at(-1)?.intent).toMatchObject({ comment: 'Include the raised arm.' });
	});

	test('a comment over 2,000 bytes blocks the correction with the reason beside it', async ({
		page
	}) => {
		await open(page, 'Robot boxes, Overview');
		await openWorkInspector(page);
		await correct(page);
		const comment = page.getByLabel('Comment for the annotator');
		// 667 × 3 bytes: under 2,000 characters, over 2,000 bytes.
		await comment.fill('€'.repeat(667));
		await expect(comment).toHaveAttribute('aria-invalid', 'true');
		await expect(comment).toHaveAccessibleDescription(
			/Shorten the comment to 2,000 bytes or fewer\./
		);
		const submit = primary(page, 'Submit correction');
		await expect(submit).toHaveAttribute('aria-disabled', 'true');
		await expect(page.locator('#decision-unavailable')).toHaveText(
			'Shorten the comment to 2,000 bytes or fewer.'
		);
		await comment.fill('€'.repeat(666));
		await expect(submit).toHaveAttribute('aria-disabled', 'false');
	});

	test('an empty review pass suggests the same workflow’s other pass', async ({ page }) => {
		await open(page, 'Robot pose, Overview');
		const approve = primary(page, 'Approve');
		await expect(approve).toHaveAttribute('aria-disabled', 'false');
		await approve.click();
		const strip = page.getByRole('region', { name: 'Workflow suggestion' });
		await expect(strip.getByRole('status')).toContainText('Robot pose · Keypoints · Objects');
		await expect(strip).not.toContainText(/\d|review after labeling/i);
		await strip.getByRole('button', { name: 'Switch to Robot pose, Objects' }).click();
		await expect(page).toHaveURL(/workflow=robot-pose$/);
		await expect(page.getByTestId('work-item')).toHaveAttribute('data-image', 'frame-10');
	});

	test('the self-review exception is stated before the decision', async ({ page }) => {
		await open(page, 'Robot pose, Overview');
		const note = page.getByRole('note').filter({ hasText: 'You’re reviewing your own work' });
		await expect(note).toBeInViewport();
		await openWorkInspector(page);
		await expect(note).toContainText('your decision counts as its review');
		await expect(page.getByTestId('review-submitter')).toContainText('Submitted by scenario-admin');
		await expect(page.getByTestId('point-list')).toBeVisible();
		await expect(primary(page, 'Approve')).toHaveAttribute('aria-disabled', 'false');
	});

	test('N on a pose marks points, and a refused mark never submits the correction', async ({
		page
	}) => {
		await open(page, 'Robot pose, Overview');
		await openWorkInspector(page);
		await expect(primary(page, 'Approve')).toHaveAttribute('aria-disabled', 'false');
		await page.getByRole('option', { name: /Robot 1/ }).click();
		const row = (name: string) =>
			page.getByTestId('point-list').locator('li').filter({ hasText: name });
		await row('left hand').getByRole('button').first().click();
		await canvas(page).focus();
		await page.keyboard.press('Shift+ArrowRight');
		// Make a correction, then press N on a required point, which refuses it.
		await row('head').getByRole('button').first().click();
		await canvas(page).focus();
		await page.keyboard.press('Shift+ArrowRight');
		await expect(primary(page, 'Submit correction')).toHaveAttribute('aria-disabled', 'false');
		await page.keyboard.press('n');
		await page.waitForTimeout(300);
		const kinds = (await commands(page)).map((command) => command.intent.kind);
		expect(kinds).not.toContain('submitCorrection');
		await expect(primary(page, 'Submit correction')).toBeVisible();
	});

	test('Delete respects the active point, the comment field and read-only comparison', async ({
		page
	}) => {
		await open(page, 'Robot pose, Overview');
		await openWorkInspector(page);
		const pose = page.getByRole('option', { name: /Robot 1/ });
		await pose.click();
		const left = page.getByTestId('point-list').locator('[data-slot-index="0"]');
		await left.getByRole('button').first().click();
		await canvas(page).focus();
		await page.keyboard.press('Delete');
		await page.keyboard.press('Delete');
		await expect(left).toHaveAttribute('data-slot-state', 'unanswered');
		await expect(primary(page, 'Submit correction')).toHaveAttribute('aria-disabled', 'true');
		await page.keyboard.press('Control+z');
		await expect(left).toHaveAttribute('data-slot-state', 'absent');
		await page.keyboard.press('.');
		await page.keyboard.press('ArrowRight');
		const comment = page.getByLabel('Comment for the annotator');
		await comment.fill('Check');
		await page.keyboard.press('Home');
		await page.keyboard.press('Delete');
		await expect(comment).toHaveValue('heck');
		await canvas(page).focus();
		await page.keyboard.press('o');
		const comparison = page.getByRole('application', { name: 'Review comparison' });
		await comparison.focus();
		await page.keyboard.press('Delete');
		await page.keyboard.press('h');
		await expect(page.getByTestId('point-list')).toHaveCount(0);
		await page.keyboard.press('o');
		const head = page.getByTestId('point-list').locator('[data-slot-index="1"]');
		await expect(head).toHaveAttribute('data-slot-state', 'positioned');
		await page.getByRole('button', { name: 'Delete pose' }).click();
		await expect(pose).toHaveCount(0);
		await expect(page.getByTestId('change-list')).toContainText('Removed');
		await canvas(page).focus();
		await page.keyboard.press('Control+z');
		await expect(pose).toBeVisible();
		await expect(comment).toHaveValue('heck');
	});

	test('Reset drops the correction and Approve returns', async ({ page }) => {
		await open(page, 'Robot boxes, Overview');
		await openWorkInspector(page);
		await correct(page);
		await expect(primary(page, 'Submit correction')).toBeVisible();
		await page.getByRole('button', { name: 'Reset' }).click();
		await expectBoxLeft(page, 400);
		await expect(primary(page, 'Approve')).toBeVisible();
		await expect(page.getByLabel('Comment for the annotator')).toBeDisabled();
	});
});

const matrix = [
	{ name: 'ipad', width: 820, height: 1180, deviceScaleFactor: 2 },
	{ name: 'phone', width: 390, height: 844, deviceScaleFactor: 3 },
	{ name: 'zoom200', width: 644, height: 410, deviceScaleFactor: 2 },
	{ name: 'phone320', width: 320, height: 568, deviceScaleFactor: 2 },
	{ name: 'short320', width: 320, height: 320, deviceScaleFactor: 2 }
];

for (const viewport of matrix) {
	test.describe(`viewport ${viewport.name}`, () => {
		test.use({
			viewport: { width: viewport.width, height: viewport.height },
			deviceScaleFactor: viewport.deviceScaleFactor
		});

		test('review fits, and the comparison is one key or one button away', async ({
			page
		}, testInfo) => {
			await open(page, 'Robot boxes, Overview');
			const approve = primary(page, 'Approve');
			await expect(approve).toBeInViewport();
			const workspace = page.getByTestId('work-workspace');
			expect(
				await workspace.evaluate(
					(node) => node.getBoundingClientRect().right - document.documentElement.clientWidth
				)
			).toBeLessThanOrEqual(0);
			expect(await workspace.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
			// Small screens use one toggle in place of the comparison modes.
			await expect(page.getByRole('radiogroup', { name: /Compare/ })).toHaveCount(0);
			await blur(page);
			await page.keyboard.press('o');
			await expect(page.getByTestId('comparison')).toBeVisible();
			await testInfo.attach(`${viewport.name}-review-original`, {
				body: await page.screenshot(),
				contentType: 'image/png'
			});
			const toggle = page.getByRole('button', { name: 'Show original' });
			await expect(toggle).toHaveAttribute('aria-pressed', 'true');
			await toggle.click();
			await expect(page.getByTestId('comparison')).toHaveCount(0);
		});
	});
}

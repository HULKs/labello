import { openWorkInspector } from '../work';
import { expect, test, type Page } from '@playwright/test';
import type { AnnotationCommand } from '../../src/lib/api/contract';
import { navigateInApp, openWorkflow, openWorkflowForm, signIn, ok, send } from './seed';
import { roundTripConvertedPoses } from './pose-round-trip';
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

async function saveCompletedPose(page: Page) {
	const receipt = page.waitForResponse((response) => {
		if (!response.url().endsWith('/api/work/command')) return false;
		const { intent } = response.request().postDataJSON() as AnnotationCommand;
		return (
			intent.kind === 'saveDraft' &&
			intent.draft.kind === 'overview' &&
			intent.draft.changes.some(
				(change) =>
					change.kind !== 'remove' &&
					change.geometry.kind === 'pose' &&
					change.geometry.slots.every((slot) => slot.state !== 'unanswered')
			)
		);
	});
	await placeHead(page);
	expect(await (await receipt).json()).toMatchObject({ outcome: 'committed' });
	await expect(page.getByTestId('save-status')).toHaveText('Saved to server');
}

test('D09/D10: Not present on the first keypoint is stored and survives a reload', async ({
	page
}) => {
	await signIn(page);
	await openWorkflowForm(page, upgradedDataset);
	await openWorkflow(page, 'Robot pose', 'Overview');
	await expect(canvas(page).locator('img')).toBeVisible();
	await openWorkInspector(page);
	await expect(page.getByTestId('work-inspector')).toContainText('No poses on this image yet.');
	await expect(canvas(page)).toHaveAccessibleDescription(/^No poses\./);
	await blur(page);
	await page.keyboard.press('n');
	await expect(row(page, 'left hand')).toContainText('Not present');
	await saveCompletedPose(page);
	await expect(canvas(page)).toHaveAccessibleDescription(/^1 pose\./);
	await expect(page.getByTestId('pose-list').getByRole('option')).toHaveCount(1);

	await page.reload();
	await page.getByRole('button', { name: /^Start/ }).click();
	// The reloaded tab is a new workspace; the old one still holds the image.
	await page.getByRole('button', { name: 'Take over' }).click();
	await openWorkInspector(page);
	await page.getByRole('option', { name: /Robot 1/ }).click();
	await expect(row(page, 'left hand')).toContainText('Not present');
	await decide(page, /Confirm & next|Submit & next/);
	await expect(page.getByTestId('work-item')).toHaveCount(0);
	// This workflow now contains human work. Conversion must preserve it.
	await navigateInApp(page, `/datasets/${upgradedDataset}/admin/automation`);
	const panel = page.getByTestId('conversion-panel');
	await panel.getByLabel('Poses go to').selectOption('robot-pose');
	await expect(panel.getByTestId('conversion-blockers')).toContainText(
		'already has work of its own'
	);
});

test('converted boxes are reviewed, corrected in Overview and round-trip through YOLO pose', async ({
	page
}, info) => {
	// This journey covers conversion, annotation, correction, export and reimport.
	test.slow();
	await signIn(page);
	await navigateInApp(page, `/datasets/${upgradedDataset}/admin/automation`);
	const panel = page.getByTestId('conversion-panel');
	await expect(panel.getByLabel('Boxes from')).toHaveValue('robot-boxes');
	await panel.getByLabel('Poses go to').selectOption({ label: 'A new workflow' });
	await panel.getByLabel('New workflow ID').fill('posed-robots');
	await expect(panel.getByTestId('conversion-summary')).toContainText('Left to pose 2');
	await expect(panel.getByRole('complementary')).toContainText('Robot boxes (robot-boxes)');
	await expect(panel.getByRole('complementary')).toContainText('Robot pose (robot-pose)');
	const start = panel.getByRole('button', { name: 'Start conversion' });
	await expect(start).toHaveAttribute('aria-disabled', 'false');
	await start.click();
	await expect(panel.getByRole('list', { name: 'Conversions' })).toContainText('Ready to pose', {
		timeout: 20_000
	});

	await openWorkflowForm(page, upgradedDataset);
	const secondLease = page.waitForResponse(async (response) => {
		if (
			!response.url().endsWith('/api/work/acquire') ||
			!(response.request().postDataJSON() as { prefetch?: boolean }).prefetch
		)
			return false;
		return ((await response.json()) as { outcome: string }).outcome === 'claimed';
	});
	await openWorkflow(page, 'posed-robots');
	await secondLease;
	await openWorkInspector(page);
	const progress = page.getByRole('region', { name: 'Image conversion' });
	await expect(progress).toContainText('0 of 2 guides resolved');
	await expect(page.getByTestId('guide-panel')).toContainText('From Robot boxes, box version 1.');
	await expect(canvas(page).locator('img')).toBeVisible();
	const sourceBox = canvas(page).locator('[data-role="guide"] [data-mark="outline"]');
	await expect(sourceBox).toBeInViewport({ ratio: 1 });
	await expect
		.poll(async () => Number(await canvas(page).getAttribute('data-zoom')))
		.toBeGreaterThan(1);
	await placeHead(page);
	await expect(sourceBox).toBeVisible();
	await expect(page.locator('#decision-unavailable')).toHaveText('Answer 1 more point.');
	await page.keyboard.press('n');
	// The next guide opens on the same canvas: it is never unmounted between items.
	await canvas(page).evaluate((element) => element.setAttribute('data-continuity', 'kept'));
	await decide(page, /Save object/);

	await expect(row(page, 'head')).toContainText('Unanswered');
	await expect(progress).toContainText('1 of 2 guides resolved');
	await expect(canvas(page)).toHaveAttribute('data-continuity', 'kept');
	await expect(sourceBox).toBeInViewport({ ratio: 1 });
	const exclude = page.getByRole('button', { name: 'Exclude object' });
	await expect(exclude).toHaveAttribute('aria-disabled', 'false');
	await exclude.click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('Reason').selectOption({ label: 'Duplicate source object' });
	await dialog.getByRole('button', { name: 'Exclude object' }).click();
	await expect(page.getByTestId('work-item')).toHaveCount(0);

	await openWorkflow(page, 'posed-robots', 'Overview');
	await expect(progress).toContainText('2 of 2 guides resolved');
	await expect(progress).toContainText('1 posed · 1 excluded');
	await expect(page.getByTestId('work-inspector')).toContainText('1 pose shown for reference.');
	await expect(canvas(page)).toHaveAccessibleDescription(/^1 pose shown for reference\./);
	await decide(page, /Submit image/);
	await expect(page.getByTestId('work-item')).toHaveCount(0);

	await navigateInApp(page, `/datasets/${upgradedDataset}/admin/automation`);
	const summary = page.getByTestId('conversion-summary');
	await page.getByLabel('Poses go to').selectOption({ label: 'posed-robots' });
	await expect(summary).toContainText('Already posed 1');
	await expect(summary).toContainText('Excluded 1');
	await expect(summary).toContainText('Left to pose 0');
	const history = panel.getByRole('list', { name: 'Conversions' }).getByRole('listitem').first();
	await expect(history).toContainText('Copied from');
	await expect(history.locator('time')).toBeVisible();
	await navigateInApp(page, `/datasets/${upgradedDataset}/review`);
	await openWorkflow(page, 'posed-robots', 'Objects');
	// Approve each object before reviewing the complete image.
	for (let index = 0; index < 2; index++) {
		await decide(page, /^Approve/);
	}
	await openWorkflow(page, 'posed-robots', 'Overview');
	await openWorkInspector(page);
	await progress.getByRole('button', { name: 'Pose source box 2' }).click();
	await placeHead(page);
	const corrected = page
		.getByTestId('disposition-list')
		.getByRole('listitem')
		.filter({ hasText: 'Skeleton proposed' });
	await expect(corrected).toContainText('Source box 2');
	// Give the replacement a visible optional point so the archive preserves two distinct poses.
	await row(page, 'left hand').getByRole('button').first().click();
	await canvas(page).focus();
	await page.keyboard.press('Enter');
	const command = page.waitForResponse(
		(r) =>
			r.url().endsWith('/api/work/command') &&
			(r.request().postDataJSON() as { intent: { kind: string } }).intent.kind ===
				'submitCorrection'
	);
	await decide(page, /Submit correction/);
	expect(await (await command).json()).toMatchObject({
		outcome: 'reviewed',
		requiredNextPass: 'objects'
	});
	await openWorkflow(page, 'posed-robots', 'Objects');
	const reviewedObject = page.waitForResponse(
		(response) =>
			response.url().endsWith('/api/work/command') &&
			(response.request().postDataJSON() as AnnotationCommand).intent.kind === 'approveUnchanged'
	);
	await decide(page, /^Approve/);
	expect(await (await reviewedObject).json()).toMatchObject({ outcome: 'reviewed' });
	await expect(page.getByTestId('work-item')).toHaveCount(0);
	await openWorkflow(page, 'posed-robots', 'Overview');
	await decide(page, /^Approve/);
	await expect(page.getByTestId('work-item')).toHaveCount(0);
	await roundTripConvertedPoses(page, upgradedDataset, info.outputPath());
});

test('v4 pins a newly configured pose workflow and rejects changes to its saved layout', async ({
	page
}) => {
	await signIn(page);
	const path = `/datasets/${upgradedDataset}/configuration`;
	const config = (await ok(page, 'GET', path)) as {
		tasks: Array<{
			taskId: string;
			name: string;
			skeleton?: { keypoints: Array<{ name: string }> };
		}>;
	};
	const pose = structuredClone(config.tasks.find((t) => t.taskId === 'robot-pose')!);
	pose.taskId = 'configured-pose';
	pose.name = 'Configured pose';
	config.tasks.push(pose);
	const saved = (await ok(page, 'PUT', path, { json: config })) as typeof config;
	await openWorkflowForm(page, upgradedDataset);
	await openWorkflow(page, 'Configured pose', 'Overview');
	await openWorkInspector(page);
	await expect(canvas(page).locator('img')).toBeVisible();
	await blur(page);
	await page.keyboard.press('n');
	await saveCompletedPose(page);
	for (const remove of [false, true]) {
		const changed = structuredClone(saved);
		const index = changed.tasks.findIndex((t) => t.taskId === pose.taskId);
		if (remove) changed.tasks.splice(index, 1);
		else changed.tasks[index]!.skeleton!.keypoints.reverse();
		const result = await send(page, 'PUT', path, { json: changed });
		expect(result.status).toBe(400);
		expect(result.body).toMatchObject({
			fieldErrors: expect.arrayContaining([expect.objectContaining({ code: 'pinnedTemplate' })])
		});
	}
});

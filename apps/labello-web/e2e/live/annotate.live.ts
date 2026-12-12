import { openWorkInspector } from '../work';
import { expectBoxLeft } from '../box';
import { expect, test, type Page } from '@playwright/test';
import { ok, openWorkflow, openWorkflowForm, seedOneObject, signIn, uniqueDataset } from './seed';

// Package 32 journeys against a disposable real server: the box editor on the
// production annotation route saves its draft and confirms through the work
// coordinator; a pose's Not present answer on a schema v3 dataset stays on the
// device with an inline upgrade notice (D10).

test.use({ viewport: { width: 1440, height: 900 } });

const canvas = (page: Page) => page.getByRole('application', { name: 'Annotation canvas' });
const saveStatus = (page: Page) => page.getByTestId('save-status');

/** Add a pose workflow whose first keypoint is optional to the seeded dataset. */
async function addPoseWorkflow(page: Page, datasetId: string) {
	const metadata = (await ok(page, 'GET', `/datasets/${datasetId}/admin`)) as {
		tasks: unknown[];
		labelClasses: unknown[];
	};
	await ok(page, 'PUT', `/datasets/${datasetId}/admin`, {
		json: {
			...metadata,
			tasks: [
				...metadata.tasks,
				{
					taskId: 'skeleton:ball',
					name: 'Ball pose',
					annotationType: 'skeleton',
					classIds: ['ball'],
					instructions: { title: 'Mark the ball', exampleText: '', exampleImages: [] },
					skeleton: {
						keypoints: [
							{ name: 'left_edge', required: false },
							{ name: 'centre', required: true },
							{ name: 'right_edge', required: false }
						],
						edges: [
							{ from: 'left_edge', to: 'centre' },
							{ from: 'centre', to: 'right_edge' }
						],
						allowHidden: true,
						allowAbsent: true
					},
					review: { workflow: 'none', allowReviewerCorrections: false },
					prelabelConfigIds: [],
					enabled: true
				}
			]
		}
	});
}

test('moves a real box with the keyboard, saves it as a draft and confirms it', async ({
	page
}) => {
	await signIn(page);
	const datasetId = uniqueDataset('e2e-annotate');
	await seedOneObject(page, datasetId);
	await openWorkflowForm(page, datasetId);
	await openWorkflow(page);

	await expectBoxLeft(page, 400);
	await canvas(page).focus();
	await page.keyboard.press('Shift+ArrowRight');
	await expectBoxLeft(page, 410);
	await expect(saveStatus(page)).toHaveText('Saved to server');

	const confirmed = page.waitForResponse(
		(response) =>
			response.url().endsWith('/api/work/command') &&
			(response.request().postDataJSON() as { intent: { kind: string } }).intent.kind === 'confirm'
	);
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.keyboard.press('Space');
	const answer = await confirmed;
	expect(answer.status()).toBe(200);
	const intent = (answer.request().postDataJSON() as { intent: { changes: unknown[] } }).intent;
	expect(intent.changes).toMatchObject([
		{ kind: 'edit', annotationId: 'ann_e2e', geometry: { kind: 'box', x: 410 / 1600 } }
	]);
	await expect(page.getByRole('heading', { name: 'No objects need confirming' })).toBeVisible();
	const suggestion = page.getByRole('region', { name: 'Workflow suggestion' });
	await expect(suggestion.getByRole('status')).toContainText(
		'Ball boxes · Bounding boxes · Overview'
	);
	await suggestion.getByRole('button', { name: 'Switch to Ball boxes, Overview' }).click();
	await expect(page).toHaveURL(/pass=overview/);
	await expect(page.getByRole('button', { name: /Submit & next/ })).toHaveAttribute(
		'aria-disabled',
		'false'
	);
});

test('an exhausted workflow suggests keypoints while boxes still need review', async ({ page }) => {
	await signIn(page);
	const datasetId = uniqueDataset('e2e-suggestion');
	await seedOneObject(page, datasetId);
	await addPoseWorkflow(page, datasetId);
	await openWorkflowForm(page, datasetId);
	await openWorkflow(page);
	await page.getByRole('button', { name: 'Confirm & next' }).click();
	await expect(page.getByRole('heading', { name: 'No objects need confirming' })).toBeVisible();
	await openWorkflow(page, 'Ball boxes', 'Overview');
	await page.getByRole('button', { name: 'Submit & next' }).click();
	const strip = page.getByRole('region', { name: 'Workflow suggestion' });
	await expect(strip.getByRole('status')).toContainText('Ball pose · Keypoints');
	await expect(strip.getByRole('status')).toContainText('closest to completion');
	await expect(strip).not.toContainText(/\d|review after labeling/i);
	await strip.getByRole('button', { name: 'Switch to Ball pose' }).press('Enter');
	await expect(canvas(page).locator('img')).toBeVisible();
});

test('D10 on a schema v3 dataset: Not present is kept on this device and the upgrade need is said inline', async ({
	page
}) => {
	// The server stores explicit absences only on upgraded (v4) datasets; the
	// D09 reload journey with server persistence runs against MSW in annotate.e2e.ts.
	await signIn(page);
	const datasetId = uniqueDataset('e2e-pose');
	await seedOneObject(page, datasetId);
	await addPoseWorkflow(page, datasetId);
	await openWorkflowForm(page, datasetId);
	await openWorkflow(page, 'Ball pose', 'Overview');
	await expect(page.getByRole('button', { name: 'Confirm no objects' })).toBeVisible();
	await expect(canvas(page).locator('img')).toBeVisible();
	await canvas(page).focus();
	const blocked = page.waitForResponse(
		(response) =>
			response.url().endsWith('/api/work/command') &&
			(response.request().postDataJSON() as { intent: { kind: string } }).intent.kind ===
				'saveDraft'
	);
	await page.keyboard.press('n');
	await openWorkInspector(page);
	const points = page.getByTestId('point-list');
	const row = (name: string) => points.locator('li').filter({ hasText: name });
	await expect(row('left edge')).toContainText('Not present');
	expect(await (await blocked).json()).toEqual({
		outcome: 'blocked',
		reason: 'requiresUpgradedDataset'
	});
	await expect(saveStatus(page)).toHaveText('Saved on this device');
	await expect(
		page.getByText('The server can’t store this change until the dataset is upgraded.', {
			exact: false
		})
	).toBeVisible();
	await expect(row('left edge')).toContainText('Not present');
});

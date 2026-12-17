import { openWorkInspector } from '../work';
import { expectBoxLeft } from '../box';
import { expect, test, type Page } from '@playwright/test';
import { seedBox, seedDataset } from './data-seed';
import { ok, openWorkflow, openWorkflowForm, seedOneObject, signIn, uniqueDataset } from './seed';

// Package 32 journeys against a disposable real server: the box editor on the
// production annotation route saves its draft and confirms through the work
// coordinator. Schema v3 must prevent new Not present answers before editing.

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

test('the same workflow suggestion stays mounted while advancing to another image', async ({
	page
}) => {
	await signIn(page);
	const id = uniqueDataset('steady-suggestion');
	// Leave more images for Overview so the server keeps recommending it.
	const images = await seedDataset(page, id, 9);
	for (const image of images.slice(0, 4)) await seedBox(page, id, image, 'box');
	const path = `/datasets/${id}/configuration`;
	const config = (await ok(page, 'GET', path)) as Record<string, unknown>;
	await ok(page, 'PUT', path, { json: { ...config, switchDwell: 1, preloadQueueSize: 1 } });
	await openWorkflowForm(page, id);
	await openWorkflow(page);
	const confirm = page.getByRole('button', { name: 'Confirm & next' });
	await confirm.click();
	const suggestion = page.getByRole('region', { name: 'Workflow suggestion' });
	const message = suggestion.getByRole('status');
	await expect(message).toContainText('Switching now could help finish images sooner.');
	const stay = suggestion.getByRole('button', { name: 'Stay here' });
	const change = suggestion.getByRole('button', { name: 'Switch to Ball boxes, Overview' });
	const original = await message.evaluateHandle((node) => node);
	const item = page.getByTestId('work-item');
	const second = await item.getAttribute('data-image');

	const gate = Promise.withResolvers<void>();
	await page.route('**/api/work/queue-choices', async (route) => {
		await gate.promise;
		await route.continue();
	});
	try {
		await confirm.click();
		await expect(item).not.toHaveAttribute('data-image', second!);
		await expect(confirm).toHaveAttribute('aria-disabled', 'false');
		expect(await original.evaluate((node) => node.isConnected)).toBe(true);
		await expect(message).toBeVisible();
		await expect(stay).toBeDisabled();
		await expect(change).toBeDisabled();
	} finally {
		gate.resolve();
	}
	await expect(stay).toBeEnabled();
	await expect(change).toBeEnabled();
	expect(await original.evaluate((node) => node.isConnected)).toBe(true);
	await stay.click();
	await expect(suggestion).toHaveCount(0);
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

test('Schema v3 disables Not present without changing the pose or blocking ordinary saves', async ({
	page
}) => {
	await signIn(page);
	const datasetId = uniqueDataset('e2e-pose');
	await seedOneObject(page, datasetId);
	await addPoseWorkflow(page, datasetId);
	await openWorkflowForm(page, datasetId);
	await openWorkflow(page, 'Ball pose', 'Overview');
	await expect(page.getByRole('button', { name: 'Confirm no objects' })).toBeVisible();
	await expect(canvas(page).locator('img')).toBeVisible();
	await canvas(page).focus();
	const absent = page.getByRole('button', { name: 'Not present', exact: true });
	const reason = 'Upgrade this dataset to v4 to use Not present.';
	await expect(absent).toHaveAttribute('aria-disabled', 'true');
	await expect(absent).toHaveAccessibleDescription(/Upgrade this dataset to v4/);
	await absent.hover();
	await expect(page.getByRole('tooltip')).toContainText(reason);
	await page.keyboard.press('n');
	await openWorkInspector(page);
	const answer = page.getByRole('combobox', { name: 'left edge answer' });
	await expect(answer).toHaveValue('unanswered');
	await expect(answer.getByRole('option', { name: 'Not present' })).toBeDisabled();
	await expect(answer).toHaveAccessibleDescription(/Upgrade this dataset to v4/);
	await expect(page.getByRole('button', { name: 'Confirm no objects' })).toBeVisible();
	await answer.selectOption('positioned');
	await expect(saveStatus(page)).toHaveText('Saved to server');
});

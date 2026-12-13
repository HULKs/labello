import { openWorkInspector } from '../work';
import { expectBoxLeft } from '../box';
import { expect, test, type Page } from '@playwright/test';
import {
	navigateInApp,
	openWorkflow,
	openWorkflowForm,
	seedOneObject,
	signIn,
	uniqueDataset
} from './seed';

// Package 33 against a disposable real server: an annotator's confirmed box
// reaches the approval review queue; the same account reviews it under the
// self-review exception, corrects it with a comment, and the correction is
// recorded.

test.use({ viewport: { width: 1440, height: 900 } });

const canvas = (page: Page) => page.getByRole('application', { name: 'Annotation canvas' });

/** Leave the focused control so Space reaches the decision. */
async function blur(page: Page) {
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

async function confirmObject(page: Page, datasetId: string) {
	await openWorkflowForm(page, datasetId);
	await openWorkflow(page);
	await expectBoxLeft(page, 400);
	await expect(page.getByRole('button', { name: /Confirm & next/ })).toHaveAttribute(
		'aria-disabled',
		'false'
	);
	await blur(page);
	await page.keyboard.press('Space');
	await expect(page.getByRole('heading', { name: 'No objects need confirming' })).toBeVisible();
	// An approval workflow reaches review once the image is submitted in Overview.
	await openWorkflow(page, 'Ball boxes', 'Overview');
	const submit = page.getByRole('button', { name: /Submit & next/ });
	await expect(submit).toHaveAttribute('aria-disabled', 'false');
	await blur(page);
	await page.keyboard.press('Space');
	await expect(page.getByRole('heading', { name: 'This workflow is done for now' })).toBeVisible();
}

test('a confirmed box is reviewed under the self-review exception and corrected with a comment', async ({
	page
}) => {
	await signIn(page);
	const datasetId = uniqueDataset('e2e-review');
	await seedOneObject(page, datasetId);
	await confirmObject(page, datasetId);

	await navigateInApp(page, `/datasets/${datasetId}/review`);
	await expect(page.getByRole('heading', { name: 'Choose a workflow to review' })).toBeVisible();
	await openWorkflow(page, 'Ball boxes', 'Objects');
	await expect(canvas(page).locator('img')).toBeVisible();
	await expect(page.getByTestId('image-bar')).toContainText('You’re reviewing your own work');
	await openWorkInspector(page);
	const submitter = page.getByTestId('review-submitter');
	await expect(submitter).toContainText('Submitted by admin');
	await page.screenshot({ path: test.info().outputPath('review-attribution.png') });
	const panel = page.getByTestId('review-panel');
	await expect(
		panel.getByRole('note').filter({ hasText: 'You’re reviewing your own work' })
	).toBeVisible();
	await expect(page.getByRole('button', { name: /Approve/ })).toHaveAttribute(
		'aria-disabled',
		'false'
	);

	await page.getByRole('option', { name: /Ball 1/ }).click();
	await canvas(page).focus();
	await page.keyboard.press('Shift+ArrowRight');
	await expectBoxLeft(page, 410);
	await expect(page.getByTestId('change-list')).toContainText('Left 400 → 410 px');
	await page.getByLabel('Comment for the annotator').fill('The ball is further right.');
	await expect(page.getByTestId('save-status')).toHaveText('Saved to server');

	const submitted = page.waitForResponse(
		(response) =>
			response.url().endsWith('/api/work/command') &&
			(response.request().postDataJSON() as { intent: { kind: string } }).intent.kind ===
				'submitCorrection'
	);
	const submit = page.getByRole('button', { name: /Submit correction/ });
	await expect(submit).toHaveAttribute('aria-disabled', 'false');
	await blur(page);
	await page.keyboard.press('Space');
	const answer = await submitted;
	expect(answer.status()).toBe(200);
	expect(await answer.json()).toMatchObject({ outcome: 'reviewed' });
	expect((answer.request().postDataJSON() as { intent: { comment: string } }).intent.comment).toBe(
		'The ball is further right.'
	);
});

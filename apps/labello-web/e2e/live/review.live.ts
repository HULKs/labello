import { failDraftWrites, openWorkInspector } from '../work';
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

test.describe('compact review chooser', () => {
	test.use({ hasTouch: true, viewport: { width: 320, height: 568 } });

	test('a tap explains a locked pass without starting a review', async ({ page }) => {
		await signIn(page);
		const datasetId = uniqueDataset('e2e-locked-review');
		await seedOneObject(page, datasetId);
		await page.goto(`/datasets/${datasetId}/review`);
		const chooser = page.getByTestId('workflow-chooser');
		await expect(chooser).toContainText('Only workflows configured for approval are shown here.');
		const overview = chooser.getByRole('link', { name: 'Ball boxes, Overview' });
		await expect(overview).toBeDisabled();
		await expect(overview).toHaveAccessibleDescription('Nothing awaits review');
		// Bypass Playwright's enabled check to tap the locked pass itself.
		await overview.tap({ force: true });
		const tip = page.getByRole('tooltip');
		await expect(tip).toHaveText('Nothing awaits review');
		await expect(tip).toBeInViewport({ ratio: 1 });
		await expect(overview).not.toHaveAttribute('href');
		await overview.tap({ force: true });
		await expect(tip).toBeHidden();
		await chooser.getByRole('link', { name: 'Ball boxes, Objects' }).tap({ force: true });
		await expect(tip).toHaveText('No objects to confirm');
		await chooser.getByRole('heading', { name: 'Choose a workflow to review' }).tap();
		await expect(tip).toBeHidden();
		await expect(chooser).toBeVisible();
	});
});

for (const stacked of [false, true]) {
	const title = stacked
		? 'stacked save and Skip errors leave the canvas and correction usable'
		: 'a short screen keeps the canvas and correction available through a failed save';
	test(title, async ({ page }) => {
		if (stacked) await failDraftWrites(page);
		await signIn(page);
		const datasetId = uniqueDataset('review-short');
		await seedOneObject(page, datasetId);
		await confirmObject(page, datasetId);
		await navigateInApp(page, `/datasets/${datasetId}/review`);
		await openWorkflow(page, 'Ball boxes', 'Objects');
		await openWorkInspector(page);
		await page.getByRole('option', { name: /Ball 1/ }).click();
		await page.route('**/api/work/command', (route) => route.fulfill({ status: 422 }), {
			times: stacked ? 2 : 1
		});
		await page.setViewportSize({ width: 320, height: 320 });
		if (stacked) {
			await page.evaluate(() => (document.documentElement.style.fontSize = '20px'));
			// The desktop canvas can already be tall enough before the sidebars unmount.
			await expect(page.getByTestId('work-workspace').getByRole('complementary')).toHaveCount(0);
			await expect
				.poll(() => canvas(page).evaluate((el) => el.clientHeight))
				.toBeGreaterThanOrEqual(44);
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
		}
		await canvas(page).press('Shift+ArrowRight');
		const retry = page.getByRole('button', { name: 'Retry saving' });
		if (stacked) {
			await expect(retry).toBeVisible();
			await page.getByRole('button', { name: 'Skip', exact: true }).press('Enter');
			await expect(
				page.getByRole('alert').filter({ hasText: 'this item stays open' })
			).toBeVisible();
			await page.setViewportSize({ width: 390, height: 640 });
		} else {
			await expect(retry).toBeInViewport({ ratio: 1 });
		}
		const viewport = page.getByTestId('viewport');
		await expect(viewport).toBeInViewport({ ratio: 1 });
		await expect.poll(() => viewport.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(44);
		const submit = page.getByRole('button', { name: /Submit correction/ });
		await expect(submit).toBeInViewport({ ratio: 1 });
		await expect(submit).toHaveAttribute('aria-disabled', 'false');
		await retry.focus();
		await expect(retry).toBeInViewport({ ratio: 1 });
		await page.keyboard.press('Enter');
		await expect(page.getByTestId('save-status')).toHaveText('Saved to server');
		await expect(page.getByTestId('viewport')).toBeInViewport({ ratio: 1 });
	});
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

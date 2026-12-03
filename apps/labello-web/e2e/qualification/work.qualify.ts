import { expect, test, type Page } from '@playwright/test';
import type { AnnotationCommand, ConversionPreview, JobResource } from '../../src/lib/api/contract';
import { ok, seedOneObject, uniqueDataset } from '../live/seed';
import { upgradedDataset } from '../live/upgraded';
import { activate, keyboardLogin, tabTo } from './keyboard';

test.use({ viewport: { width: 1440, height: 900 } });

const canvas = (page: Page) => page.getByRole('application', { name: 'Annotation canvas' });

async function decide(page: Page, name: RegExp, intent: AnnotationCommand['intent']['kind']) {
	const button = page.getByRole('button', { name });
	await expect(button).toHaveAttribute('aria-disabled', 'false');
	await tabTo(page, button);
	// Prefetch may advance the same image. The coordinator redisplays and
	// retries a still-valid decision once, without another key press.
	let conflicts = 0;
	const receipt = page.waitForResponse((response) => {
		if (
			!response.url().endsWith('/api/work/command') ||
			(response.request().postDataJSON() as AnnotationCommand).intent.kind !== intent
		)
			return false;
		if (response.status() === 409 && conflicts++ === 0) return false;
		return true;
	});
	await page.keyboard.press('Enter');
	const response = await receipt;
	expect(response.status()).toBe(200);
	const result = (await response.json()) as { outcome: string };
	return result.outcome;
}

test('keyboard annotation and approval use the object list, edit pixels and commit both passes', async ({
	page
}) => {
	await keyboardLogin(page);
	const dataset = uniqueDataset('key-box');
	await seedOneObject(page, dataset);
	await page.goto(`/datasets/${dataset}/annotate`);
	await activate(page, page.getByRole('link', { name: 'Ball boxes, Objects' }));
	const option = page.getByRole('option', { name: /Ball 1/ });
	await tabTo(page, option);
	await page.keyboard.press('Space');
	await expect(option).toHaveAttribute('aria-selected', 'true');
	await tabTo(page, canvas(page));
	await page.keyboard.press('Shift+ArrowRight');
	await expect(page.getByLabel('Left', { exact: true })).toHaveValue('410');
	expect(await decide(page, /Confirm & next/, 'confirm')).toBe('confirmed');
	await expect(page.getByRole('heading', { name: 'No objects need confirming' })).toBeVisible();
	await activate(page, page.getByRole('link', { name: 'Ball boxes, Overview' }));
	expect(await decide(page, /Submit & next/, 'confirm')).toBe('confirmed');
	await expect(page.getByRole('heading', { name: 'This workflow is done for now' })).toBeVisible();
	await activate(
		page,
		page.getByRole('navigation', { name: 'Dataset' }).getByRole('link', { name: 'Review' })
	);
	await activate(page, page.getByRole('link', { name: 'Ball boxes, Objects' }));
	await expect(page.getByRole('note').filter({ hasText: 'reviewing your own work' })).toBeVisible();
	expect(await decide(page, /^Approve/, 'approveUnchanged')).toBe('reviewed');
});

test('keyboard conversion answers frozen guides and submits the completed image', async ({
	page
}) => {
	await keyboardLogin(page);
	const workflow = uniqueDataset('key-pose');
	const task = {
		datasetId: upgradedDataset,
		sourceTask: 'robot-boxes',
		destinationTask: workflow,
		copyWorkflow: 'robot-pose'
	};
	const preview = (await ok(page, 'POST', '/jobs/conversion/dry-run', {
		json: task
	})) as ConversionPreview;
	const job = (await ok(page, 'POST', '/jobs/conversion', {
		json: { task, revision: preview.revision, operationId: crypto.randomUUID() }
	})) as JobResource;
	await expect
		.poll(async () => ((await ok(page, 'GET', `/jobs/${job.id}`)) as JobResource).outcome)
		.toBe('completed');
	await page.goto(`/datasets/${upgradedDataset}/annotate`);
	await activate(page, page.getByRole('link', { name: `${workflow}, Objects` }));
	const progress = page.getByRole('region', { name: 'Image conversion' });
	for (const completed of [0, 1]) {
		await expect(progress).toContainText(`${completed} of 2 guides resolved`);
		await expect(canvas(page).locator('img')).toBeVisible();
		const points = page.getByTestId('point-list');
		const left = points.getByRole('listitem').filter({ hasText: 'left hand' });
		await activate(page, left.getByRole('button').first());
		await tabTo(page, canvas(page));
		await page.keyboard.press('n');
		await expect(left).toHaveAttribute('data-slot-state', 'absent');
		const head = points.getByRole('listitem').filter({ hasText: 'head' });
		await activate(page, head.getByRole('button').first());
		await tabTo(page, canvas(page));
		await page.keyboard.press('Enter');
		await expect(head).toHaveAttribute('data-slot-state', 'positioned');
		expect(await decide(page, /Save object/, 'resolveGuide')).toBe('confirmed');
	}
	await expect(page.getByTestId('work-item')).toHaveCount(0);
	await activate(page, page.getByRole('link', { name: `${workflow}, Overview` }));
	await expect(progress).toContainText('2 of 2 guides resolved');
	expect(await decide(page, /Submit image/, 'confirm')).toBe('confirmed');
});

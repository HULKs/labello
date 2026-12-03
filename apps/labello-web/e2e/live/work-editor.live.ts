import { expect, test, type Page } from '@playwright/test';
import type { AnnotationCommand, AnnotationCommandOutcome } from '../../src/lib/api/contract';
import { navigateInApp, openWorkflow, openWorkflowForm, signIn } from './seed';
import { discoveryDataset } from './upgraded';

test.use({ viewport: { width: 1440, height: 900 } });

const canvas = (page: Page) => page.getByRole('application', { name: 'Annotation canvas' });
const progress = (page: Page) => page.getByRole('region', { name: 'Image conversion' });

async function onCommand(
	page: Page,
	kind: AnnotationCommand['intent']['kind'],
	press: () => Promise<void>
) {
	const response = page.waitForResponse(
		(r) =>
			r.url().endsWith('/api/work/command') &&
			(r.request().postDataJSON() as AnnotationCommand).intent.kind === kind
	);
	const [result] = await Promise.all([response, press()]);
	expect(result.ok()).toBe(true);
	return (await result.json()) as AnnotationCommandOutcome;
}

async function start(page: Page) {
	await navigateInApp(page, `/datasets/${discoveryDataset}/admin/automation`);
	const panel = page.getByTestId('conversion-panel');
	await panel.getByLabel('Poses go to').selectOption({ label: 'A new workflow' });
	await panel.getByLabel('New workflow ID').fill('discovered-robots');
	await expect(panel.getByTestId('conversion-summary')).toContainText('Left to pose 2');
	await panel.getByRole('button', { name: 'Start conversion' }).click();
	await expect(panel.getByRole('list', { name: 'Conversions' })).toContainText('Ready to pose', {
		timeout: 20_000
	});
	await openWorkflowForm(page, discoveryDataset);
	await openWorkflow(page, 'discovered-robots');
}

async function saveGuide(page: Page) {
	const label = canvas(page);
	await expect(label.locator('img')).toBeVisible();
	await label.focus();
	await page.keyboard.press('Enter');
	return onCommand(page, 'resolveGuide', () =>
		page.getByRole('button', { name: /Save object/ }).click()
	);
}

async function point(page: Page, x: number, y: number) {
	const picture = canvas(page).locator('img');
	await expect(picture).toBeVisible();
	const bounds = (await picture.boundingBox())!;
	await page.mouse.click(bounds.x + x * bounds.width, bounds.y + y * bounds.height);
}

test('reacquires the selected guide and creates, edits and removes individual discoveries', async ({
	page
}) => {
	await signIn(page);
	await start(page);
	for (let index = 0; index < 2; index++) {
		await expect(progress(page)).toContainText(`${index} of 2 guides resolved`);
		await saveGuide(page);
	}
	await expect(page.getByTestId('work-item')).toHaveCount(0);
	await openWorkflow(page, 'discovered-robots', 'Overview');
	await progress(page).getByRole('radio', { name: 'Select source box 2' }).check();
	const revisited = await onCommand(page, 'revisitGuide', () =>
		progress(page).getByRole('button', { name: 'Revisit source box 2' }).click()
	);
	expect(revisited.outcome).toBe('committed');
	await expect(page.getByTestId('guide-panel')).toBeVisible();

	await page.reload();
	const acquire = page.waitForResponse((r) => r.url().endsWith('/api/work/acquire'));
	await page.getByRole('button', { name: /^Start/ }).click();
	expect((await acquire).ok()).toBe(true);
	await page.getByRole('button', { name: 'Take over' }).click();
	await expect(page.getByTestId('guide-panel')).toBeVisible();
	expect(
		(
			await onCommand(page, 'resolveGuide', () =>
				page.getByRole('button', { name: /Save object/ }).click()
			)
		).outcome
	).toBe('committed');
	await expect(page.getByTestId('guide-panel')).toHaveCount(0);
	await expect(progress(page)).toContainText('Overview unconfirmed');

	await point(page, 0.31, 0.76);
	await expect(page.getByRole('button', { name: 'Save discovery', exact: true })).toBeVisible();
	// The server commits the first discovery, but its response never reaches
	// this document. The next click must outlive the lost response and lease.
	let recorded = false;
	await page.route('**/api/work/command', async (route) => {
		const body = route.request().postDataJSON() as AnnotationCommand;
		if (body.intent.kind !== 'createDiscovery') return route.continue();
		const response = await route.fetch();
		recorded =
			response.ok() &&
			((await response.json()) as AnnotationCommandOutcome).outcome === 'committed';
		await route.abort('failed');
	});
	await point(page, 0.73, 0.77);
	await expect(page.getByRole('button', { name: /Retry.*Save discovery/i })).toBeVisible();
	expect(recorded).toBe(true);
	await page.unroute('**/api/work/command');
	await page.reload();
	await page.getByRole('button', { name: /^Start/ }).click();
	await page.getByRole('button', { name: 'Take over' }).click();
	await expect(progress(page)).toContainText('1 discovery');
	const recovery = page.getByTestId('stranded-changes');
	await expect(recovery).toContainText('The previous save may already be recorded');
	await expect(recovery).not.toContainText('never reached the server');
	await recovery.getByRole('radio', { name: 'Select next placement' }).check();
	await recovery.getByRole('button', { name: 'Use next placement as a draft' }).click();
	await expect(progress(page)).toContainText('1 discovery');
	const second = await onCommand(page, 'createDiscovery', () =>
		page.getByRole('button', { name: 'Save discovery', exact: true }).click()
	);
	expect(second).toMatchObject({ outcome: 'committed', discoveryId: expect.any(String) });
	await expect(progress(page)).toContainText('2 discoveries');
	await expect(progress(page)).toContainText('Overview unconfirmed');
	if (second.outcome !== 'committed' || !second.discoveryId)
		throw new Error('Missing discovery receipt');
	const selected = page
		.getByRole('option')
		.and(page.locator(`[data-object-id="${second.discoveryId}"]`));
	await selected.click();
	await page.getByTestId('point-list').getByRole('button').first().click();
	await canvas(page).focus();
	await page.keyboard.press('ArrowRight');
	const edited = await onCommand(page, 'editDiscovery', () =>
		page.getByRole('button', { name: 'Save discovery changes' }).click()
	);
	expect(edited).toMatchObject({ outcome: 'committed', discoveryId: second.discoveryId });
	await selected.click();
	await page.keyboard.press('Delete');
	const removed = await onCommand(page, 'removeDiscovery', () =>
		page.getByRole('button', { name: 'Remove discovery' }).click()
	);
	expect(removed).toMatchObject({ outcome: 'committed', discoveryId: second.discoveryId });
	await expect(progress(page)).toContainText('1 discovery');
	await expect(progress(page)).toContainText('Overview unconfirmed');
});

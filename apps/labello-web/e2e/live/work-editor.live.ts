import { openWorkInspector } from '../work';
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
	expect(result.status(), kind).toBe(200);
	return (await result.json()) as AnnotationCommandOutcome;
}

// Ordinary confirmation can refresh a stale revision after a prefetch.
async function confirmBox(page: Page, name: RegExp) {
	const receipt = page.waitForResponse(
		(r) =>
			r.url().endsWith('/api/work/command') &&
			r.ok() &&
			(r.request().postDataJSON() as AnnotationCommand).intent.kind === 'confirm'
	);
	const [response] = await Promise.all([receipt, page.getByRole('button', { name }).click()]);
	const outcome = (await response.json()) as AnnotationCommandOutcome;
	if (outcome.outcome !== 'confirmed') throw new Error('Expected the Objects confirmation receipt');
	return outcome.next;
}

async function openTwoObjects(page: Page, name: string) {
	const reserved = page.waitForResponse(
		(r) =>
			r.url().endsWith('/api/work/acquire') &&
			(r.request().postDataJSON() as { prefetch?: boolean }).prefetch === true &&
			r.ok()
	);
	await Promise.all([reserved, openWorkflow(page, name)]);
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
	await openTwoObjects(page, 'discovered-robots');
}

async function saveGuide(page: Page) {
	const label = canvas(page);
	await expect(label.locator('img')).toBeVisible();
	await label.focus();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('button', { name: /Save object/ })).toBeEnabled();
	await page.keyboard.press('Space');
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
	const absent = page.getByRole('button', { name: 'Not present', exact: true });
	const exclude = page.getByRole('button', { name: 'Exclude object' });
	const save = page.getByRole('button', { name: /Save object/ });
	await expect(canvas(page).locator('img')).toBeVisible();
	await expect(absent).toHaveAttribute('aria-disabled', 'true');
	await expect(absent).toHaveAccessibleDescription(/Exclude object/);
	await expect(save).toHaveAccessibleDescription(/Exclude object/);
	await expect(exclude).toBeEnabled();
	await canvas(page).press('n');
	await openWorkInspector(page);
	const answer = page.getByRole('combobox', { name: 'head answer' });
	await expect(answer).toHaveValue('unanswered');
	await expect(answer.getByRole('option', { name: 'Not present' })).toBeDisabled();
	await expect(answer).toHaveAccessibleDescription(/Exclude object/);
	await expect(page.getByTestId('point-list')).not.toContainText(/N marks|optional/);
	await exclude.click();
	await page
		.getByRole('dialog', { name: 'Exclude this object?' })
		.getByRole('button', { name: 'Cancel' })
		.click();
	for (let index = 0; index < 2; index++) {
		await expect(progress(page)).toContainText(`${index} of 2 guides resolved`);
		await expect
			.poll(async () => Number(await canvas(page).getAttribute('data-zoom')))
			.toBeGreaterThan(1);
		await saveGuide(page);
	}
	await expect(page.getByTestId('work-item')).toHaveCount(0);
	await openWorkflow(page, 'discovered-robots', 'Overview');
	await expect(progress(page)).toContainText('2 of 2 guides resolved');
	await expect(canvas(page).locator('[data-form="context"] [data-mark="point"]')).toHaveCount(2);
	await expect(canvas(page)).toHaveAccessibleDescription(/^2 poses shown for reference\./);
	await expect(page.getByTestId('work-inspector')).toContainText('2 poses shown for reference.');
	await expect(page.getByTestId('pose-list')).toHaveCount(0);
	await progress(page).scrollIntoViewIfNeeded();
	// This is the same image as the two guides. The first Overview must show both.
	await expect(canvas(page)).toHaveAttribute('data-zoom', '1');
	await expect(canvas(page).locator('img')).toBeInViewport({ ratio: 0.999 });
	await page.screenshot({ path: test.info().outputPath('overview.png'), animations: 'disabled' });
	const boxOption = progress(page).getByRole('radio', { name: 'Select source box 2' });
	await boxOption.press('Space');
	await expect(boxOption).toBeChecked();
	await expect(progress(page)).toContainText('Overview unconfirmed');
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
	await openWorkInspector(page);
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

	const poses = page.getByTestId('pose-list').getByRole('option');
	const drafts = poses.filter({ hasText: 'Discovery draft' });
	await point(page, 0.31, 0.76);
	await expect(drafts).toHaveCount(1);
	await expect(page.getByRole('button', { name: 'Save discovery', exact: true })).toBeVisible();
	const delivered = process.env.LABELLO_E2E_DISCOVERY_RECEIPT === 'delivered';
	if (delivered) {
		const first = await onCommand(page, 'createDiscovery', () => point(page, 0.73, 0.77));
		expect(first.outcome).toBe('committed');
		await expect(progress(page)).toContainText('1 discovery');
		await expect(page.getByRole('button', { name: 'Save discovery', exact: true })).toBeVisible();
	} else {
		// Commit on the server, then lose the reply before it reaches the editor.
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
		await expect(drafts).toHaveCount(2);
		await page.unroute('**/api/work/command');
	}
	await page.reload();
	await page.getByRole('button', { name: /^Start/ }).click();
	await page.getByRole('button', { name: 'Take over' }).click();
	await openWorkInspector(page);
	await expect(progress(page)).toContainText('1 discovery');
	const recovery = page.getByTestId('stranded-changes');
	if (delivered) {
		await expect(recovery).toContainText('The previous discovery was saved.');
		await expect(recovery.getByRole('radio')).toHaveCount(1);
		await expect(recovery).toContainText(
			/Intended next placement · Point 1 at 7[23]\.\d%, 7[67]\.\d%/
		);
	} else {
		await expect(recovery).toContainText('The previous save may already be recorded');
		await expect(recovery).not.toContainText('never reached the server');
	}
	await page.screenshot({ path: test.info().outputPath('recovery.png'), animations: 'disabled' });
	const placementOption = recovery.getByRole('radio', { name: 'Select next placement' });
	await placementOption.press('Space');
	await expect(placementOption).toBeChecked();
	await expect(progress(page)).toContainText('Overview unconfirmed');
	await recovery.getByRole('button', { name: 'Use next placement as a draft' }).click();
	await expect(progress(page)).toContainText('1 discovery');
	await expect(drafts).toHaveCount(1);
	await expect(poses.filter({ hasText: 'Saved' })).toHaveCount(1);
	const second = await onCommand(page, 'createDiscovery', () =>
		page.getByRole('button', { name: 'Save discovery', exact: true }).click()
	);
	expect(second).toMatchObject({ outcome: 'committed', discoveryId: expect.any(String) });
	await expect(progress(page)).toContainText('2 discoveries');
	await expect(canvas(page)).toHaveAccessibleDescription(
		/^4 poses\. 2 for reference, 2 in the list\./
	);
	await expect(page.getByTestId('work-inspector')).toContainText(
		'4 poses. 2 for reference, 2 in the list.'
	);
	await expect(poses).toHaveCount(2);
	await expect(drafts).toHaveCount(0);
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
	await expect(selected).toContainText('Discovery draft');
	const edited = await onCommand(page, 'editDiscovery', () =>
		page.getByRole('button', { name: 'Save discovery changes' }).click()
	);
	expect(edited).toMatchObject({ outcome: 'committed', discoveryId: second.discoveryId });
	await expect(progress(page)).toContainText('Derived from pose version 2');
	await expect(drafts).toHaveCount(0);
	await selected.click();
	await canvas(page).focus();
	await page.keyboard.press('Delete');
	await expect(page.getByRole('button', { name: 'Remove discovery' })).toBeVisible();
	const removed = await onCommand(page, 'removeDiscovery', () =>
		page.getByRole('button', { name: 'Remove discovery' }).click()
	);
	expect(removed).toMatchObject({ outcome: 'committed', discoveryId: second.discoveryId });
	await expect(progress(page)).toContainText('1 discovery');
	await expect(progress(page)).toContainText('Overview unconfirmed');

	const identities = progress(page).locator('code');
	await expect(identities).toHaveCount(2);
	const poseId = await identities.nth(0).innerText();
	const boxId = await identities.nth(1).innerText();
	await recovery.getByRole('button', { name: 'Discard my changes' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Discard them' }).click();
	await openWorkflow(page, 'Robot boxes');
	const linked = page.getByTestId('companion-pose');
	await expect(linked.locator('[data-pose-id]').first()).toHaveAttribute('data-pose-id', poseId);
	await expect(linked.locator('[data-mark="point"]')).toBeInViewport({ ratio: 1 });
	await expect
		.poll(async () => Number(await canvas(page).getAttribute('data-zoom')))
		.toBeGreaterThan(7);
	await page.screenshot({ path: test.info().outputPath('linked.png'), animations: 'disabled' });
	await canvas(page).press('ArrowRight');
	let next = await confirmBox(page, /Submit & next/);
	// The source task can also reopen its two original boxes. Finish those
	// items before asking migration to regenerate the edited companion.
	for (let original = 0; next.outcome === 'claimed' && original < 2; original++) {
		next = await confirmBox(page, /Confirm & next/);
	}
	expect(next.outcome).toBe('empty');
	await expect(page.getByTestId('work-item')).toHaveCount(0);

	await openWorkflow(page, 'discovered-robots', 'Overview');
	await expect(progress(page)).toContainText('Companion box · independent');
	await progress(page).getByRole('button', { name: 'Replace companion box…' }).click();
	const consent = page.getByRole('dialog', { name: 'Replace the companion box?' });
	await expect(consent).toContainText(`pose ${poseId} version 1`);
	await expect(consent).toContainText(`supersedes box ${boxId} version 2`);
	await page.screenshot({ path: test.info().outputPath('consent.png'), animations: 'disabled' });
	const reconciled = await onCommand(page, 'reconcileCompanion', () =>
		consent.getByRole('button', { name: 'Replace box' }).click()
	);
	expect(reconciled.outcome).toBe('committed');
	await expect(progress(page)).toContainText('Companion box · derived');
	await expect(progress(page)).toContainText('Overview unconfirmed');
});

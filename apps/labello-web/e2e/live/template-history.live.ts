import { openWorkInspector } from '../work';
import { expect, test, type Page } from '@playwright/test';
import type { Configuration } from '../../src/lib/api/contract';
import { ok, openWorkflow, openWorkflowForm, signIn, uniqueDataset } from './seed';
import { upgradedDataset } from './upgraded';

test.use({ viewport: { width: 1440, height: 900 } });

const path = `/datasets/${upgradedDataset}`;
const canvas = (page: Page) => page.getByRole('application', { name: 'Annotation canvas' });
const slots = (page: Page) => page.getByTestId('point-list').locator('li[data-slot-index]');
const saved = (page: Page) => expect(page.getByTestId('save-status')).toHaveText('Saved to server');

async function confirm(page: Page) {
	await expect(page.getByRole('button', { name: /Confirm & next|Submit & next/ })).toHaveAttribute(
		'aria-disabled',
		'false'
	);
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.keyboard.press('Space');
}

test('historical pose edits and new poses keep their slots through revision, draft reclaim and submit', async ({
	page
}) => {
	await signIn(page);
	const taskId = uniqueDataset('pose-history');
	const config = (await ok(page, 'GET', path + '/configuration')) as Configuration;
	const source = config.tasks.find((t) => t.taskId === 'robot-pose')!;
	const layout = (names: string[]) => ({
		keypoints: names.map((name) => ({ name, required: false })),
		edges: [],
		allowAbsent: true,
		allowHidden: true
	});
	const old = ['nose', 'tail', 'foot'];
	const current = ['tail', 'ear', 'snout'];
	await ok(page, 'PUT', path + '/configuration', {
		json: {
			...config,
			tasks: [
				...config.tasks,
				{ ...source, taskId, name: 'Historical poses', skeleton: layout(old) }
			]
		}
	});
	const { items } = (await ok(page, 'GET', path + '/images')) as {
		items: { image: { imageId: string } }[];
	};
	const imagePath = path + '/images/' + items[0]!.image.imageId;
	const now = new Date().toISOString();
	await ok(page, 'POST', imagePath + '/admin/events', {
		json: {
			payload: {
				kind: 'annotation_version_created',
				annotation: {
					annotationId: taskId,
					version: 1,
					taskId,
					classId: 'robot',
					type: 'skeleton',
					source: { source: 'human' },
					geometry: {
						type: 'skeleton',
						geometry: {
							keypoints: old.map((name, i) => ({
								name,
								state: 'visible',
								point: { x: 0.1 + i * 0.1, y: 0.2 }
							}))
						}
					},
					authorUserId: 'admin',
					createdAt: now,
					updatedAt: now,
					deleted: false
				},
				previous_version: null,
				reason: null
			}
		}
	});
	const templatePath = path + '/configuration/templates/' + taskId;
	async function revise(
		names: string[],
		previous: Record<string, { kind: 'keep'; slot: string } | { kind: 'drop' }>,
		added: string[]
	) {
		const { expectedRevision, currentPin } = (await ok(page, 'GET', templatePath)) as {
			expectedRevision: string;
			currentPin: unknown;
		};
		await ok(page, 'PUT', templatePath, {
			json: {
				expectedRevision,
				expectedPin: currentPin,
				change: { kind: 'revision', layout: layout(names), previous, added, presentation: {} }
			}
		});
	}
	await page.goto(path + '/admin/schema');
	const workflow = page.locator('details[data-workflow="' + taskId + '"]');
	await workflow.locator('summary').click();
	const panel = workflow.getByRole('region', { name: 'Pose template' });
	await panel.getByText('Point presentation', { exact: true }).click();
	const prior = (await ok(page, 'GET', templatePath)) as {
		expectedRevision: string;
		currentPin: unknown;
	};
	await panel.getByLabel('Display label').first().fill('Stale name');
	await ok(page, 'PUT', templatePath, {
		json: {
			expectedRevision: prior.expectedRevision,
			expectedPin: prior.currentPin,
			change: { kind: 'presentation', presentation: { nose: { label: 'External name' } } }
		}
	});
	await expect(panel.getByRole('button', { name: 'Reload current template' })).toBeVisible();
	await expect(panel.getByLabel('Display label').first()).toHaveValue('Stale name');
	await expect(panel.getByRole('button', { name: 'Save template' })).toBeDisabled();
	await panel.getByRole('button', { name: 'Reload current template' }).click();
	await expect(panel.getByLabel('Display label').first()).toHaveValue('External name');
	await panel.getByLabel('Display label').first().fill('Nose tip');
	await workflow.getByLabel('Workflow name', { exact: true }).fill('Renamed poses');
	await page.getByTestId('save-bar').getByRole('button', { name: 'Save changes' }).click();
	await expect(panel.getByText(/Configuration updated/)).toBeVisible();
	await expect(panel.getByLabel('Display label').first()).toHaveValue('Nose tip');
	const before = (await ok(page, 'GET', templatePath)) as { currentPin: unknown };
	await panel.getByRole('button', { name: 'Save template' }).click();
	await expect(panel.getByRole('status')).toHaveText('Template saved.');
	expect(await ok(page, 'GET', templatePath)).toMatchObject({
		currentPin: before.currentPin,
		history: { presentation: { nose: { label: 'Nose tip' } } }
	});
	await panel.getByText('Point presentation', { exact: true }).click();
	await panel.getByLabel('Point 1', { exact: true }).fill('snout');
	await expect(panel.getByText('Template saved.', { exact: true })).toHaveCount(0);
	await panel.getByRole('button', { name: 'Move snout down' }).click();
	await panel.getByRole('button', { name: 'Remove foot' }).click();
	await panel.getByRole('button', { name: 'Add a point' }).click();
	await panel.getByLabel('Point 3', { exact: true }).fill('ear');
	await panel.getByRole('button', { name: 'Move ear up' }).focus();
	await page.keyboard.press('Enter');
	const consent = panel.getByRole('checkbox', { name: 'Use this mapping for the new revision' });
	await expect(panel.getByRole('button', { name: 'Save template' })).toBeDisabled();
	await consent.check();
	await panel.getByLabel('Point 3', { exact: true }).fill('muzzle');
	await expect(consent).not.toBeChecked();
	await panel.getByLabel('Point 3', { exact: true }).fill('snout');
	await expect(consent).not.toBeChecked();
	await consent.check();
	await workflow.getByLabel('Workflow name', { exact: true }).fill('Historical poses');
	await page.getByTestId('save-bar').getByRole('button', { name: 'Save changes' }).click();
	await expect(panel.getByText(/Configuration updated/)).toBeVisible();
	await expect(consent).not.toBeChecked();
	await expect(panel.getByLabel('Point 3', { exact: true })).toHaveValue('snout');
	await expect(panel.getByRole('button', { name: 'Save template' })).toBeDisabled();
	await consent.check();
	await workflow.screenshot({ path: test.info().outputPath('after.png') });
	for (const size of [
		{ width: 768, height: 1024 },
		{ width: 320, height: 568 },
		{ width: 320, height: 320 }
	]) {
		await page.setViewportSize(size);
		await expect(consent).toBeVisible();
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
			size.width
		);
	}
	await panel.screenshot({ path: test.info().outputPath('compact.png') });
	await panel.getByRole('button', { name: 'Save template' }).click();
	await expect(panel.getByRole('button', { name: 'Save template' })).toBeDisabled();
	await expect(consent).toHaveCount(0);
	await expect(panel.getByText('Revision 2.', { exact: false })).toBeVisible();
	await page.setViewportSize({ width: 1440, height: 900 });
	await openWorkflowForm(page, upgradedDataset);
	await openWorkflow(page, 'Historical poses');
	await openWorkInspector(page);
	await expect(slots(page).first()).toContainText('nose');
	await confirm(page);
	await expect(page.getByTestId('work-item')).toHaveCount(0);
	await openWorkflowForm(page, upgradedDataset);
	await openWorkflow(page, 'Historical poses', 'Overview');
	await openWorkInspector(page);
	const objects = page.getByTestId('pose-list').getByRole('option');
	await objects.first().click();
	await expect(slots(page).nth(2)).toContainText('foot');
	await slots(page).first().getByRole('button').first().click();
	await canvas(page).focus();
	await page.keyboard.press('h');
	await expect(slots(page).first()).toHaveAttribute('data-slot-state', 'occluded');
	await saved(page);
	// Reselect the complete pose to leave point editing. Enter starts the next pose.
	await objects.first().click();
	await canvas(page).focus();
	await page.keyboard.press('Enter');
	await expect(objects).toHaveCount(2);
	await expect(slots(page).first()).toContainText('tail');
	for (const [i, name] of current.entries()) {
		await expect(slots(page).nth(i)).toContainText(name);
		if (i > 0) {
			await slots(page).nth(i).getByRole('button').first().click();
			await canvas(page).focus();
			await page.keyboard.press('n');
		}
	}
	await saved(page);
	await page.getByRole('link', { name: 'Labello' }).click();
	await expect(page.getByRole('heading', { name: 'Datasets', level: 1 })).toBeVisible();
	await revise(
		['snout', 'ear', 'tail'],
		Object.fromEntries(current.map((slot) => [slot, { kind: 'keep', slot } as const])),
		[]
	);
	await page.reload();
	await openWorkflowForm(page, upgradedDataset);
	await openWorkflow(page, 'Historical poses', 'Overview');
	await openWorkInspector(page);
	await expect(objects).toHaveCount(2);
	await objects.first().click();
	await expect(slots(page).first()).toContainText('nose');
	await expect(slots(page).first()).toHaveAttribute('data-slot-state', 'occluded');
	await objects.nth(1).click();
	await expect(slots(page).first()).toContainText('tail');
	await expect(slots(page).nth(1)).toHaveAttribute('data-slot-state', 'absent');
	await expect(slots(page).nth(2)).toContainText('snout');
	await confirm(page);
	await expect(page.getByTestId('work-item')).toHaveCount(0);
	const state = (await ok(page, 'GET', imagePath)) as {
		annotations: Record<
			string,
			{
				taskId: string;
				version: number;
				geometry: { geometry: { keypoints?: { name: string; state: string }[] } };
			}[]
		>;
	};
	const poses = Object.values(state.annotations)
		.map((versions) => versions.at(-1)!)
		.filter((p) => p.taskId === taskId);
	expect(poses).toHaveLength(2);
	const changed = state.annotations[taskId]!.at(-1)!;
	expect(changed.geometry.geometry.keypoints?.map((p) => p.name)).toEqual(old);
	expect(changed.geometry.geometry.keypoints?.[0]?.state).toBe('hidden');
	const added = poses.find((p) => p !== changed)!;
	expect(added.geometry.geometry.keypoints?.map((p) => p.name)).toEqual(current);
});

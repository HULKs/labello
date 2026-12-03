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
	await revise(
		current,
		{
			nose: { kind: 'keep', slot: 'snout' },
			tail: { kind: 'keep', slot: 'tail' },
			foot: { kind: 'drop' }
		},
		['ear']
	);
	await openWorkflowForm(page, upgradedDataset);
	await openWorkflow(page, 'Historical poses');
	await expect(slots(page).first()).toContainText('nose');
	await confirm(page);
	await expect(page.getByTestId('work-item')).toHaveCount(0);
	await openWorkflowForm(page, upgradedDataset);
	await openWorkflow(page, 'Historical poses', 'Overview');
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

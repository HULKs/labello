import { expect, type Page } from '@playwright/test';
import { ok } from './seed';
import { upgradedDataset } from './upgraded';

/** Exercise management on the upgraded dataset with its existing saved boxes. No inference run is needed. */
export async function checkPredictionScopes(page: Page) {
	const dataset = '/datasets/' + upgradedDataset;
	const config = (await ok(page, 'GET', dataset + '/admin')) as {
		tasks: Array<{ taskId: string }>;
	};
	const configId = 'training-model';
	await ok(page, 'PUT', dataset + '/admin', {
		json: {
			...config,
			tasks: config.tasks.map((task) =>
				task.taskId === 'robot-boxes' ? { ...task, prelabelConfigIds: [configId] } : task
			),
			prelabelConfigs: [
				{
					configId,
					name: 'Training model',
					model: { modelId: configId, displayName: 'Training model', location: 'training.onnx' },
					execution: { mode: 'server_side', command: [] },
					outputProcessing: { confidenceThreshold: 0.5 },
					yolo: { inputSize: 32, classIds: ['robot'], keypoints: [] },
					availableToAnnotators: true
				}
			]
		}
	});
	const images = (await ok(page, 'GET', dataset + '/images')) as {
		items: { image: { imageId: string } }[];
	};
	const path = dataset + '/inspect/' + images.items[0]!.image.imageId + '/annotations';
	const original = (await ok(page, 'GET', path)) as { items: unknown[] };
	expect(original.items.length).toBeGreaterThan(0);

	await page.goto(dataset + '/admin/automation');
	const panel = page.getByRole('region', { name: 'Prediction preparation' });
	const reset = panel.getByRole('button', { name: 'Reset and pause' });
	await expect(reset).toHaveAttribute('aria-disabled', 'true');
	await panel.getByRole('checkbox').check();
	await reset.click();
	await expect(panel.getByRole('heading', { name: 'Paused scopes' })).toBeVisible();
	await page.reload();
	await expect(panel.getByRole('listitem')).toContainText(configId);
	await panel.getByLabel('Action', { exact: true }).selectOption('resume');
	await expect(panel.getByText('Removed hints are not recovered.', { exact: false })).toBeVisible();
	await panel.getByRole('button', { name: 'Resume preparation' }).click();
	await expect(panel.getByText('Prediction preparation resumed.')).toBeVisible();
	await page.reload();
	await expect(panel.getByText(/Pause preparation for 1 workflow/)).toBeVisible();
	await expect(panel.getByRole('heading', { name: 'Paused scopes' })).toHaveCount(0);
	const after = (await ok(page, 'GET', path)) as { items: unknown[] };
	expect(JSON.stringify(after.items) === JSON.stringify(original.items)).toBe(true);
}

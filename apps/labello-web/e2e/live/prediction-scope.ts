import { expect, type Page } from '@playwright/test';
import { seedDataset } from './data-seed';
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

/** Unbinding the final model can leave indexed results and a whole prepared run. */
export async function checkUnboundReset(page: Page) {
	const datasetId = 'remaining-predictions';
	await seedDataset(page, datasetId, 1);
	const dataset = '/datasets/' + datasetId;
	const admin = dataset + '/admin';
	const config = (await ok(page, 'GET', admin)) as { tasks: { prelabelConfigIds: string[] }[] };
	const modelId = 'ball-model';
	const configured = {
		...config,
		tasks: config.tasks.map((task) => ({ ...task, prelabelConfigIds: [modelId] })),
		prelabelConfigs: [
			{
				configId: modelId,
				name: 'Ball',
				model: { modelId, displayName: 'Ball', location: 'ball.onnx' },
				execution: { mode: 'server_side', command: [] },
				outputProcessing: { confidenceThreshold: 0.5 },
				yolo: { inputSize: 32, classIds: ['ball'], keypoints: [] },
				availableToAnnotators: true
			}
		]
	};
	await ok(page, 'PUT', admin, { json: configured });
	const counts = async () =>
		(await ok(page, 'POST', dataset + '/predictions/scope/preview', {
			json: { action: 'reset', scope: { kind: 'dataset' } }
		})) as { scopes: unknown[]; retainedResults: number; affectedRuns: number };
	await expect.poll(async () => (await counts()).retainedResults, { timeout: 15000 }).toBe(1);
	await ok(page, 'POST', dataset + '/prelabel-management', {
		json: { action: 'preflight', mappings: {} }
	});
	await page.goto(dataset + '/admin/automation');
	const panel = page.getByRole('region', { name: 'Prediction preparation' });
	const applies = panel.getByLabel('Applies to', { exact: true });
	const consent = panel.getByRole('checkbox');
	const reset = panel.getByRole('button', { name: 'Reset and pause', exact: true });
	await applies.selectOption('intersection');
	await expect(panel).toContainText('Cancel 1 whole matching run');
	await consent.check();
	await expect(reset).toHaveAttribute('aria-disabled', 'false');

	const latest = (await ok(page, 'GET', admin)) as typeof config;
	await ok(page, 'PUT', admin, {
		json: { ...latest, tasks: latest.tasks.map((task) => ({ ...task, prelabelConfigIds: [] })) }
	});
	await expect(applies).toHaveValue('dataset');
	await expect(panel).toContainText('Remove 1 unused prediction result');
	await expect(panel).toContainText('Cancel 1 whole matching run');
	await expect(panel).toContainText('Pause preparation for 0 workflow/model pairs');
	await expect(consent).not.toBeChecked();
	await expect(reset).toHaveAttribute('aria-disabled', 'true');
	await consent.check();
	await reset.click();
	await expect(panel).toContainText('Unused predictions reset.');
	await expect(reset).toHaveAttribute('aria-disabled', 'true');
	expect(await counts()).toMatchObject({ scopes: [], retainedResults: 0, affectedRuns: 0 });
}

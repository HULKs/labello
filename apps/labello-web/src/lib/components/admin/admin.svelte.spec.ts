import { describe, expect, it } from 'vitest';
import type { Component, ComponentProps } from 'svelte';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { ConfigurationEditor } from '#lib/admin/configuration-editor.svelte.js';
import type { SuggestionModel } from '#lib/admin/configuration.js';
import { stagedDrafts } from '#lib/admin/recovery.js';
import { createLabelloApi, type LabelloApi } from '#lib/api/client.js';
import type { Configuration } from '#lib/api/contract.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken } from '#lib/dev/scenarios.js';
import AdminHarness from '#lib/test/AdminHarness.svelte';
import DataHarness from '#lib/test/DataHarness.svelte';
import ModelEditor from './ModelEditor.svelte';
import SchemaPanel from './SchemaPanel.svelte';

async function open(change: (config: Configuration) => void = () => {}) {
	const api = createLabelloApi({
		fetch: scenarioFetch('workbench'),
		csrfToken: () => scenarioCsrfToken
	});
	const answer = await api.configuration.read('robots');
	if (!answer.ok) throw new Error('No configuration');
	const config = answer.value;
	change(config);
	const editor = new ConfigurationEditor(
		'robots',
		api.configuration,
		stagedDrafts('admin', crypto.randomUUID())
	);
	editor.receive(config);
	return { api, editor };
}

function mount(
	api: LabelloApi,
	editor: ConfigurationEditor,
	component: Component<never>,
	inner: Record<string, unknown>
) {
	return render(DataHarness<ComponentProps<typeof AdminHarness>>, {
		component: AdminHarness,
		inner: { component, inner, editor },
		api,
		userId: 'scenario-admin',
		catalog: []
	});
}

describe('pinned points', () => {
	const pose = (editor: ConfigurationEditor) =>
		editor.staged!.tasks.find((task) => task.taskId === 'robot-pose')!;

	it('stay locked until their status is known, with a retry when it can’t be read', async () => {
		const { api, editor } = await open();
		let reads = 0;
		const read = api.datasetSchema.bind(api);
		const failing = {
			...api,
			datasetSchema: (datasetId: string) => {
				reads += 1;
				return reads === 1
					? Promise.resolve({
							ok: false as const,
							failure: { kind: 'unexpected' as const, status: 404 }
						})
					: read(datasetId);
			}
		};
		await mount(failing, editor, SchemaPanel, { datasetId: 'robots' });
		const name = pose(editor).name;
		await page.getByRole('listitem').getByText(name, { exact: true }).click();
		const points = page.getByRole('group', { name: 'Points', exact: true });
		await expect.element(points).toHaveAttribute('disabled');
		await expect
			.element(points.getByText('stay locked until it’s known', { exact: false }))
			.toBeVisible();
		await expect
			.element(page.getByRole('button', { name: `Remove ${name}` }))
			.not.toBeInTheDocument();
		await page.getByRole('alert').getByRole('button', { name: 'Try again' }).click();
		await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
		// The admin area hands the answer to the editor: this storage pins nothing.
		editor.pins = null;
		await expect.element(points).not.toHaveAttribute('disabled');
	});

	it('restored changes to them are refused before saving, and can be put back', async () => {
		const { api, editor } = await open();
		editor.pins = ['robot-pose'];
		pose(editor).skeleton!.keypoints.pop();
		expect(editor.errors.map((error) => [error.code, editor.blocks(error)])).toEqual([
			['pinned', true]
		]);
		await mount(api, editor, SchemaPanel, { datasetId: 'robots' });
		await page.getByRole('listitem').getByText(pose(editor).name, { exact: true }).click();
		await page.getByRole('button', { name: 'Use the saved points' }).click();
		expect(editor.dirty).toBe(false);

		editor.staged!.tasks = editor.staged!.tasks.filter((task) => task.taskId !== 'robot-pose');
		expect(editor.errors).toHaveLength(1);
		await page.getByRole('button', { name: 'Put it back' }).click();
		expect(editor.dirty).toBe(false);
	});
});

describe('another model file', () => {
	const model = (change: Partial<NonNullable<SuggestionModel['yolo']>>) =>
		({
			configId: 'finder',
			name: 'Finder',
			model: { location: 'old.onnx', version: null },
			availableToAnnotators: true,
			outputProcessing: { confidenceThreshold: 0.5, suppressOverlapsIou: 0.5 },
			yolo: {
				inputSize: 640,
				outputName: 'output0',
				modelDigest: 'b3:old',
				classCount: 2,
				classMappings: [
					{ modelClassId: 0, classId: 'ball' },
					{ modelClassId: 1, classId: 'ball' }
				],
				keypoints: [],
				...change
			}
		}) as unknown as SuggestionModel;

	it('keeps no class by position: names are suggested and the rest has to be chosen', async () => {
		const { api, editor } = await open((config) => config.prelabelConfigs.push(model({})));
		const staged = editor.staged!.prelabelConfigs[0]!;
		await mount(api, editor, ModelEditor, { model: staged, index: 0, datasetId: 'robots' });
		await page.getByText('Finder', { exact: true }).click();
		// Same class count, other classes: robot and goal post.
		await page.getByLabelText('Model file').fill('robots.onnx');
		const post = page.getByLabelText('Class for goal post');
		await expect.element(page.getByLabelText('Class for robot')).toHaveValue('robot');
		await expect.element(post).toHaveDisplayValue('Choose a class');
		expect(staged.yolo?.classMappings).toEqual([{ modelClassId: 0, classId: 'robot' }]);
		expect(editor.errors.map((error) => error.code)).toEqual(['chooseClasses']);
		await post.selectOptions('Not used');
		expect(editor.errors).toEqual([]);
	});
});

describe('removing a class', () => {
	it('says what the staged removal does to workflows and models', async () => {
		const { api, editor } = await open((config) => {
			const boxes = config.tasks.find((task) => task.taskId === 'robot-boxes')!;
			config.tasks = [
				{ ...boxes, taskId: 'only', name: 'Robots' },
				{ ...boxes, taskId: 'both', name: 'Everything', classIds: ['robot', 'ball'] }
			];
			config.prelabelConfigs.push({
				configId: 'finder',
				name: 'Finder',
				model: { location: 'old.onnx', version: null },
				availableToAnnotators: true,
				outputProcessing: { confidenceThreshold: 0.5, suppressOverlapsIou: 0.5 },
				yolo: { inputSize: 640, classIds: ['robot', 'ball'], keypoints: [] }
			} as unknown as SuggestionModel);
		});
		editor.pins = null;
		await mount(api, editor, SchemaPanel, { datasetId: 'robots' });
		await page.getByRole('button', { name: 'Remove Robot', exact: true }).click();
		const dialog = page.getByRole('dialog');
		await expect
			.element(
				dialog.getByText(
					'This disables Robots. Everything no longer uses this class. Finder stops suggesting it. Saved labels are kept.',
					{ exact: false }
				)
			)
			.toBeVisible();
		await dialog.getByRole('button', { name: 'Remove' }).click();
		await expect.element(dialog).not.toBeInTheDocument();
		expect(editor.staged!.tasks.map((task) => task.enabled)).toEqual([false, true]);
		expect(editor.staged!.prelabelConfigs[0]!.yolo?.classIds).toEqual(['-', 'ball']);
	});
});

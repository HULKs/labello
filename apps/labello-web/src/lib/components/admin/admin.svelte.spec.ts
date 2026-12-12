import { describe, expect, it, vi } from 'vitest';
import { settled, type Component, type ComponentProps } from 'svelte';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { ConfigurationEditor } from '#lib/admin/configuration-editor.svelte.js';
import type { SuggestionModel } from '#lib/admin/configuration.js';
import { stagedDrafts } from '#lib/admin/recovery.js';
import { createLabelloApi, type LabelloApi } from '#lib/api/client.js';
import type { Configuration, PoseTemplateRead } from '#lib/api/contract.js';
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

it('retires a template save on account change and retires reads on loss of the admin role or exit', async () => {
	const { api, editor } = await open();
	editor.pins = ['robot-pose'];
	const pose = editor.baseline!.tasks.find((t) => t.taskId === 'robot-pose')!;
	const resource: PoseTemplateRead = {
		expectedRevision: 'one',
		currentPin: { templateId: 'pose', revision: 'pin' },
		history: {
			revisions: [{ templateId: 'pose', layout: pose.skeleton! }],
			presentation: {},
			mappings: []
		}
	};
	const reads: AbortSignal[] = [];
	let deliver!: () => void;
	let hold = false;
	api.templates.read = (_d, _t, signal) => {
		reads.push(signal);
		return hold ? new Promise(() => {}) : Promise.resolve({ ok: true, value: resource });
	};
	let sending: AbortSignal | undefined;
	api.templates.save = (_d, _t, _b, signal) => {
		sending = signal;
		return new Promise((done) => {
			deliver = () => done({ ok: true, value: resource });
		});
	};
	const catalog = [
		{ datasetId: 'robots', name: 'Robots', roles: ['data_admin' as const], totalImages: 1 }
	];
	const mounted = await render(DataHarness<ComponentProps<typeof AdminHarness>>, {
		component: AdminHarness,
		inner: { component: SchemaPanel, inner: { datasetId: 'robots' }, editor },
		api,
		userId: 'one',
		catalog
	});
	await page.getByText(pose.name, { exact: true }).click();
	await page.getByText('Point presentation', { exact: true }).click();
	await page.getByLabelText('Display label', { exact: true }).first().fill('One');
	await page.getByRole('button', { name: 'Save template' }).click();
	hold = true;
	await mounted.rerender({ userId: 'two' });
	await expect.element(page.getByText('Loading template…')).toBeVisible();
	expect(sending?.aborted).toBe(true);
	deliver();
	await expect.element(page.getByText('Template saved.')).not.toBeInTheDocument();
	await mounted.rerender({ catalog: [] });
	await expect.element(page.getByRole('region', { name: 'Pose template' })).not.toBeInTheDocument();
	expect(reads.at(-1)?.aborted).toBe(true);
	await mounted.rerender({ catalog });
	await expect.element(page.getByText('Loading template…')).toBeVisible();
	await mounted.unmount();
	expect(reads.at(-1)?.aborted).toBe(true);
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

	it('keeps the selected model constraint on a disabled pinned workflow', async () => {
		const { api, editor } = await open((config) => {
			const pose = config.tasks.find((t) => t.taskId === 'robot-pose')!;
			pose.enabled = false;
			pose.prelabelConfigIds = ['finder'];
			config.prelabelConfigs = [
				model({
					keypoints: pose.skeleton!.keypoints.map((k) => k.name),
					classMappings: [{ modelClassId: 0, classId: pose.classIds[0]! }]
				})
			];
		});
		const pose = editor.baseline!.tasks.find((t) => t.taskId === 'robot-pose')!;
		editor.pins = [pose.taskId];
		api.templates.read = () =>
			Promise.resolve({
				ok: true,
				value: {
					expectedRevision: 'one',
					currentPin: { templateId: 'pose', revision: 'pin' },
					history: {
						revisions: [{ templateId: 'pose', layout: pose.skeleton! }],
						presentation: {},
						mappings: []
					}
				}
			});
		await render(DataHarness<ComponentProps<typeof AdminHarness>>, {
			component: AdminHarness,
			inner: { component: SchemaPanel, inner: { datasetId: 'robots' }, editor },
			api,
			userId: 'admin',
			catalog: [{ datasetId: 'robots', name: 'Robots', roles: ['data_admin'], totalImages: 1 }]
		});
		await page.getByText(pose.name, { exact: true }).click();
		await page.getByLabelText('Point 1', { exact: true }).fill('renamed');
		await page.getByRole('checkbox', { name: 'Use this mapping for the new revision' }).click();
		await expect
			.element(page.getByText(/ordered point IDs must match the bound model/))
			.toBeVisible();
		await expect.element(page.getByRole('button', { name: 'Save template' })).toBeDisabled();
	});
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

describe('template edits across a local configuration save', () => {
	it.each(['presentation', 'revision', 'concurrent'] as const)(
		'preserves %s edits and checks the current template',
		async (kind) => {
			const { api, editor } = await open();
			const pose = editor.baseline!.tasks.find((t) => t.taskId === 'robot-pose')!;
			editor.pins = [pose.taskId];
			let resource: PoseTemplateRead = {
				expectedRevision: editor.baseline!.expectedRevision,
				currentPin: { templateId: 'pose', revision: 'pin' },
				history: {
					revisions: [{ templateId: 'pose', layout: pose.skeleton! }],
					presentation: {},
					mappings: []
				}
			};
			api.templates.read = () => Promise.resolve({ ok: true, value: structuredClone(resource) });
			api.configuration.save = (_dataset, body) => {
				resource = {
					...resource,
					expectedRevision: 'after-local-save',
					history:
						kind === 'concurrent'
							? {
									...resource.history,
									presentation: { [pose.skeleton!.keypoints[0]!.name]: { label: 'Someone else' } }
								}
							: resource.history
				};
				return Promise.resolve({
					ok: true,
					value: { ...body, expectedRevision: resource.expectedRevision }
				});
			};
			const write = vi.fn(() => {
				resource = { ...resource, expectedRevision: 'after-template-save' };
				return Promise.resolve({ ok: true as const, value: structuredClone(resource) });
			});
			api.templates.save = write;
			await render(DataHarness<ComponentProps<typeof AdminHarness>>, {
				component: AdminHarness,
				inner: { component: SchemaPanel, inner: { datasetId: 'robots' }, editor },
				api,
				userId: 'admin',
				catalog: [{ datasetId: 'robots', name: 'Robots', roles: ['data_admin'], totalImages: 1 }]
			});
			await page.getByText(pose.name, { exact: true }).click();
			await page.getByText('Point presentation', { exact: true }).click();
			const label = page.getByLabelText('Display label', { exact: true }).first();
			await label.fill('My staged label');
			const consent = page.getByRole('checkbox', { name: 'Use this mapping for the new revision' });
			if (kind === 'revision') {
				await page.getByLabelText('Point 1', { exact: true }).fill('renamed');
				await consent.click();
			}
			editor.staged!.tasks.find((t) => t.taskId === pose.taskId)!.name = 'Renamed workflow';
			await expect.element(page.getByRole('button', { name: 'Save template' })).toBeDisabled();
			expect(await editor.save()).toBe(true);
			await expect.element(label).toHaveValue('My staged label');
			if (kind === 'concurrent') {
				await expect
					.element(page.getByRole('button', { name: 'Reload current template' }))
					.toBeVisible();
				await expect.element(page.getByRole('button', { name: 'Save template' })).toBeDisabled();
				expect(write).not.toHaveBeenCalled();
				return;
			}
			await expect.element(page.getByText(/Configuration updated/)).toBeVisible();
			if (kind === 'revision') {
				await expect.element(consent).not.toBeChecked();
				await expect.element(page.getByRole('button', { name: 'Save template' })).toBeDisabled();
				await consent.click();
			}
			await page.getByRole('button', { name: 'Save template' }).click();
			expect(write).toHaveBeenCalledWith(
				'robots',
				pose.taskId,
				expect.objectContaining({
					expectedRevision: 'after-local-save',
					expectedPin: resource.currentPin,
					change: expect.objectContaining({ kind }) as unknown
				}),
				expect.any(AbortSignal)
			);
			await expect.element(page.getByText('Template saved.', { exact: true })).toBeVisible();
			const reread = vi.spyOn(api.templates, 'read');
			editor.receive({ ...editor.baseline!, expectedRevision: 'after-template-save' });
			await settled();
			await expect.element(page.getByRole('button', { name: 'Save template' })).toBeDisabled();
			await expect.element(page.getByText('Template saved.', { exact: true })).toBeVisible();
			expect(reread).not.toHaveBeenCalled();
		}
	);
});

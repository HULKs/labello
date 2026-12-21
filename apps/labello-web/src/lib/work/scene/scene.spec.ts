import { describe, expect, it } from 'vitest';
import type { EditorGeometry, WorkspaceItem } from '#lib/api/contract.js';
import { decodeProgress, decodeWorkspaceItem } from '#lib/api/decode.js';
import { BoxEditor } from '#lib/canvas/tools/box/editor.svelte.js';
import { PoseEditor } from '#lib/canvas/tools/pose/editor.svelte.js';
import type { BoxDraft } from '#lib/canvas/tools/box/model.js';
import type { PoseDraft } from '#lib/canvas/tools/pose/model.js';
import { poseTemplate } from '#lib/dev/workbench.js';
import progressFixture from '../../../../../../crates/labello-contract/fixtures/dataset-progress.json';
import { itemContent, sameContent, type WorkContent } from '../content.js';
import { completionCounts, progressView } from '#lib/stats/progress.js';
import { boxScene } from './box.js';
import { poseScene } from './pose.js';
import { sceneFor, type SceneInput } from './index.js';

const original = { width: 1600, height: 1200 };
const box = (x: number, y: number, width: number, height: number) =>
	({ kind: 'box', x, y, width, height }) as const;

function item(
	overrides: Omit<Partial<WorkspaceItem>, 'editor'> & { editor: Partial<WorkspaceItem['editor']> }
) {
	return {
		assignmentId: 'tab_a',
		generation: '1',
		imageId: 'frame',
		revision: 'r',
		taskId: 'task',
		variant: 'objects',
		writable: true,
		source: null,
		...overrides,
		editor: {
			annotations: [],
			blocked: [],
			capabilities: [],
			classIds: ['robot'],
			draft: null,
			history: { previous: false, forward: false },
			kindId: 'bounding_box',
			kindRevision: 1,
			preview: { datasetId: 'ds', imageId: 'frame' },
			suggestions: [],
			suppressed: [],
			template: null,
			...overrides.editor
		}
	} as WorkspaceItem;
}

function input(
	work: WorkspaceItem,
	local: WorkContent,
	kind: SceneInput['kind'] = 'annotation'
): SceneInput {
	return {
		item: work,
		kind,
		local,
		original,
		editable: true,
		labels: () => undefined,
		showSuppressed: false
	};
}

describe('scene adapters', () => {
	it('are looked up by kind ID, and nothing else', () => {
		expect(sceneFor('bounding_box')).toBe(boxScene);
		expect(sceneFor('skeleton')).toBe(poseScene);
		expect(sceneFor('polygon')).toBeUndefined();
	});

	it('focus the Objects pass object and return its edited box as the draft content', () => {
		const work = item({
			source: { kind: 'annotation', annotationId: 'a' },
			editor: {
				annotations: [
					{ annotationId: 'a', classId: 'robot', geometry: box(0.1, 0.1, 0.5, 0.5), version: 3 },
					{ annotationId: 'b', classId: 'robot', geometry: box(0.6, 0.6, 0.1, 0.1), version: 1 }
				]
			}
		});
		const local = itemContent(work, 'annotation')!.server;
		const scene = boxScene.build(input(work, local));
		expect(scene.focusId).toBe('a');
		expect(scene.draft.objects.map((object) => [object.id, object.role])).toEqual([
			['b', 'context'],
			['a', 'editable']
		]);
		const editor = new BoxEditor({ draft: scene.draft });
		editor.select(scene.focusId);
		expect(editor.deleteSelected()).toBe(false);
		const moved: BoxDraft = {
			objects: scene.draft.objects.map((object) =>
				object.id === 'a' ? { ...object, rect: { ...object.rect, x: 320 } } : object
			)
		};
		expect(boxScene.content(input(work, local), scene, moved)).toEqual(box(0.2, 0.1, 0.5, 0.5));
	});

	it('rebuild an Overview draft with its additions, so content round-trips unchanged', () => {
		const work = item({
			variant: 'overview',
			editor: {
				annotations: [
					{ annotationId: 'a', classId: 'robot', geometry: box(0.1, 0.1, 0.2, 0.2), version: 1 }
				]
			}
		});
		const local: WorkContent = {
			kind: 'overview',
			changes: [
				{ kind: 'add', annotationId: 'new', classId: 'robot', geometry: box(0.5, 0.5, 0.1, 0.1) },
				{ kind: 'remove', annotationId: 'a', expectedVersion: 1 }
			]
		};
		const scene = boxScene.build(input(work, local));
		expect(scene.canCreate).toBe(true);
		expect(scene.draft.objects.map((object) => [object.id, object.version])).toEqual([
			['new', undefined]
		]);
		const content = boxScene.content(input(work, local), scene, scene.draft);
		expect(content && sameContent(content, local)).toBe(true);
	});

	it('keep a review draft’s disposition changes and comment while annotations change', () => {
		const work = item({
			variant: 'overview',
			editor: {
				annotations: [
					{ annotationId: 'a', classId: 'robot', geometry: box(0.1, 0.1, 0.2, 0.2), version: 2 }
				],
				review: {
					targetToken: 't',
					selfReviewException: false,
					effectiveDecision: null,
					draftSequence: '0',
					versionReceipts: [],
					changes: [],
					proposal: [],
					comment: null,
					dispositions: [],
					operations: [{ action: 'addMissingObject', blocked: null }],
					returnReasons: []
				}
			}
		});
		const disposition = {
			kind: 'disposition',
			objectGroupId: 'g',
			expectedVersion: 1,
			replacement: { kind: 'exclude', reason: 'other', note: 'blurred' }
		} as const;
		const local: WorkContent = {
			kind: 'review',
			changes: [disposition],
			comment: 'Check the left edge'
		};
		const scene = boxScene.build(input(work, local, 'review'));
		expect(scene.canCreate).toBe(true);
		const edited: BoxDraft = {
			objects: scene.draft.objects.map((object) => ({
				...object,
				rect: { ...object.rect, x: 320 }
			}))
		};
		expect(boxScene.content(input(work, local, 'review'), scene, edited)).toEqual({
			kind: 'review',
			comment: 'Check the left edge',
			changes: [
				disposition,
				{
					kind: 'annotation',
					change: {
						kind: 'edit',
						annotationId: 'a',
						expectedVersion: 2,
						geometry: box(0.2, 0.1, 0.2, 0.2)
					}
				}
			]
		});
	});

	it('draw a reviewed object in the Objects pass and propose changes to it alone', () => {
		const boxes = item({
			source: { kind: 'annotation', annotationId: 'a' },
			editor: {
				annotations: [
					{ annotationId: 'a', classId: 'robot', geometry: box(0.1, 0.1, 0.2, 0.2), version: 2 },
					{ annotationId: 'b', classId: 'robot', geometry: box(0.6, 0.6, 0.1, 0.1), version: 1 }
				]
			}
		});
		const local: WorkContent = { kind: 'review', changes: [], comment: null };
		const scene = boxScene.build(input(boxes, local, 'review'));
		expect(scene.focusId).toBe('a');
		expect(scene.draft.objects.map((object) => [object.id, object.role])).toEqual([
			['a', 'editable'],
			['b', 'context']
		]);
		const moved: BoxDraft = {
			objects: scene.draft.objects.map((object) => ({
				...object,
				rect: { ...object.rect, x: object.rect.x + 160 }
			}))
		};
		expect(boxScene.content(input(boxes, local, 'review'), scene, moved)).toMatchObject({
			kind: 'review',
			changes: [{ change: { kind: 'edit', annotationId: 'a', expectedVersion: 2 } }]
		});

		const boxEditor = new BoxEditor({ draft: scene.draft });
		boxEditor.select(scene.focusId);
		expect(boxEditor.deleteSelected()).toBe(true);
		expect(boxScene.content(input(boxes, local, 'review'), scene, boxEditor.draft)).toMatchObject({
			changes: [{ change: { kind: 'remove', annotationId: 'a', expectedVersion: 2 } }]
		});

		const geometry: EditorGeometry = {
			kind: 'pose',
			templateRevision: poseTemplate.revision,
			slots: [
				{ state: 'absent' },
				{ state: 'positioned', x: 0.5, y: 0.3 },
				...Array.from({ length: 3 }, () => ({ state: 'unanswered' as const }))
			]
		};
		const poses = item({
			source: { kind: 'annotation', annotationId: 'p' },
			editor: {
				kindId: 'skeleton',
				template: poseTemplate,
				annotations: [
					{ annotationId: 'p', classId: 'robot', geometry, version: 1 },
					{ annotationId: 'q', classId: 'robot', geometry, version: 1 }
				]
			}
		});
		const reviewed = poseScene.build(input(poses, local, 'review'));
		expect(reviewed.focusId).toBe('p');
		expect(reviewed.draft.objects.map((object) => object.role)).toEqual(['editable', 'context']);
		expect(poseScene.content(input(poses, local, 'review'), reviewed, reviewed.draft)).toEqual(
			local
		);
	});

	it('keep Not present answers of a pose in the Objects pass (D09)', () => {
		const geometry: EditorGeometry = {
			kind: 'pose',
			templateRevision: poseTemplate.revision,
			slots: [
				{ state: 'absent' },
				{ state: 'positioned', x: 0.5, y: 0.3 },
				{ state: 'absent' },
				{ state: 'unanswered' },
				{ state: 'unanswered' }
			]
		};
		const work = item({
			source: { kind: 'annotation', annotationId: 'p' },
			editor: {
				kindId: 'skeleton',
				template: poseTemplate,
				annotations: [{ annotationId: 'p', classId: 'robot', geometry, version: 1 }]
			}
		});
		const scene = poseScene.build(input(work, geometry));
		expect(scene.focusId).toBe('p');
		expect(poseScene.content(input(work, geometry), scene, scene.draft)).toEqual(geometry);
	});

	it('allows editing a guide pose in Overview but only deleting a discovery', () => {
		const geometry: EditorGeometry = {
			kind: 'pose',
			templateRevision: poseTemplate.revision,
			slots: poseTemplate.keypoints.map(() => ({ state: 'positioned', x: 0.5, y: 0.3 }))
		};
		const work = decodeWorkspaceItem(
			item({
				variant: 'overview',
				editor: {
					kindId: 'skeleton',
					template: poseTemplate,
					guidePoseIds: ['linked'],
					annotations: [
						{ annotationId: 'linked', classId: 'robot', geometry, version: 1 },
						{ annotationId: 'extra', classId: 'robot', geometry, version: 1 }
					]
				}
			})
		);
		const scene = poseScene.build(input(work, { kind: 'overview', changes: [] }));
		const editor = new PoseEditor({ draft: scene.draft });
		editor.select('linked');
		expect(editor.canEdit).toBe(true);
		expect(editor.canDeletePose).toBe(false);
		expect(editor.deletePose()).toBe(false);
		editor.select('extra');
		expect(editor.deletePose()).toBe(true);
	});

	it('pin the template on an empty Overview so a first answer creates a pose (D10)', () => {
		const work = item({
			variant: 'overview',
			editor: { kindId: 'skeleton', template: poseTemplate }
		});
		const local: WorkContent = { kind: 'overview', changes: [] };
		const scene = poseScene.build(input(work, local));
		expect(scene.canCreate).toBe(true);
		expect(scene.draft.pin).toBe(poseTemplate.revision);
		const created: PoseDraft = {
			...scene.draft,
			objects: [
				{
					id: 'new',
					classId: 'robot',
					role: 'editable',
					template: poseTemplate.revision,
					slots: [
						{ state: 'absent' },
						...Array.from({ length: 4 }, () => ({ state: 'unanswered' as const }))
					]
				}
			]
		};
		const content = poseScene.content(input(work, local), scene, created);
		expect(content?.kind).toBe('overview');
		const [change] = content?.kind === 'overview' ? content.changes : [];
		expect(change).toMatchObject({ kind: 'add', annotationId: 'new' });
		expect(
			change?.kind === 'add' && change.geometry.kind === 'pose' && change.geometry.slots[0]
		).toEqual({
			state: 'absent'
		});
	});

	it('draw a conversion’s frozen source box under the pose being made', () => {
		const work = item({
			source: { kind: 'migration', objectGroupId: 'g' },
			editor: {
				kindId: 'skeleton',
				template: poseTemplate,
				guide: {
					annotation: {
						annotationId: 'guide',
						classId: 'robot',
						geometry: box(0.2, 0.2, 0.1, 0.3),
						version: 1
					},
					deleted: false,
					disposition: { objectGroupId: 'g', version: 1, status: { kind: 'pending' } },
					frozenGeometry: box(0.2, 0.2, 0.1, 0.3),
					frozenVersion: 1,
					outputId: 'out',
					requiresReconciliation: false
				}
			}
		});
		const local = itemContent(work, 'annotation')!.server;
		const scene = poseScene.build(input(work, local));
		expect(scene.focusId).toBe('out');
		expect(scene.guides?.objects).toEqual([
			{
				id: 'guide:guide',
				classId: 'robot',
				role: 'guide',
				rect: { x: 320, y: 240, width: 160, height: 360 }
			}
		]);
	});
});

describe('a pose placed on an excluded box in review', () => {
	const disposition = {
		objectGroupId: 'g',
		version: 2,
		status: { kind: 'excluded' as const, reason: 'other' as const, note: 'Too dark' }
	};
	const excluded = item({
		source: { kind: 'migration', objectGroupId: 'g' },
		editor: {
			kindId: 'skeleton',
			template: poseTemplate,
			guide: {
				annotation: {
					annotationId: 'b',
					classId: 'robot',
					geometry: box(0, 0, 0.5, 0.5),
					version: 1
				},
				deleted: false,
				disposition,
				frozenGeometry: box(0, 0, 0.5, 0.5),
				frozenVersion: 1,
				outputId: 'reserved',
				requiresReconciliation: false
			},
			review: { dispositions: [disposition], operations: [] } as never
		}
	});
	const reason = {
		kind: 'disposition' as const,
		objectGroupId: 'g',
		expectedVersion: 2,
		replacement: { kind: 'exclude' as const, reason: 'invalidSourceBox' as const, note: null }
	};

	it('retains the incomplete correction after clearing the only placed point', () => {
		const given = input(excluded, { kind: 'review', changes: [], comment: 'check' }, 'review');
		const scene = poseScene.build(given);
		const editor = new PoseEditor({ draft: scene.draft });
		editor.image = original;
		editor.select(scene.focusId);
		expect(editor.deletePose()).toBe(false);
		expect(editor.show(1)).toBe(true);
		const proposal = poseScene.content(given, scene, editor.draft)!;
		editor.selectSlot(1);
		expect(editor.deleteSelected()).toBe(true);
		const cleared = poseScene.content({ ...given, local: proposal }, scene, editor.draft)!;
		expect(cleared).toMatchObject({
			kind: 'review',
			comment: 'check',
			changes: [{ kind: 'disposition', replacement: { kind: 'skeleton' } }]
		});
		expect(poseScene.unfinished?.(cleared)).toBe('Place at least one point.');
		expect(editor.markNotPresent()).toBe(false);
		editor.selectSlot(0);
		expect(editor.markNotPresent()).toBe(true);
		const partial = poseScene.content(given, scene, editor.draft)!;
		expect(poseScene.build({ ...given, local: partial }).draft.objects[0]?.slots[0]).toEqual({
			state: 'absent'
		});
	});

	it('replaces the box’s disposition instead of adding an annotation', () => {
		const given = input(excluded, { kind: 'review', changes: [reason], comment: null }, 'review');
		const scene = poseScene.build(given);
		expect(scene.focusId).toBe('reserved');
		// Untouched: the changed reason stays.
		expect(poseScene.content(given, scene, scene.draft)).toMatchObject({ changes: [reason] });
		const draft = {
			...scene.draft,
			objects: scene.draft.objects.map((object) => ({
				...object,
				slots: object.slots.map((slot, index) =>
					index === 1 ? { state: 'positioned' as const, point: { x: 160, y: 120 } } : slot
				)
			}))
		};
		const content = poseScene.content(given, scene, draft);
		expect(content).toMatchObject({
			kind: 'review',
			changes: [
				{
					kind: 'disposition',
					objectGroupId: 'g',
					expectedVersion: 2,
					replacement: { kind: 'skeleton', geometry: { kind: 'pose' } }
				}
			]
		});
		// The saved draft draws the same pose again.
		const again = poseScene.build(input(excluded, content!, 'review'));
		expect(again.draft.objects[0]?.slots[1]).toEqual({
			state: 'positioned',
			point: { x: 160, y: 120 }
		});
	});
});

describe('touchline counts', () => {
	it('decode the recorded progress reads and fold three or more workflows left together', () => {
		const reads = (progressFixture as unknown[]).map(decodeProgress);
		expect(progressView(reads[0]).sample).toBeNull();
		const ready = reads.find((entry) => entry.status === 'ready' && entry.sample.indexedImages > 0);
		expect(progressView(ready).updating).toBe(false);
		if (ready?.status !== 'ready') throw new Error('the fixture has a ready progress read');
		const previous = {
			...ready.sample,
			indexedImages: 23,
			completeImages: 4,
			unknownImages: 2,
			noEnabledWorkflows: 0,
			remainingHistogram: [4, 3, 2, 1, 5],
			outsideFullCoverage: 6
		};
		const view = progressView({ status: 'building', previous });
		expect(view.updating).toBe(true);
		expect(view.sample && completionCounts(view.sample)).toEqual({
			indexed: 23,
			unknown: 2,
			unconfigured: 0,
			done0: 4,
			done1: 3,
			done2: 2,
			done3: 6,
			out: 6
		});
	});

	it('reject a progress read without a known status', () => {
		expect(() => decodeProgress({ status: 'later' })).toThrow();
	});
});

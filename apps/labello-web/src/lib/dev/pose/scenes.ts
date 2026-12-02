/**
 * Synthetic pose and comparison scenes for the development harnesses. The
 * golden pose vectors are the base, so Playwright can address points by the
 * same original-pixel coordinates the unit tests use.
 */
import type { EditorAnnotation, EditorSlot, ReviewWorkspace } from '#lib/api/contract.js';
import { poseVectors } from '#lib/canvas/golden/pose-vectors.js';
import type { PoseDraft } from '#lib/canvas/tools/pose/model.js';
import { templateFromWire, type PoseTemplate } from '#lib/canvas/tools/pose/template.js';

export const poseHarnessClasses = [
	{ id: 'ball', name: 'Ball' },
	{ id: 'robot', name: 'Robot' },
	{ id: 'goal-post', name: 'Goal post' }
];

/** Labels as the configuration says them now; a label edit never changes a revision. */
export const goldenTemplate = templateFromWire(
	poseVectors.template,
	(id) => poseVectors.labels[id]
) as PoseTemplate;

/**
 * An older revision of the same template, still pinned by an existing pose:
 * three slots and one bone that the current revision does not have.
 */
export const olderTemplate = templateFromWire(
	{
		revision: 'golden-pose-r0',
		keypoints: ['nose', 'neck', 'tail'],
		required: [],
		edges: [
			['nose', 'neck'],
			['neck', 'tail']
		],
		allowHidden: true,
		allowAbsent: true
	},
	(id) => ({ ...poseVectors.labels, tail: 'Tail' })[id]
) as PoseTemplate;

export type PoseScene = 'golden' | 'empty' | 'pinned' | 'suggested';

export function poseScene(scene: PoseScene): PoseDraft {
	const base = { templates: [goldenTemplate], pin: goldenTemplate.revision };
	switch (scene) {
		case 'empty':
			return { ...base, objects: [] };
		case 'golden':
			return { ...base, objects: structuredClone(poseVectors.poses) };
		case 'suggested':
			return {
				...base,
				objects: structuredClone(poseVectors.poses).map((object) =>
					object.id === 'b' ? { ...object, role: 'suggested' } : object
				)
			};
		case 'pinned':
			return {
				templates: [goldenTemplate, olderTemplate],
				pin: goldenTemplate.revision,
				objects: [
					{
						id: 'old',
						classId: 'robot',
						role: 'editable',
						version: 7,
						template: olderTemplate.revision,
						link: { kind: 'imported', label: 'COCO keypoints import' },
						slots: [
							{ state: 'positioned', point: { x: 300, y: 300 } },
							{ state: 'positioned', point: { x: 300, y: 500 } },
							{ state: 'occluded', point: { x: 300, y: 700 } }
						]
					},
					{
						id: 'new',
						classId: 'robot',
						role: 'editable',
						version: 1,
						template: goldenTemplate.revision,
						link: { kind: 'companion', label: 'Robot 1 box in Robot boxes' },
						slots: [
							{ state: 'positioned', point: { x: 900, y: 300 } },
							{ state: 'positioned', point: { x: 900, y: 500 } },
							{ state: 'positioned', point: { x: 800, y: 700 } },
							{ state: 'absent' }
						]
					}
				]
			};
	}
}

const W = 1600;
const H = 1200;
const box = (x: number, y: number, width: number, height: number) => ({
	kind: 'box' as const,
	x: x / W,
	y: y / H,
	width: width / W,
	height: height / H
});
const pose = (slots: EditorSlot[]) => ({
	kind: 'pose' as const,
	templateRevision: goldenTemplate.revision,
	slots
});
const at = (state: 'positioned' | 'occluded', x: number, y: number): EditorSlot => ({
	state,
	x: x / W,
	y: y / H
});

/** A corrected submission: one box resized, one added, one removed, one pose edited. */
export const comparisonOriginals: EditorAnnotation[] = [
	{ annotationId: 'r1', classId: 'robot', version: 2, geometry: box(470, 330, 212, 372) },
	{ annotationId: 'r3', classId: 'robot', version: 1, geometry: box(1000, 420, 160, 330) },
	{ annotationId: 'b1', classId: 'ball', version: 1, geometry: box(760, 820, 56, 56) },
	{
		annotationId: 'p1',
		classId: 'robot',
		version: 4,
		geometry: pose([
			at('positioned', 300, 300),
			at('positioned', 300, 420),
			{ state: 'unanswered' },
			at('positioned', 360, 560)
		])
	}
];

const editedPose = pose([
	at('positioned', 324, 300),
	at('occluded', 300, 420),
	{ state: 'absent' },
	at('positioned', 360, 560)
]);

export const comparisonReview: Pick<ReviewWorkspace, 'changes' | 'proposal' | 'dispositions'> = {
	changes: [
		{
			kind: 'annotation',
			change: {
				kind: 'edit',
				annotationId: 'r1',
				expectedVersion: 2,
				geometry: box(470, 330, 212, 404)
			}
		},
		{
			kind: 'annotation',
			change: {
				kind: 'add',
				annotationId: 'r2',
				classId: 'robot',
				geometry: box(136, 192, 68, 120)
			}
		},
		{ kind: 'annotation', change: { kind: 'remove', annotationId: 'r3', expectedVersion: 1 } },
		{
			kind: 'annotation',
			change: { kind: 'edit', annotationId: 'p1', expectedVersion: 4, geometry: editedPose }
		}
	],
	proposal: [
		{ annotationId: 'r1', classId: 'robot', geometry: box(470, 330, 212, 404) },
		{ annotationId: 'b1', classId: 'ball', geometry: box(760, 820, 56, 56) },
		{ annotationId: 'p1', classId: 'robot', geometry: editedPose },
		{ annotationId: 'r2', classId: 'robot', geometry: box(136, 192, 68, 120) }
	],
	dispositions: []
};

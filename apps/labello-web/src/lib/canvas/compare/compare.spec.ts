import { describe, expect, it } from 'vitest';
import type { EditorAnnotation, EditorSlot, ReviewWorkspace } from '#lib/api/contract.js';
import { poseVectors } from '../golden/pose-vectors.js';
import { templateCatalog, templateFromWire } from '../tools/pose/template.js';
import { comparisonScene, describeComparison, objectBounds } from './scene.js';
import { ComparisonState } from './state.svelte.js';

const original = { width: 1000, height: 500 };
const template = templateFromWire(poseVectors.template, (id) => poseVectors.labels[id])!;
const context = { original, templates: templateCatalog([template]) };
const className = (id: string) => ({ robot: 'Robot', ball: 'Ball' })[id];

const pose = (slots: EditorSlot[]) => ({
	kind: 'pose' as const,
	templateRevision: template.revision,
	slots
});

const originals: EditorAnnotation[] = [
	{
		annotationId: 'r1',
		classId: 'robot',
		version: 2,
		geometry: { kind: 'box', x: 0.2, y: 0.2, width: 0.1, height: 0.372 }
	},
	{
		annotationId: 'r3',
		classId: 'robot',
		version: 1,
		geometry: { kind: 'box', x: 0.5, y: 0.5, width: 0.1, height: 0.1 }
	},
	{
		annotationId: 'b1',
		classId: 'ball',
		version: 1,
		geometry: { kind: 'box', x: 0.7, y: 0.7, width: 0.05, height: 0.1 }
	},
	{
		annotationId: 'p1',
		classId: 'robot',
		version: 4,
		geometry: pose([
			{ state: 'positioned', x: 0.1, y: 0.1 },
			{ state: 'positioned', x: 0.1, y: 0.2 },
			{ state: 'unanswered' },
			{ state: 'positioned', x: 0.2, y: 0.3 }
		])
	}
];

const editedPose = pose([
	{ state: 'positioned', x: 0.112, y: 0.1 },
	{ state: 'occluded', x: 0.1, y: 0.2 },
	{ state: 'absent' },
	{ state: 'positioned', x: 0.2, y: 0.3 }
]);

const review: Pick<ReviewWorkspace, 'changes' | 'proposal' | 'dispositions'> = {
	changes: [
		{
			kind: 'annotation',
			change: {
				kind: 'edit',
				annotationId: 'r1',
				expectedVersion: 2,
				geometry: { kind: 'box', x: 0.2, y: 0.2, width: 0.1, height: 0.404 }
			}
		},
		{
			kind: 'annotation',
			change: {
				kind: 'add',
				annotationId: 'r2',
				classId: 'robot',
				geometry: { kind: 'box', x: 0.068, y: 0.192, width: 0.034, height: 0.12 }
			}
		},
		{ kind: 'annotation', change: { kind: 'remove', annotationId: 'r3', expectedVersion: 1 } },
		{
			kind: 'annotation',
			change: { kind: 'edit', annotationId: 'p1', expectedVersion: 4, geometry: editedPose }
		},
		{
			kind: 'disposition',
			objectGroupId: 'g7',
			expectedVersion: 1,
			replacement: { kind: 'exclude', reason: 'objectNotPresent' }
		}
	],
	proposal: [
		{
			annotationId: 'r1',
			classId: 'robot',
			geometry: { kind: 'box', x: 0.2, y: 0.2, width: 0.1, height: 0.404 }
		},
		{ annotationId: 'b1', classId: 'ball', geometry: originals[2]!.geometry },
		{ annotationId: 'p1', classId: 'robot', geometry: editedPose },
		{
			annotationId: 'r2',
			classId: 'robot',
			geometry: { kind: 'box', x: 0.068, y: 0.192, width: 0.034, height: 0.12 }
		}
	],
	dispositions: [{ objectGroupId: 'g7', version: 1, status: { kind: 'pending' } }]
};

describe('comparison scene', () => {
	const scene = comparisonScene({ originals, review }, context, className);

	it('takes statuses from the change list and geometry from the proposal', () => {
		expect(scene.objects.map((object) => [object.id, object.name, object.status])).toEqual([
			['r1', 'Robot 1', 'edited'],
			['r3', 'Robot 2', 'removed'],
			['b1', 'Ball 1', 'unchanged'],
			['p1', 'Robot 3', 'edited'],
			['r2', 'Robot 4', 'added']
		]);
		const removed = scene.objects[1]!;
		expect(removed.original).toBeDefined();
		expect(removed.proposed).toBeUndefined();
		expect(scene.objects[3]!.proposed).toMatchObject({ kind: 'pose', template });
		expect(scene.objects.some((object) => object.unreadable)).toBe(false);
	});

	it('describes box and pose changes in compact and spoken words', () => {
		expect(scene.changes.map((change) => [change.kind, change.name, change.words.detail])).toEqual([
			['edited', 'Robot 1', 'Height 186 → 202 px'],
			['added', 'Robot 4', '34 × 60 at 68, 96'],
			['removed', 'Robot 2', '100 × 50 at 500, 250'],
			[
				'edited',
				'Robot 3',
				'Nose moved 12 px, Neck Visible → Occluded, Left hand Unanswered → Not present'
			],
			['disposition', 'Source box 1', 'Pending → Excluded: Object not present']
		]);
		expect(scene.changes[0]!.words.spoken).toBe('height from 186 to 202 pixels');
		expect(scene.changes[3]!.words.spoken).toContain('Neck from visible to occluded');
	});

	it('names the view and every change on the canvas description', () => {
		const text = describeComparison(scene, 'overlay');
		expect(text).toMatch(
			/^Showing proposed geometry, with the original dotted behind changed objects\. 5 changes:/
		);
		expect(text).toContain('Added Robot 4, 34 by 60 pixels at 68, 96');
		expect(describeComparison({ objects: [], changes: [] }, 'original')).toBe(
			'Showing the submission before correction. No changes. The proposal matches the submission.'
		);
	});

	it('keeps a pose whose pin is unknown listed but undrawn', () => {
		const unknown = comparisonScene(
			{ originals, review },
			{ original, templates: templateCatalog([]) },
			className
		);
		const p1 = unknown.objects.find((object) => object.id === 'p1')!;
		expect(p1.unreadable).toBe(true);
		expect(p1.original).toBeUndefined();
		expect(unknown.changes[3]!.name).toBe('Robot 3');
	});

	it('marks a disposition correction under the same annotation ID as edited', () => {
		// The server keeps the reserved skeleton ID when a reviewer replaces an
		// annotated migration skeleton: no annotation change, same ID.
		const migrated = pose([
			{ state: 'positioned', x: 0.3, y: 0.3 },
			{ state: 'positioned', x: 0.3, y: 0.4 },
			{ state: 'absent' },
			{ state: 'unanswered' }
		]);
		const corrected = pose([
			{ state: 'positioned', x: 0.33, y: 0.3 },
			{ state: 'positioned', x: 0.3, y: 0.4 },
			{ state: 'absent' },
			{ state: 'unanswered' }
		]);
		const same = comparisonScene(
			{
				originals: [{ annotationId: 's1', classId: 'robot', version: 3, geometry: migrated }],
				review: {
					changes: [
						{
							kind: 'disposition',
							objectGroupId: 'g1',
							expectedVersion: 1,
							replacement: { kind: 'skeleton', geometry: corrected }
						}
					],
					proposal: [{ annotationId: 's1', classId: 'robot', geometry: corrected }],
					dispositions: [{ objectGroupId: 'g1', version: 1, status: { kind: 'pending' } }]
				}
			},
			context,
			className
		);
		const [s1] = same.objects;
		expect(s1).toMatchObject({ id: 's1', status: 'edited' });
		expect(s1!.original).toMatchObject({ kind: 'pose' });
		expect(s1!.proposed).toMatchObject({ kind: 'pose' });
		expect(s1!.original).not.toEqual(s1!.proposed);
		// Key order on the wire does not make identical content an edit.
		const reordered = comparisonScene(
			{
				originals: [{ annotationId: 's1', classId: 'robot', version: 3, geometry: migrated }],
				review: {
					changes: [],
					proposal: [
						{
							geometry: {
								slots: migrated.slots,
								templateRevision: migrated.templateRevision,
								kind: 'pose'
							},
							classId: 'robot',
							annotationId: 's1'
						}
					],
					dispositions: []
				}
			},
			context,
			className
		);
		expect(reordered.objects[0]!.status).toBe('unchanged');
	});

	it('brings changed objects into view by their geometry', () => {
		expect(objectBounds(scene.objects[0]!)).toEqual({ x: 200, y: 100, width: 100, height: 202 });
		expect(objectBounds(scene.objects[3]!)).toMatchObject({ x: 100, y: 50 });
	});
});

describe('comparison toggle', () => {
	it('defaults to the overlay and switches to the original and back with O', () => {
		const state = new ComparisonState();
		expect(state.mode).toBe('overlay');
		state.toggleOriginal();
		expect(state.mode).toBe('original');
		state.toggleOriginal();
		expect(state.mode).toBe('overlay');
		state.set('proposed');
		state.toggleOriginal();
		state.toggleOriginal();
		expect(state.mode).toBe('proposed');
	});
});

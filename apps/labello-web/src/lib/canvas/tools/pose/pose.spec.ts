import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { EditorAnnotation, EditorSlot } from '#lib/api/contract.js';
import { poseVectors, type PoseStep } from '../../golden/pose-vectors.js';
import { fitView, transformOf, visibleImageRect } from '../../transform.js';
import type { ToolFrame } from '../../types.js';
import {
	poseChangesFrom,
	poseDraftFromProjection,
	poseFromWire,
	poseToWire,
	posesFromAnnotations,
	slotFromWire,
	slotToWire
} from './codec.js';
import { PoseEditor, type PoseChange } from './editor.svelte.js';
import { poseHitTest } from './hit-test.js';
import type { PoseDraft, PoseSlot } from './model.js';
import { answerSlot, createPose, nextOpenSlot } from './reducer.js';
import { canAnswer, poseProgress, templateCatalog, templateFromWire } from './template.js';

const { image, container } = poseVectors;
const template = templateFromWire(poseVectors.template, (id) => poseVectors.labels[id])!;
const templates = templateCatalog([template]);

function frame(): ToolFrame {
	const transform = transformOf(fitView(container, image), container, image);
	return { image, container, transform, visible: visibleImageRect(transform, container, image) };
}

function editorFor(draft: Partial<PoseDraft> = {}, options: { canCreate?: boolean } = {}) {
	const changes: PoseChange[] = [];
	let next = 0;
	const editor = new PoseEditor({
		draft: { objects: [], templates: [template], pin: template.revision, ...draft },
		classId: 'robot',
		canCreate: options.canCreate ?? true,
		className: (id) => ({ robot: 'Robot', ball: 'Ball' })[id],
		newId: () => `new-${++next}`,
		onChange: (change) => changes.push(change)
	});
	editor.image = image;
	return { editor, changes };
}

/** Replays a golden step through the editor exactly as the point list and canvas would. */
function step(editor: PoseEditor, action: PoseStep) {
	const f = frame();
	if ('select' in action) editor.selectSlot(action.select);
	else if ('absent' in action) editor.markNotPresent();
	else if ('occlude' in action) editor.toggleOccluded();
	else if ('clear' in action) editor.clearSlot(editor.activeSlot!);
	else {
		const pointer = { point: action.place, pointer: 'mouse' as const };
		expect(editor.pointerDown(pointer, f)).toBe(true);
		editor.pointerUp(pointer, f);
	}
}

function wireSlots(editor: PoseEditor): EditorSlot[] | null {
	const object = editor.draft.objects[0];
	return object ? poseToWire(object, image)!.slots : null;
}

describe('pose template pins', () => {
	it('reads the pinned template with labels and index edges', () => {
		expect(template).toMatchObject({
			revision: 'golden-pose-r1',
			allowOccluded: true,
			allowAbsent: true,
			edges: [
				[0, 1],
				[1, 2],
				[1, 3]
			]
		});
		expect(template.slots.map((slot) => [slot.label, slot.required])).toEqual([
			['Nose', false],
			['Neck', true],
			['Left hand', false],
			['Right hand', false]
		]);
	});

	it('refuses layouts it cannot trust', () => {
		const wire = poseVectors.template;
		expect(templateFromWire({ ...wire, keypoints: [] })).toBeUndefined();
		expect(templateFromWire({ ...wire, keypoints: ['a', 'a'] })).toBeUndefined();
		expect(templateFromWire({ ...wire, required: ['elbow'] })).toBeUndefined();
		expect(templateFromWire({ ...wire, edges: [['nose', 'elbow']] })).toBeUndefined();
		expect(templateFromWire({ ...wire, edges: [['nose', 'nose']] })).toBeUndefined();
		expect(templateFromWire({ ...wire, revision: '' })).toBeUndefined();
	});

	it('offers Not present only for optional slots of layouts that allow it', () => {
		expect(canAnswer(template, 0, 'absent')).toBe(true);
		expect(canAnswer(template, 1, 'absent')).toBe(false);
		const strict = templateFromWire({
			...poseVectors.template,
			allowAbsent: false,
			allowHidden: false
		})!;
		expect(canAnswer(strict, 0, 'absent')).toBe(false);
		expect(canAnswer(strict, 0, 'occluded')).toBe(false);
		expect(canAnswer(strict, 0, 'positioned')).toBe(true);
	});

	it('counts completion as every slot answered and required slots placed', () => {
		const p = (x: number): PoseSlot => ({ state: 'positioned', point: { x, y: x } });
		expect(poseProgress(template, [p(1), p(2), { state: 'absent' }, p(3)])).toMatchObject({
			answered: 4,
			complete: true
		});
		expect(
			poseProgress(template, [p(1), { state: 'absent' }, { state: 'absent' }, p(3)])
		).toMatchObject({ answered: 4, complete: false, blocking: 1 });
		expect(poseProgress(template, [p(1), p(2), { state: 'unanswered' }, p(3)])).toMatchObject({
			answered: 3,
			complete: false,
			blocking: 2
		});
	});
});

describe('pose codec', () => {
	it('maps the four slot states one to one', () => {
		const wire: EditorSlot[] = [
			{ state: 'positioned', x: 0.25, y: 0.5 },
			{ state: 'occluded', x: 0.5, y: 0.25 },
			{ state: 'absent' },
			{ state: 'unanswered' }
		];
		const slots = wire.map((slot) => slotFromWire(slot, image)!);
		expect(slots).toEqual([
			{ state: 'positioned', point: { x: 400, y: 600 } },
			{ state: 'occluded', point: { x: 800, y: 300 } },
			{ state: 'absent' },
			{ state: 'unanswered' }
		]);
		expect(slots.map((slot) => slotToWire(slot, image))).toEqual(wire);
	});

	it('never infers absent from unanswered or the reverse', () => {
		expect(slotFromWire({ state: 'absent' }, image)).not.toEqual(
			slotFromWire({ state: 'unanswered' }, image)
		);
		expect(slotToWire({ state: 'unanswered' }, image)).toEqual({ state: 'unanswered' });
		expect(slotToWire({ state: 'absent' }, image)).toEqual({ state: 'absent' });
	});

	it('rejects coordinates outside the normalized range and unknown states', () => {
		expect(slotFromWire({ state: 'positioned', x: 1.1, y: 0 }, image)).toBeUndefined();
		expect(slotFromWire({ state: 'occluded', x: Number.NaN, y: 0 }, image)).toBeUndefined();
		expect(slotFromWire({ state: 'hidden' } as unknown as EditorSlot, image)).toBeUndefined();
		expect(slotToWire({ state: 'positioned', point: { x: -5, y: 0 } }, image)).toBeUndefined();
	});

	it('reads a pose only against the revision it pinned, with every slot', () => {
		const slots: EditorSlot[] = [
			{ state: 'absent' },
			{ state: 'positioned', x: 0.5, y: 0.5 },
			{ state: 'unanswered' },
			{ state: 'unanswered' }
		];
		const geometry = { kind: 'pose' as const, templateRevision: 'golden-pose-r1', slots };
		expect(poseFromWire(geometry, templates, image)?.template).toBe(template);
		expect(
			poseFromWire({ ...geometry, templateRevision: 'current-config' }, templates, image)
		).toBeUndefined();
		expect(poseFromWire({ ...geometry, slots: slots.slice(1) }, templates, image)).toBeUndefined();
		// A partial draft may hold a required slot as absent: it decodes and round-trips.
		const required = poseFromWire(
			{ ...geometry, slots: [slots[1]!, { state: 'absent' }, slots[2]!, slots[3]!] },
			templates,
			image
		);
		expect(required?.slots[1]).toEqual({ state: 'absent' });
		const strict = templateFromWire({
			...poseVectors.template,
			revision: 'strict',
			allowHidden: false
		})!;
		expect(
			poseFromWire(
				{
					...geometry,
					templateRevision: 'strict',
					slots: [{ state: 'occluded', x: 0, y: 0 }, ...slots.slice(1)]
				},
				templateCatalog([strict]),
				image
			)
		).toBeUndefined();
	});

	it('round-trips the package 16 four-state drafts exactly as the projection maps them', () => {
		const fixture = readFileSync(
			new URL(
				'../../../../../../../crates/labello-domain/tests/fixtures/pose-v4.jsonl',
				import.meta.url
			),
			'utf8'
		);
		const drafts: { slots: { state: string; point?: { x: number; y: number } }[] }[] = [];
		let layout:
			| {
					keypoints: { name: string; required: boolean }[];
					edges: { from: string; to: string }[];
					allowHidden: boolean;
					allowAbsent: boolean;
			  }
			| undefined;
		for (const line of fixture.split('\n').filter(Boolean)) {
			const event = JSON.parse(line) as {
				pose?: { kind: string; revision?: { layout: typeof layout }; drafts?: typeof drafts };
			};
			if (event.pose?.kind === 'assignment') layout ??= event.pose.revision!.layout;
			if (event.pose?.kind === 'drafts') drafts.push(...event.pose.drafts!);
		}
		expect(layout && drafts.length).toBeTruthy();
		const pinned = templateFromWire({
			revision: 'fixture',
			keypoints: layout!.keypoints.map((slot) => slot.name),
			required: layout!.keypoints.filter((slot) => slot.required).map((slot) => slot.name),
			edges: layout!.edges.map((edge) => [edge.from, edge.to]),
			allowHidden: layout!.allowHidden,
			allowAbsent: layout!.allowAbsent
		})!;
		const states = new Set<string>();
		for (const draft of drafts) {
			// `labello-storage` projection: Positioned(p) -> {state, x, y}; Absent; Unanswered.
			const wire = draft.slots.map((slot) =>
				slot.point ? { state: slot.state, x: slot.point.x, y: slot.point.y } : { state: slot.state }
			) as EditorSlot[];
			const decoded = poseFromWire(
				{ kind: 'pose', templateRevision: 'fixture', slots: wire },
				templateCatalog([pinned]),
				image
			)!;
			expect(decoded).toBeDefined();
			const encoded = poseToWire(
				{ id: 'p', classId: 'c', role: 'editable', template: 'fixture', slots: decoded.slots },
				image
			)!;
			encoded.slots.forEach((slot, index) => {
				const expected = wire[index]!;
				states.add(slot.state);
				expect(slot.state).toBe(expected.state);
				if ('x' in expected && 'x' in slot) {
					expect(slot.x).toBeCloseTo(expected.x, 12);
					expect(slot.y).toBeCloseTo(expected.y, 12);
				}
			});
		}
		expect([...states].sort()).toEqual(['absent', 'occluded', 'positioned', 'unanswered']);
	});

	it('builds a draft from the projection pinned to the assignment template', () => {
		const annotations: EditorAnnotation[] = [
			{
				annotationId: 'p',
				classId: 'robot',
				version: 3,
				geometry: {
					kind: 'pose',
					templateRevision: 'golden-pose-r1',
					slots: [
						{ state: 'positioned', x: 0.25, y: 0.25 },
						{ state: 'occluded', x: 0.5, y: 0.5 },
						{ state: 'absent' },
						{ state: 'unanswered' }
					]
				}
			},
			{
				annotationId: 'b',
				classId: 'robot',
				version: 1,
				geometry: { kind: 'box', x: 0, y: 0, width: 0.1, height: 0.1 }
			},
			{
				annotationId: 'stale',
				classId: 'robot',
				version: 1,
				geometry: { kind: 'pose', templateRevision: 'other', slots: [{ state: 'absent' }] }
			}
		];
		const result = poseDraftFromProjection({ annotations, template: poseVectors.template }, image, {
			labels: (id) => poseVectors.labels[id]
		});
		expect(result.unreadable).toEqual(['stale']);
		expect(result.draft.pin).toBe('golden-pose-r1');
		expect(result.draft.templates[0]?.slots[0]?.label).toBe('Nose');
		expect(result.draft.objects).toEqual([
			{
				id: 'p',
				classId: 'robot',
				role: 'editable',
				template: 'golden-pose-r1',
				version: 3,
				slots: [
					{ state: 'positioned', point: { x: 400, y: 300 } },
					{ state: 'occluded', point: { x: 800, y: 600 } },
					{ state: 'absent' },
					{ state: 'unanswered' }
				]
			}
		]);
		expect(posesFromAnnotations(annotations, templateCatalog([]), image).unreadable).toEqual([
			'p',
			'stale'
		]);
	});

	it('turns a draft into adds, edits against the read version and removals', () => {
		const baseline = poseDraftFromProjection(
			{
				annotations: [
					{
						annotationId: 'keep',
						classId: 'robot',
						version: 2,
						geometry: {
							kind: 'pose',
							templateRevision: 'golden-pose-r1',
							slots: Array<EditorSlot>(4).fill({ state: 'absent' })
						}
					},
					{
						annotationId: 'edit',
						classId: 'robot',
						version: 5,
						geometry: {
							kind: 'pose',
							templateRevision: 'golden-pose-r1',
							slots: Array<EditorSlot>(4).fill({ state: 'unanswered' })
						}
					},
					{
						annotationId: 'gone',
						classId: 'robot',
						version: 1,
						geometry: {
							kind: 'pose',
							templateRevision: 'golden-pose-r1',
							slots: Array<EditorSlot>(4).fill({ state: 'unanswered' })
						}
					}
				],
				template: poseVectors.template
			},
			image
		).draft;
		const edited = baseline.objects.map((object) =>
			object.id === 'edit'
				? { ...object, slots: [{ state: 'absent' as const }, ...object.slots.slice(1)] }
				: object
		);
		const added = createPose(
			'new',
			'robot',
			template,
			2,
			{ state: 'positioned', point: { x: 160, y: 120 } },
			image
		)!;
		const draft = {
			...baseline,
			objects: [
				...edited.filter((object) => object.id !== 'gone'),
				added.kind === 'add' ? added.object : edited[0]!
			]
		};
		const result = poseChangesFrom(baseline, draft, image);
		expect(result).toEqual({
			ok: true,
			changes: [
				{
					kind: 'edit',
					annotationId: 'edit',
					expectedVersion: 5,
					geometry: {
						kind: 'pose',
						templateRevision: 'golden-pose-r1',
						slots: [
							{ state: 'absent' },
							{ state: 'unanswered' },
							{ state: 'unanswered' },
							{ state: 'unanswered' }
						]
					}
				},
				{
					kind: 'add',
					annotationId: 'new',
					classId: 'robot',
					geometry: {
						kind: 'pose',
						templateRevision: 'golden-pose-r1',
						slots: [
							{ state: 'unanswered' },
							{ state: 'unanswered' },
							{ state: 'positioned', x: 0.1, y: 0.1 },
							{ state: 'unanswered' }
						]
					}
				},
				{ kind: 'remove', annotationId: 'gone', expectedVersion: 1 }
			]
		});
	});
});

describe('pose reducer', () => {
	const pose = {
		id: 'p',
		classId: 'robot',
		role: 'editable' as const,
		template: template.revision,
		slots: template.slots.map(() => ({ state: 'unanswered' as const }))
	};

	it('answers any slot, including an optional first slot as Not present', () => {
		expect(answerSlot(pose, template, 0, { state: 'absent' }, image)).toEqual({
			kind: 'slot',
			id: 'p',
			index: 0,
			slot: { state: 'absent' },
			before: { state: 'unanswered' }
		});
		expect(
			answerSlot(pose, template, 3, { state: 'occluded', point: { x: 2000, y: -4 } }, image)
		).toMatchObject({
			slot: { state: 'occluded', point: { x: 1600, y: 0 } }
		});
	});

	it('refuses Not present for a required slot and edits of read-only poses', () => {
		expect(answerSlot(pose, template, 1, { state: 'absent' }, image)).toBeUndefined();
		expect(
			answerSlot({ ...pose, role: 'locked' }, template, 0, { state: 'absent' }, image)
		).toBeUndefined();
		expect(
			answerSlot({ ...pose, template: 'other' }, template, 0, { state: 'absent' }, image)
		).toBeUndefined();
		expect(createPose('n', 'robot', template, 1, { state: 'absent' }, image)).toBeUndefined();
		expect(createPose('n', 'robot', template, 0, { state: 'unanswered' }, image)).toBeUndefined();
	});

	it('moves "Place next" to the next unanswered slot, wrapping', () => {
		const slots: PoseSlot[] = [
			{ state: 'unanswered' },
			{ state: 'absent' },
			{ state: 'unanswered' },
			{ state: 'absent' }
		];
		expect(nextOpenSlot(slots, 0)).toBe(2);
		expect(nextOpenSlot(slots, 2)).toBe(0);
		expect(
			nextOpenSlot(
				slots.map(() => ({ state: 'absent' as const })),
				1
			)
		).toBeUndefined();
	});
});

describe('pose hit priority', () => {
	const draft: PoseDraft = { objects: poseVectors.poses, templates: [template] };
	for (const vector of poseVectors.hits) {
		it(vector.name, () => {
			const hit = poseHitTest(draft, vector.point, {
				image,
				scale: 0.5,
				pointer: vector.pointer,
				selectedId: vector.selected ?? undefined,
				canPlace: vector.canPlace
			});
			expect(hit).toMatchObject(vector.expect);
		});
	}

	it('keeps the tolerance in CSS pixels at every zoom', () => {
		const point = { x: 400, y: 410 };
		const at = (scale: number) =>
			poseHitTest(draft, point, {
				image,
				scale,
				pointer: 'mouse',
				selectedId: 'a',
				canPlace: false
			}).kind;
		// 10 image pixels away: 5 CSS pixels at 0.5, 20 at 2, 120 at 12.
		expect(at(0.5)).toBe('point');
		expect(at(1.2)).toBe('point');
		expect(at(2)).toBe('none');
		expect(at(12)).toBe('none');
	});
});

describe('pose editor slot entry', () => {
	for (const sequence of poseVectors.sequences) {
		it(sequence.name, () => {
			const { editor } = editorFor();
			for (const action of sequence.steps) step(editor, action);
			const slots = wireSlots(editor);
			if (sequence.expect.slots === null) expect(slots).toBeNull();
			else {
				expect(slots?.map((slot) => slot.state)).toEqual(
					sequence.expect.slots.map((slot) => slot.state)
				);
				slots!.forEach((slot, index) => {
					const expected = sequence.expect.slots![index]!;
					if ('x' in expected && 'x' in slot) {
						expect(slot.x).toBeCloseTo(expected.x, 9);
						expect(slot.y).toBeCloseTo(expected.y, 9);
					}
				});
			}
			expect(editor.activeSlot ?? null).toBe(sequence.expect.active);
		});
	}

	it('distinguishes a skipped slot from an unanswered one for the next worker (D09)', () => {
		const run = (skip: boolean) => {
			const { editor } = editorFor();
			step(editor, { place: { x: 600, y: 300 } });
			if (skip) {
				step(editor, { select: 2 });
				step(editor, { absent: true });
			}
			return poseToWire(editor.draft.objects[0]!, image)!;
		};
		const unanswered = run(false);
		const skipped = run(true);
		expect(skipped).not.toEqual(unanswered);
		// A clean editor on another device reads the same answers back.
		const reclaimed = poseDraftFromProjection(
			{
				annotations: [{ annotationId: 'p', classId: 'robot', version: 1, geometry: skipped }],
				template: poseVectors.template
			},
			image
		);
		const { editor } = editorFor();
		editor.load(reclaimed.draft);
		editor.select('p');
		expect(editor.selected?.slots.map((slot) => slot.state)).toEqual([
			'positioned',
			'unanswered',
			'absent',
			'unanswered'
		]);
		expect(editor.activeSlot).toBe(1);
	});

	it('keeps every Not present across save → restore → skip → save (D09)', () => {
		// Each case: the saved slots, where a restored cursor must land, and the
		// slot skipped there. The legacy client lost an absence at the tail.
		const cases: { saved: EditorSlot[]; cursor: number; after: string[]; next: number | null }[] = [
			{
				// Absent first: the restored cursor passes over it.
				saved: [
					{ state: 'absent' },
					{ state: 'positioned', x: 0.5, y: 0.5 },
					{ state: 'unanswered' },
					{ state: 'unanswered' }
				],
				cursor: 2,
				after: ['absent', 'positioned', 'absent', 'unanswered'],
				next: 3
			},
			{
				// Absent last answered, before an open slot.
				saved: [
					{ state: 'positioned', x: 0.2, y: 0.2 },
					{ state: 'positioned', x: 0.5, y: 0.5 },
					{ state: 'absent' },
					{ state: 'unanswered' }
				],
				cursor: 3,
				after: ['positioned', 'positioned', 'absent', 'absent'],
				next: null
			}
		];
		for (const { saved, cursor, after, next } of cases) {
			const geometry = { kind: 'pose' as const, templateRevision: template.revision, slots: saved };
			const restore = (wire: typeof geometry, version: number) => {
				const projection = poseDraftFromProjection(
					{
						annotations: [{ annotationId: 'p', classId: 'robot', version, geometry: wire }],
						template: poseVectors.template
					},
					image,
					{ labels: (id) => poseVectors.labels[id] }
				);
				const { editor } = editorFor();
				editor.load(projection.draft);
				editor.select('p');
				return { editor, baseline: projection.draft };
			};
			// Restore: answers read back exactly, cursor on the first open slot.
			const first = restore(geometry, 1);
			expect(first.editor.selected?.slots.map((slot) => slot.state)).toEqual(
				saved.map((slot) => slot.state)
			);
			expect(first.editor.activeSlot).toBe(cursor);
			// Skip: N on the restored cursor.
			expect(first.editor.markNotPresent()).toBe(true);
			expect(first.editor.activeSlot ?? null).toBe(next);
			// Save: the change carries both absences.
			const result = poseChangesFrom(first.baseline, first.editor.draft, image);
			expect(result.ok).toBe(true);
			const [change] = result.ok ? result.changes : [];
			expect(change).toMatchObject({ kind: 'edit', annotationId: 'p', expectedVersion: 1 });
			const resaved = (change as { geometry: typeof geometry }).geometry;
			expect(resaved.slots.map((slot) => slot.state)).toEqual(after);
			// And a second restore still tells them from unanswered.
			const second = restore(resaved, 2);
			expect(second.editor.selected?.slots.map((slot) => slot.state)).toEqual(after);
			expect(second.editor.activeSlot ?? null).toBe(next);
		}
	});

	it('marks an optional first point Not present on an empty pose with N (D10)', () => {
		const { editor } = editorFor();
		expect(editor.creating).toBe(true);
		expect(editor.activeSlot).toBe(0);
		expect(editor.canMarkNotPresent).toBe(true);
		// N is the markNotPresent catalogue action (offerPoseActions); e2e presses the key.
		expect(editor.markNotPresent()).toBe(true);
		expect(wireSlots(editor)?.map((slot) => slot.state)).toEqual([
			'absent',
			'unanswered',
			'unanswered',
			'unanswered'
		]);
		expect(editor.activeSlot).toBe(1);
		// The required neck cannot be Not present.
		expect(editor.canMarkNotPresent).toBe(false);
	});

	it('records Visible for an explicit list choice even with Occluded armed', () => {
		const { editor } = editorFor();
		editor.visible = { x: 0, y: 0, width: image.width, height: image.height };
		expect(editor.toggleOccluded()).toBe(true);
		expect(editor.placeOccluded).toBe(true);
		expect(editor.show(0)).toBe(true);
		expect(editor.draft.objects[0]?.slots[0]?.state).toBe('positioned');
		expect(editor.placeOccluded).toBe(false);
		// Armed placement still applies to Enter and the pointer.
		editor.toggleOccluded();
		editor.keydown({ key: 'Enter', shiftKey: false } as KeyboardEvent, frame());
		expect(editor.draft.objects[0]?.slots[1]?.state).toBe('occluded');
	});

	it('starts each new pose with its own ID when the selected pose is finished', () => {
		const { editor } = editorFor();
		for (const [x, y] of [
			[100, 100],
			[100, 200],
			[100, 300],
			[100, 400]
		])
			step(editor, { place: { x: x!, y: y! } });
		expect(editor.activeSlot).toBeUndefined();
		step(editor, { place: { x: 900, y: 900 } });
		expect(editor.draft.objects.map((object) => object.id)).toEqual(['new-1', 'new-2']);
		expect(editor.selectedId).toBe('new-2');
	});

	it('forwards only blank releases during a save, including a press spanning a receipt', () => {
		const { editor, changes } = editorFor({ objects: structuredClone(poseVectors.poses) });
		const f = frame();
		const blank = { point: { x: 50, y: 50 }, pointer: 'pen' as const };
		const hit = { point: { x: 806, y: 496 }, pointer: 'pen' as const };
		const queued: unknown[] = [];
		editor.readOnly = true;
		expect(editor.pointerDown(blank, f)).toBe(false);
		expect(editor.description).toContain('View only.');
		editor.onBlank = (id, point) => queued.push({ id, point });
		expect(editor.description).toContain('Click blank image space to queue another discovery.');
		expect(editor.description).not.toContain('View only.');
		editor.pointerDown(hit, f);
		editor.pointerUp(blank, f);
		editor.pointerDown(blank, f);
		editor.cancel();
		editor.pointerUp(blank, f);
		expect(editor.pointerDown(blank, f)).toBe(true);
		editor.load(editor.draft, { keepSelection: true });
		editor.pointerUp(blank, f);
		expect(queued).toEqual([{ id: 'new-1', point: blank.point }]);
		expect(changes).toEqual([]);
	});

	it('moves a placed point with the pointer without changing its state or the cursor', () => {
		const { editor, changes } = editorFor({ objects: structuredClone(poseVectors.poses) });
		const f = frame();
		editor.select('b', 0);
		expect(editor.pointerDown({ point: { x: 806, y: 496 }, pointer: 'pen' }, f)).toBe(true);
		editor.pointerMove({ point: { x: 856, y: 546 }, pointer: 'pen' }, f);
		expect(editor.pointOf(editor.selected!, 1)).toEqual({ x: 850, y: 550 });
		editor.pointerUp({ point: { x: 856, y: 546 }, pointer: 'pen' }, f);
		expect(editor.selected?.slots[1]).toEqual({ state: 'occluded', point: { x: 850, y: 550 } });
		expect(editor.activeSlot).toBe(1);
		expect(changes.at(-1)?.edit).toMatchObject({ kind: 'slot', index: 1 });
	});

	it('makes no edit for a click on a point or a cancelled drag', () => {
		const { editor, changes } = editorFor({ objects: structuredClone(poseVectors.poses) });
		const f = frame();
		editor.pointerDown({ point: { x: 400, y: 500 }, pointer: 'mouse' }, f);
		editor.pointerUp({ point: { x: 400, y: 500 }, pointer: 'mouse' }, f);
		expect(editor.selectedId).toBe('a');
		expect(editor.activeSlot).toBe(1);
		editor.pointerDown({ point: { x: 400, y: 500 }, pointer: 'mouse' }, f);
		editor.pointerMove({ point: { x: 500, y: 500 }, pointer: 'mouse' }, f);
		editor.cancel();
		expect(changes).toHaveLength(0);
	});

	it('adds on blank space after selecting or dragging a single point and keeps each edit undoable', () => {
		const single = { ...template, slots: template.slots.slice(0, 1), edges: [] };
		const { editor } = editorFor({ templates: [single] });
		const first = { x: 100, y: 200 };
		const second = { x: 400, y: 200 };
		const moved = { x: 450, y: 250 };
		step(editor, { place: first });
		step(editor, { place: first });
		expect(editor.activeSlot).toBe(0);
		step(editor, { place: second });
		expect(editor.draft.objects).toHaveLength(2);
		editor.pointerDown({ point: second, pointer: 'mouse' }, frame());
		editor.pointerUp({ point: moved, pointer: 'mouse' }, frame());
		step(editor, { place: { x: 600, y: 200 } });
		expect(editor.draft.objects).toHaveLength(3);
		editor.undo();
		expect(editor.draft.objects.map((object) => object.slots[0])).toEqual([
			{ state: 'positioned', point: first },
			{ state: 'positioned', point: moved }
		]);
		editor.undo();
		expect(editor.draft.objects[1]?.slots[0]).toEqual({ state: 'positioned', point: second });
	});

	it('honors explicit single-point replacement once and keeps edits in a fixed object', () => {
		const single = { ...template, slots: template.slots.slice(0, 1), edges: [] };
		const { editor } = editorFor({ templates: [single] });
		step(editor, { place: { x: 100, y: 200 } });
		editor.selectSlot(0);
		step(editor, { place: { x: 300, y: 200 } });
		expect(editor.objectCount).toBe(1);
		expect(editor.selected?.slots[0]).toMatchObject({ point: { x: 300, y: 200 } });
		step(editor, { place: { x: 500, y: 200 } });
		expect(editor.objectCount).toBe(2);
		editor.canCreate = false;
		step(editor, { place: { x: 500, y: 200 } });
		step(editor, { place: { x: 700, y: 200 } });
		expect(editor.selected?.slots[0]).toMatchObject({ point: { x: 700, y: 200 } });
		expect(editor.objectCount).toBe(2);
	});

	it('only leaves a complete pose when creation is allowed and keeps the draft intact', () => {
		const { editor, changes } = editorFor();
		const escape = () => editor.keydown({ key: 'Escape' } as KeyboardEvent, frame());
		step(editor, { place: { x: 100, y: 200 } });
		expect(escape()).toBe(false);
		expect(editor.startPose()).toBe(false);
		for (const x of [300, 500, 700]) step(editor, { place: { x, y: 200 } });
		const draft = editor.draft;
		editor.pendingObject = editor.selectedId;
		editor.canCreate = false;
		expect(editor.startPose()).toBe(false);
		editor.canCreate = true;
		editor.readOnly = true;
		expect(escape()).toBe(false);
		expect(editor.startPose()).toBe(false);
		expect(editor.selectedId).toBe('new-1');
		editor.readOnly = false;
		expect(escape()).toBe(true);
		expect(editor.creating).toBe(true);
		expect(editor.activeSlot).toBe(0);
		expect(editor.draft).toBe(draft);
		expect(changes).toHaveLength(4);
	});

	it('enters points without a pointer: comma, period, Enter and arrows, grouped for undo', () => {
		const { editor } = editorFor();
		const f = frame();
		const key = (key: string, shiftKey = false) =>
			editor.keydown(
				{ key, shiftKey, ctrlKey: false, metaKey: false, altKey: false } as KeyboardEvent,
				f
			);
		expect(key('.')).toBe(true);
		expect(editor.activeSlot).toBe(1);
		expect(key(',')).toBe(true);
		expect(key(',')).toBe(true);
		expect(editor.activeSlot).toBe(3);
		expect(key('Enter')).toBe(true);
		expect(editor.selected?.slots[3]).toEqual({ state: 'positioned', point: { x: 800, y: 600 } });
		expect(editor.activeSlot).toBe(0);
		editor.selectSlot(3);
		for (let index = 0; index < 3; index += 1) expect(key('ArrowRight')).toBe(true);
		expect(key('ArrowDown', true)).toBe(true);
		expect(editor.selected?.slots[3]).toEqual({ state: 'positioned', point: { x: 803, y: 610 } });
		expect(editor.undo()).toBe(true);
		expect(editor.selected?.slots[3]).toEqual({ state: 'positioned', point: { x: 800, y: 600 } });
		expect(editor.undo()).toBe(true);
		expect(editor.draft.objects).toHaveLength(0);
		expect(editor.redo()).toBe(true);
		expect(editor.draft.objects).toHaveLength(1);
	});

	it.each([0, 1, 2])(
		'Delete clears only answer %i, stays there and undoes in one step',
		(index) => {
			const { editor, changes } = editorFor({ objects: structuredClone(poseVectors.poses) });
			editor.select('b', index);
			const before = editor.draft;
			expect(editor.canDelete).toBe(true);
			expect(editor.deleteSelected()).toBe(true);
			expect(editor.selectedId).toBe('b');
			expect(editor.activeSlot).toBe(index);
			expect(editor.selected?.slots).toEqual(
				before.objects
					.find((pose) => pose.id === 'b')!
					.slots.map((slot, i) => (i === index ? { state: 'unanswered' } : slot))
			);
			expect(editor.canDelete).toBe(false);
			expect(editor.deleteSelected()).toBe(false);
			expect(changes).toHaveLength(1);
			expect(changes[0]?.edit).toMatchObject({ kind: 'slot', index });
			expect(editor.undo()).toBe(true);
			expect(editor.draft).toBe(before);
			expect(editor.redo()).toBe(true);
			expect(editor.activeSlots[index]).toEqual({ state: 'unanswered' });
		}
	);

	it('requires an explicit whole-pose action while a point is active', () => {
		const { editor } = editorFor({ objects: structuredClone(poseVectors.poses) });
		editor.select('b');
		expect(editor.activeSlot).toBe(3);
		expect(editor.deleteSelected()).toBe(false);
		expect(editor.deletePose()).toBe(true);
		expect(editor.selectedId).toBeUndefined();
		expect(editor.objectCount).toBe(1);
		expect(editor.undo()).toBe(true);
		expect(editor.objectCount).toBe(2);
		editor.select('b', 0);
		editor.readOnly = true;
		expect(editor.deleteSelected()).toBe(false);
		expect(editor.deletePose()).toBe(false);
	});

	it('can still delete a complete pose selected as a whole, unless the pass protects it', () => {
		const { editor } = editorFor();
		for (let index = 0; index < template.slots.length; index++) editor.show(index);
		const pose = editor.selected!;
		editor.select(pose.id);
		expect(editor.activeSlot).toBeUndefined();
		expect(editor.deleteSelected()).toBe(true);
		expect(editor.objectCount).toBe(0);
		editor.load({ ...editor.draft, objects: [{ ...pose, removable: false }] });
		editor.select(pose.id);
		expect(editor.deleteSelected()).toBe(false);
		expect(editor.deletePose()).toBe(false);
		editor.selectSlot(0);
		expect(editor.deleteSelected()).toBe(true);
		expect(editor.objectCount).toBe(1);
	});

	it('switches a placed point between Visible and Occluded with H', () => {
		const { editor } = editorFor({ objects: structuredClone(poseVectors.poses) });
		editor.select('a', 0);
		expect(editor.toggleOccluded()).toBe(true);
		expect(editor.selected?.slots[0]).toEqual({ state: 'occluded', point: { x: 400, y: 400 } });
		expect(editor.activeSlot).toBe(0);
		expect(editor.toggleOccluded()).toBe(true);
		expect(editor.selected?.slots[0]?.state).toBe('positioned');
	});

	it('offers N only for an eligible slot and never edits read-only poses', () => {
		const { editor } = editorFor({ objects: structuredClone(poseVectors.poses) });
		editor.select('a', 1);
		expect(editor.canMarkNotPresent).toBe(false);
		expect(editor.markNotPresent()).toBe(false);
		editor.select('a', 2);
		expect(editor.canMarkNotPresent).toBe(true);
		editor.readOnly = true;
		expect(editor.canMarkNotPresent).toBe(false);
		expect(editor.answer(2, { state: 'absent' })).toBe(false);
		expect(editor.select('c')).toBeUndefined();
		expect(editor.selectedId).toBe('a');
	});

	it('counts only visible reference poses and keeps them out of keyboard navigation', () => {
		const context = poseVectors.poses[2]!;
		const { editor } = editorFor({
			objects: [
				context,
				{ ...context, id: 'empty', slots: context.slots.map(() => ({ state: 'absent' })) },
				{ ...context, id: 'unknown', template: 'missing' }
			]
		});
		expect(editor.description).toContain('1 pose shown for reference.');
		expect(editor.objectCount).toBe(0);
		editor.select(context.id);
		expect(editor.selectedId).toBeUndefined();
	});

	it('describes the selected pose and the next point in words', () => {
		const { editor } = editorFor({ objects: structuredClone(poseVectors.poses) });
		expect(editor.description).toContain('3 poses. 1 for reference, 2 in the list.');
		expect(editor.description).toContain('Answer any point to start a new pose.');
		editor.select('b');
		expect(editor.description).toContain('Robot 2 selected, 2 of 2.');
		expect(editor.description).toContain('3 of 4 points answered.');
		expect(editor.description).toContain(
			'1 point visible, Neck occluded, Left hand not present, Right hand unanswered.'
		);
		expect(editor.description).toContain('Right hand is next.');
	});

	it('draws and edits a pose with its own pinned revision, not the newest one', () => {
		const older = templateFromWire({
			...poseVectors.template,
			revision: 'older',
			keypoints: ['nose', 'neck'],
			required: [],
			edges: [['nose', 'neck']]
		})!;
		const { editor } = editorFor({
			objects: [
				{
					id: 'old',
					classId: 'robot',
					role: 'editable',
					template: 'older',
					slots: [{ state: 'unanswered' }, { state: 'unanswered' }]
				}
			],
			templates: [template, older]
		});
		editor.select('old');
		expect(editor.activeTemplate).toBe(older);
		expect(editor.activeSlots).toHaveLength(2);
		expect(editor.markNotPresent()).toBe(true);
		expect(editor.selected?.slots).toEqual([{ state: 'absent' }, { state: 'unanswered' }]);
		const { editor: missing } = editorFor({
			objects: [
				{
					id: 'm',
					classId: 'robot',
					role: 'editable',
					template: 'gone',
					slots: [{ state: 'unanswered' }]
				}
			]
		});
		missing.select('m');
		expect(missing.canEdit).toBe(false);
		expect(missing.description).toContain('template revision that is not available');
	});
});

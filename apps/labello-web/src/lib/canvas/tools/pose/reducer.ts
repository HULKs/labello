/**
 * The pose tool's pure reducer (decision 04, Tool boundary; decision 05,
 * SKL-16/19 and D10). Slot answers are edits on one pose: any slot, in any
 * order, including an optional first slot, can be placed, marked Occluded,
 * marked Not present or cleared. Gestures are begin, update, commit and
 * cancel over original-image points; a cancelled gesture or a click without
 * movement yields no edit.
 */
import { clampPoint, geometryEpsilon, type Point, type Size } from '../../geometry.js';
import {
	findPose,
	hasPoint,
	isEditable,
	sameSlot,
	unansweredSlot,
	type PoseDraft,
	type PoseEdit,
	type PoseObject,
	type PoseSlot,
	type SlotState
} from './model.js';
import { canAnswer, slotPermitted, type PoseTemplate } from './template.js';

/** An answer the editor can give a slot. Placed answers carry the point. */
export type SlotAnswer =
	| { state: 'positioned' | 'occluded'; point: Point }
	| { state: 'absent' }
	| { state: 'unanswered' };

function slotOf(answer: SlotAnswer, image: Size): PoseSlot {
	return answer.state === 'positioned' || answer.state === 'occluded'
		? { state: answer.state, point: clampPoint(answer.point, image) }
		: { state: answer.state };
}

/**
 * The edit answering slot `index` of an existing pose, or undefined when the
 * answer is not offered for the slot, the pose is read-only, or nothing
 * changes. Moving an already placed point keeps its state, which the pinned
 * layout already permitted.
 */
export function answerSlot(
	object: PoseObject,
	template: PoseTemplate,
	index: number,
	answer: SlotAnswer,
	image: Size
): PoseEdit | undefined {
	if (!isEditable(object) || object.template !== template.revision) return undefined;
	const before = object.slots[index];
	if (!before) return undefined;
	const slot = slotOf(answer, image);
	const keepsState = before.state === slot.state && slotPermitted(template, slot);
	if (!keepsState && !canAnswer(template, index, slot.state)) return undefined;
	if (sameSlot(before, slot)) return undefined;
	return { kind: 'slot', id: object.id, index, slot, before };
}

/**
 * A new pose whose first answer is slot `index`. Every other slot starts
 * unanswered, so marking an optional first slot Not present before placing
 * anything creates the pose with that answer (D10).
 */
export function createPose(
	id: string,
	classId: string,
	template: PoseTemplate,
	index: number,
	answer: SlotAnswer,
	image: Size
): PoseEdit | undefined {
	const slot = slotOf(answer, image);
	if (slot.state === 'unanswered' || !canAnswer(template, index, slot.state)) return undefined;
	const slots = template.slots.map((_, position) => (position === index ? slot : unansweredSlot));
	return {
		kind: 'add',
		object: { id, classId, role: 'editable', template: template.revision, slots }
	};
}

/**
 * Sequential "Place next" stays the fast default: the first unanswered slot
 * after `from`, wrapping, or undefined when every slot is answered.
 */
export function nextOpenSlot(slots: readonly PoseSlot[], from: number): number | undefined {
	for (let step = 1; step <= slots.length; step += 1) {
		const index = (from + step + slots.length) % slots.length;
		if (slots[index]?.state === 'unanswered') return index;
	}
	return undefined;
}

/** The first unanswered slot, or undefined. */
export function firstOpenSlot(slots: readonly PoseSlot[]): number | undefined {
	const index = slots.findIndex((slot) => slot.state === 'unanswered');
	return index === -1 ? undefined : index;
}

/** The state Visible/Occluded toggling (H) gives a placed slot. */
export function toggledState(state: SlotState): 'positioned' | 'occluded' | undefined {
	if (state === 'positioned') return 'occluded';
	if (state === 'occluded') return 'positioned';
	return undefined;
}

// -- Gestures -----------------------------------------------------------------

export type PoseGesture =
	/** Dragging a placed point of an editable pose. */
	| { kind: 'move'; id: string; index: number; start: Point; origin: Point; preview: Point }
	/** Placing the active slot: the point follows the pointer until release. */
	| { kind: 'place'; preview: Point }
	/** A press on a point that cannot move: it only selects. */
	| { kind: 'select'; id: string; index: number };

export function beginMove(draft: PoseDraft, id: string, index: number, point: Point) {
	const object = findPose(draft, id);
	const slot = object?.slots[index];
	if (!object || !isEditable(object) || !slot || !hasPoint(slot)) return undefined;
	return {
		kind: 'move',
		id,
		index,
		start: point,
		origin: slot.point,
		preview: slot.point
	} as const satisfies PoseGesture;
}

export function updatePoseGesture(gesture: PoseGesture, point: Point, image: Size): PoseGesture {
	switch (gesture.kind) {
		case 'move':
			return {
				...gesture,
				preview: clampPoint(
					{
						x: gesture.origin.x + point.x - gesture.start.x,
						y: gesture.origin.y + point.y - gesture.start.y
					},
					image
				)
			};
		case 'place':
			return { ...gesture, preview: clampPoint(point, image) };
		case 'select':
			return gesture;
	}
}

/** Whether a point moved by more than f32 epsilon in normalized terms (CNV-07). */
export function pointMoved(a: Point, b: Point, image: Size): boolean {
	return (
		Math.abs(a.x - b.x) / image.width > geometryEpsilon ||
		Math.abs(a.y - b.y) / image.height > geometryEpsilon
	);
}

/** The point to draw for slot `index` of `id` while a gesture is in flight. */
export function previewPoint(
	gesture: PoseGesture | undefined,
	id: string,
	index: number
): Point | undefined {
	return gesture?.kind === 'move' && gesture.id === id && gesture.index === index
		? gesture.preview
		: undefined;
}

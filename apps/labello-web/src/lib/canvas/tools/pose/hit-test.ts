/**
 * Pose hit priority (decision 05, Overlapping landmarks): the nearest
 * eligible keypoint within the CSS-pixel tolerance wins, never the first
 * match. Eligible keypoints have a position and belong to a selectable pose;
 * context poses are never hit. On an exact tie the selected pose wins, then
 * the pose drawn on top. Missing a keypoint, a press places the active slot
 * when there is one, or starts a new pose where creation is allowed.
 */
import type { Point, Size } from '../../geometry.js';
import { hitRadiusPx, type PointerKind } from '../../hit-tolerance.js';
import { hasPoint, isEditable, isSelectable, type PoseDraft } from './model.js';

export type PoseHit =
	| { kind: 'point'; id: string; index: number; editable: boolean }
	| { kind: 'place' }
	| { kind: 'none' };

export interface PoseHitContext {
	image: Size;
	/** CSS pixels per original pixel. */
	scale: number;
	pointer: PointerKind;
	selectedId: string | undefined;
	/** Whether a press on blank image space answers a slot (an active slot, or a new pose). */
	canPlace: boolean;
	readOnly?: boolean;
	allowBlank?: boolean;
}

export function poseHitTest(draft: PoseDraft, point: Point, context: PoseHitContext): PoseHit {
	const radius = hitRadiusPx(context.pointer);
	let best: { id: string; index: number; distance: number; rank: number } | undefined;
	draft.objects.forEach((object, order) => {
		if (!isSelectable(object)) return;
		// Later poses draw on top; the selected pose is on top of everything.
		const rank = object.id === context.selectedId ? Number.MAX_SAFE_INTEGER : order;
		object.slots.forEach((slot, index) => {
			if (!hasPoint(slot)) return;
			const distance = Math.hypot(slot.point.x - point.x, slot.point.y - point.y) * context.scale;
			if (distance > radius) return;
			if (!best || distance < best.distance || (distance === best.distance && rank > best.rank))
				best = { id: object.id, index, distance, rank };
		});
	});
	if (best) {
		const object = draft.objects.find((candidate) => candidate.id === best!.id)!;
		return {
			kind: 'point',
			id: best.id,
			index: best.index,
			editable: !context.readOnly && isEditable(object)
		};
	}
	const onImage =
		point.x >= 0 &&
		point.y >= 0 &&
		point.x <= context.image.width &&
		point.y <= context.image.height;
	return (context.allowBlank || (context.canPlace && !context.readOnly)) && onImage
		? { kind: 'place' }
		: { kind: 'none' };
}

export function poseCursor(hit: PoseHit): string {
	switch (hit.kind) {
		case 'point':
			return hit.editable ? 'move' : 'pointer';
		case 'place':
			return 'crosshair';
		case 'none':
			return 'default';
	}
}

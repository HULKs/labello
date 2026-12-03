/**
 * The box tool's pure gesture reducer: begin, update, commit, cancel
 * (decision 04, Tool boundary). Inputs are original-image points; the screen
 * scale only decides the creation floor. A gesture previews in place and
 * yields at most one edit when it commits; a cancelled gesture, a click or a
 * sub-epsilon change yields none (CNV-03, CNV-07, CNV-08).
 */
import {
	creationFloorPx,
	moveRect,
	rectChanged,
	rectFromCorners,
	resizeRect,
	type Handle,
	type Point,
	type Rect,
	type Size
} from '../../geometry.js';
import type { BoxHit } from './hit-test.js';
import { findObject, isEditable, type BoxDraft, type BoxEdit } from './model.js';

export type BoxGesture =
	| { kind: 'create'; origin: Point; preview: Rect; replacement?: { id: string; version: number } }
	| { kind: 'move'; id: string; start: Point; original: Rect; preview: Rect }
	| { kind: 'resize'; id: string; handle: Handle; original: Rect; preview: Rect }
	/** A press on another box selects it; dragging it does nothing until it is selected (CNV-05). */
	| { kind: 'select'; id: string };

export interface GestureContext {
	image: Size;
	/** CSS pixels per original pixel. */
	scale: number;
}

export interface CommitContext extends GestureContext {
	/** Class for a new box: the workflow's class. */
	classId: string;
	newId: () => string;
}

export function beginGesture(
	draft: BoxDraft,
	hit: BoxHit,
	point: Point,
	context: GestureContext,
	replacement?: { id: string; version: number }
): BoxGesture | undefined {
	switch (hit.kind) {
		case 'create': {
			const origin = point;
			return {
				kind: 'create',
				...(replacement && { replacement }),
				origin,
				preview: rectFromCorners(origin, origin, context.image)
			} as const;
		}
		case 'move': {
			const object = findObject(draft, hit.id);
			if (!object || !isEditable(object)) return undefined;
			return {
				kind: 'move',
				id: hit.id,
				start: point,
				original: object.rect,
				preview: object.rect
			} as const;
		}
		case 'handle': {
			const object = findObject(draft, hit.id);
			if (!object || !isEditable(object)) return undefined;
			return {
				kind: 'resize',
				id: hit.id,
				handle: hit.handle,
				original: object.rect,
				preview: object.rect
			} as const;
		}
		case 'select':
			return { kind: 'select', id: hit.id } as const;
		case 'none':
			return undefined;
	}
}

export function updateGesture(
	gesture: BoxGesture,
	point: Point,
	context: GestureContext
): BoxGesture {
	switch (gesture.kind) {
		case 'create':
			return { ...gesture, preview: rectFromCorners(gesture.origin, point, context.image) };
		case 'move':
			return {
				...gesture,
				preview: moveRect(
					gesture.original,
					point.x - gesture.start.x,
					point.y - gesture.start.y,
					context.image
				)
			};
		case 'resize':
			return {
				...gesture,
				preview: resizeRect(gesture.original, gesture.handle, point, context.image)
			};
		case 'select':
			return gesture;
	}
}

/** Whether a creation preview is big enough on screen to become a box. */
export function meetsCreationFloor(rect: Rect, scale: number): boolean {
	return rect.width * scale >= creationFloorPx && rect.height * scale >= creationFloorPx;
}

export function commitGesture(
	draft: BoxDraft,
	gesture: BoxGesture,
	context: CommitContext
): BoxEdit | undefined {
	switch (gesture.kind) {
		case 'create':
			if (!meetsCreationFloor(gesture.preview, context.scale)) return undefined;
			if (gesture.replacement) {
				const current = findObject(draft, gesture.replacement.id);
				if (
					!current ||
					!isEditable(current) ||
					current.version !== gesture.replacement.version ||
					!rectChanged(current.rect, gesture.preview, context.image)
				)
					return;
				return { kind: 'change', id: current.id, rect: gesture.preview, before: current.rect };
			}
			return {
				kind: 'add',
				object: {
					id: context.newId(),
					classId: context.classId,
					rect: gesture.preview,
					role: 'editable'
				}
			};
		case 'move':
		case 'resize': {
			const object = findObject(draft, gesture.id);
			if (!object || !rectChanged(object.rect, gesture.preview, context.image)) return undefined;
			return { kind: 'change', id: gesture.id, rect: gesture.preview, before: object.rect };
		}
		case 'select':
			return undefined;
	}
}

/** The geometry to draw for an object while a gesture is in flight. */
export function previewRect(gesture: BoxGesture | undefined, id: string): Rect | undefined {
	if (!gesture || gesture.kind === 'create' || gesture.kind === 'select') return undefined;
	return gesture.id === id ? gesture.preview : undefined;
}

/**
 * Box hit priority (CNV-04 to CNV-06, decision 05): the selected box's
 * handles, nearest first, then its interior, then other selectable boxes from
 * the top of the stack down, then blank image space. Read-only marks
 * (context, guides, suppressed) are never hit.
 */
import {
	contains,
	handlePoint,
	handles,
	type Handle,
	type Point,
	type Size
} from '../../geometry.js';
import { hitRadiusPx, outlineSlackPx, type PointerKind } from '../../hit-tolerance.js';
import { findObject, isEditable, isSelectable, type BoxDraft, type BoxObject } from './model.js';

export type BoxHit =
	| { kind: 'handle'; id: string; handle: Handle }
	| { kind: 'move'; id: string }
	| { kind: 'select'; id: string }
	| { kind: 'create' }
	| { kind: 'none' };

export interface HitContext {
	image: Size;
	/** CSS pixels per original pixel. */
	scale: number;
	pointer: PointerKind;
	/** Whether blank space starts a new box (Overview, reviewer additions). */
	canCreate: boolean;
	/** Select only: no handles, no moves. */
	readOnly?: boolean;
}

/**
 * The handle radius inside a small box shrinks with it, so a tiny box can
 * still be moved from its middle instead of every point resizing it
 * (inventory 04 §7). Outside the box the full radius applies.
 */
export function innerHandleRadiusPx(screenWidth: number, screenHeight: number, radius: number) {
	return Math.min(radius, Math.min(screenWidth, screenHeight) / 3);
}

export function hitTest(
	draft: BoxDraft,
	selectedId: string | undefined,
	point: Point,
	context: HitContext
): BoxHit {
	const { scale } = context;
	const slack = outlineSlackPx / scale;
	const selected = findObject(draft, selectedId);
	const editable = (object: BoxObject) => !context.readOnly && isEditable(object);

	if (selected && editable(selected)) {
		const radius = hitRadiusPx(context.pointer);
		const inside = contains(selected.rect, point);
		const limit = inside
			? innerHandleRadiusPx(selected.rect.width * scale, selected.rect.height * scale, radius)
			: radius;
		let best: { handle: Handle; distance: number } | undefined;
		for (const handle of handles) {
			const at = handlePoint(selected.rect, handle);
			const distance = Math.hypot(at.x - point.x, at.y - point.y) * scale;
			if (distance <= limit && (!best || distance < best.distance)) best = { handle, distance };
		}
		if (best) return { kind: 'handle', id: selected.id, handle: best.handle };
	}

	if (selected && isSelectable(selected) && contains(selected.rect, point, slack)) {
		return editable(selected)
			? { kind: 'move', id: selected.id }
			: { kind: 'select', id: selected.id };
	}

	for (let index = draft.objects.length - 1; index >= 0; index -= 1) {
		const object = draft.objects[index]!;
		if (object.id === selectedId || !isSelectable(object)) continue;
		if (contains(object.rect, point, slack)) return { kind: 'select', id: object.id };
	}

	const onImage =
		point.x >= 0 &&
		point.y >= 0 &&
		point.x <= context.image.width &&
		point.y <= context.image.height;
	return context.canCreate && !context.readOnly && onImage ? { kind: 'create' } : { kind: 'none' };
}

/** The cursor for a hover result (CNV-09). */
export function cursorFor(hit: BoxHit): string {
	switch (hit.kind) {
		case 'handle':
			return handleCursor[hit.handle];
		case 'move':
			return 'move';
		case 'select':
			return 'pointer';
		case 'create':
			return 'crosshair';
		case 'none':
			return 'default';
	}
}

export const handleCursor: Record<Handle, string> = {
	nw: 'nwse-resize',
	se: 'nwse-resize',
	ne: 'nesw-resize',
	sw: 'nesw-resize',
	n: 'ns-resize',
	s: 'ns-resize',
	e: 'ew-resize',
	w: 'ew-resize'
};

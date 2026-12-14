/**
 * Hit tolerance in CSS pixels, independent of zoom and device pixel ratio
 * (design-system.md, Handles, focus and hit targets): a 24 px target for
 * mouse and pen, 44 px for touch. Editors divide by the transform scale to
 * get image pixels, so a handle is as easy to hit at 48× as at fit.
 */
export type PointerKind = 'mouse' | 'pen' | 'touch';

export function pointerKind(pointerType: string): PointerKind {
	return pointerType === 'touch' ? 'touch' : pointerType === 'pen' ? 'pen' : 'mouse';
}

export const hitTargetPx: Record<PointerKind, number> = { mouse: 24, pen: 24, touch: 44 };

/** Radius around a handle centre, in CSS pixels. */
export function hitRadiusPx(kind: PointerKind): number {
	return hitTargetPx[kind] / 2;
}

/** How far outside its outline a box still counts as hit, in CSS pixels. */
export const outlineSlackPx = 3;

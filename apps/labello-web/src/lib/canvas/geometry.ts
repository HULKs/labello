/**
 * Canvas geometry in original-image pixels (decision 04, Tool boundary).
 *
 * Every editor stores and edits geometry in the pixel grid of the original
 * image, whatever preview is on screen. The wire format is normalized; the
 * codecs at the bottom are the only place the two meet.
 */

export interface Point {
	x: number;
	y: number;
}

export interface Size {
	width: number;
	height: number;
}

/** An axis-aligned box: top-left origin, positive extents, original pixels. */
export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
export type Handle = (typeof handles)[number];

/**
 * The smallest extent a resize may leave, as a share of the image side
 * (CNV-07's numerical floor of 0.000001 normalized).
 */
export const minimumExtentShare = 0.000_001;

/** Both sides of a new box must reach this many screen pixels (CNV-03). */
export const creationFloorPx = 3;

/** Changes at or below f32 epsilon are not edits (CNV-07). */
export const geometryEpsilon = 1.192_092_9e-7;

export function isFiniteRect(rect: Rect): boolean {
	return [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite);
}

export function clamp(value: number, low: number, high: number): number {
	return Math.min(high, Math.max(low, value));
}

export function clampPoint(point: Point, image: Size): Point {
	return { x: clamp(point.x, 0, image.width), y: clamp(point.y, 0, image.height) };
}

/** The box spanned by two corners in any quadrant, clamped to the image. */
export function rectFromCorners(a: Point, b: Point, image: Size): Rect {
	const p = clampPoint(a, image);
	const q = clampPoint(b, image);
	return {
		x: Math.min(p.x, q.x),
		y: Math.min(p.y, q.y),
		width: Math.abs(q.x - p.x),
		height: Math.abs(q.y - p.y)
	};
}

/** Move by a delta, keeping both extents and clamping each axis to the image (CNV-05). */
export function moveRect(rect: Rect, dx: number, dy: number, image: Size): Rect {
	return {
		x: clamp(rect.x + dx, 0, Math.max(0, image.width - rect.width)),
		y: clamp(rect.y + dy, 0, Math.max(0, image.height - rect.height)),
		width: rect.width,
		height: rect.height
	};
}

/**
 * Drag one handle to `point`. The opposite edge or corner stays fixed, side
 * handles change one axis, and the moving edge can neither leave the image
 * nor cross the fixed one (CNV-06, CNV-07).
 */
export function resizeRect(rect: Rect, handle: Handle, point: Point, image: Size): Rect {
	const minWidth = image.width * minimumExtentShare;
	const minHeight = image.height * minimumExtentShare;
	let left = rect.x;
	let top = rect.y;
	let right = rect.x + rect.width;
	let bottom = rect.y + rect.height;
	if (handle.includes('w')) left = clamp(point.x, 0, right - minWidth);
	if (handle.includes('e')) right = clamp(point.x, left + minWidth, image.width);
	if (handle.includes('n')) top = clamp(point.y, 0, bottom - minHeight);
	if (handle.includes('s')) bottom = clamp(point.y, top + minHeight, image.height);
	return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Clamp a box into the image without changing its size more than it must. */
export function clampRect(rect: Rect, image: Size): Rect {
	const width = clamp(rect.width, image.width * minimumExtentShare, image.width);
	const height = clamp(rect.height, image.height * minimumExtentShare, image.height);
	return {
		x: clamp(rect.x, 0, image.width - width),
		y: clamp(rect.y, 0, image.height - height),
		width,
		height
	};
}

/**
 * Whether two boxes differ by more than f32 epsilon in normalized terms, so
 * a click or a sub-epsilon jitter never produces an edit (CNV-07, CNV-08).
 */
export function rectChanged(a: Rect, b: Rect, image: Size): boolean {
	return (
		Math.abs(a.x - b.x) / image.width > geometryEpsilon ||
		Math.abs(a.y - b.y) / image.height > geometryEpsilon ||
		Math.abs(a.width - b.width) / image.width > geometryEpsilon ||
		Math.abs(a.height - b.height) / image.height > geometryEpsilon
	);
}

export function contains(rect: Rect, point: Point, slack = 0): boolean {
	return (
		point.x >= rect.x - slack &&
		point.x <= rect.x + rect.width + slack &&
		point.y >= rect.y - slack &&
		point.y <= rect.y + rect.height + slack
	);
}

/** Where each handle sits on a box, in the same pixels as the box. */
export function handlePoint(rect: Rect, handle: Handle): Point {
	const cx = rect.x + rect.width / 2;
	const cy = rect.y + rect.height / 2;
	const x = handle.includes('w') ? rect.x : handle.includes('e') ? rect.x + rect.width : cx;
	const y = handle.includes('n') ? rect.y : handle.includes('s') ? rect.y + rect.height : cy;
	return { x, y };
}

/** The live size shown on the active tag: whole original pixels, never decimals. */
export function pixelSize(rect: Rect): { width: number; height: number } {
	return { width: Math.round(rect.width), height: Math.round(rect.height) };
}

// ---------------------------------------------------------------------------
// Wire codec. The server stores boxes normalized to the original image.

/** The wire box: normalized, top-left origin (`EditorGeometry` kind `box`). */
export interface WireBox {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** The tolerance `BoundingBox::validate` allows on every component and edge (`EPSILON`). */
export const wireEdgeTolerance = 0.000_001;

/**
 * Mirrors `labello_domain::geometry::BoundingBox::validate`: finite unit
 * components, positive extents, right and bottom edge within tolerance.
 */
export function wireBoxValid(box: WireBox): boolean {
	const unit = (value: number) =>
		Number.isFinite(value) && value >= -wireEdgeTolerance && value <= 1 + wireEdgeTolerance;
	return (
		unit(box.x) &&
		unit(box.y) &&
		box.width > 0 &&
		box.height > 0 &&
		unit(box.width) &&
		unit(box.height) &&
		box.x + box.width <= 1 + wireEdgeTolerance &&
		box.y + box.height <= 1 + wireEdgeTolerance
	);
}

export function sizeValid(size: Size): boolean {
	return (
		Number.isInteger(size.width) &&
		Number.isInteger(size.height) &&
		size.width > 0 &&
		size.height > 0
	);
}

/** Original pixels to the wire. Returns undefined for a box the server would reject. */
export function toWireBox(rect: Rect, original: Size): WireBox | undefined {
	if (!sizeValid(original) || !isFiniteRect(rect)) return undefined;
	const box = {
		x: rect.x / original.width,
		y: rect.y / original.height,
		width: rect.width / original.width,
		height: rect.height / original.height
	};
	return wireBoxValid(box) ? box : undefined;
}

/** The wire to original pixels. Returns undefined for a box that fails validation. */
export function fromWireBox(box: WireBox, original: Size): Rect | undefined {
	if (!sizeValid(original) || !wireBoxValid(box)) return undefined;
	return {
		x: box.x * original.width,
		y: box.y * original.height,
		width: box.width * original.width,
		height: box.height * original.height
	};
}

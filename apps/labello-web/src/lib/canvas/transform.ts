/**
 * The one viewport transform (decision 04, Rendering): original-image pixels
 * to CSS pixels of the viewport, `screen = image × scale + offset`. The image,
 * every overlay and every hit test use it, so a preview swapped for original
 * detail keeps zoom, pan and geometry exactly.
 */
import { clamp, type Point, type Rect, type Size } from './geometry.js';

/** Zoom is relative to fit: 1 shows the whole image (CNV-18). */
export const minZoom = 1;
export const maxZoom = 48;
export const zoomStep = 1.25;
/** Wheel and touchpad scroll: exp(0.005 × delta), delta limited to ±500 (CNV-17). */
export const wheelRate = 0.005;
export const wheelDeltaLimit = 500;
/** Refocus leaves this margin around the object and shows at least this share of the image (CNV-21). */
export const focusMargin = 1.35;
export const focusMinimumSpan = 0.04;

export interface View {
	zoom: number;
	/** Screen position of the image origin, in CSS pixels. */
	offsetX: number;
	offsetY: number;
}

export interface Transform {
	scale: number;
	offsetX: number;
	offsetY: number;
}

export function fitScale(container: Size, image: Size): number {
	if (container.width <= 0 || container.height <= 0) return 1;
	return Math.min(container.width / image.width, container.height / image.height);
}

export function transformOf(view: View, container: Size, image: Size): Transform {
	return {
		scale: fitScale(container, image) * view.zoom,
		offsetX: view.offsetX,
		offsetY: view.offsetY
	};
}

/** The fitted footprint: where the image sits at zoom 1, centred with letterboxing (CNV-01). */
export function footprint(container: Size, image: Size): Rect {
	const scale = fitScale(container, image);
	const width = image.width * scale;
	const height = image.height * scale;
	return {
		x: (container.width - width) / 2,
		y: (container.height - height) / 2,
		width,
		height
	};
}

export function fitView(container: Size, image: Size): View {
	const fit = footprint(container, image);
	return { zoom: 1, offsetX: fit.x, offsetY: fit.y };
}

/**
 * Keep zoom within bounds and the image covering its fitted footprint, so it
 * can never be panned away from the frame (CNV-18, CNV-20).
 */
export function clampView(view: View, container: Size, image: Size): View {
	const zoom = clamp(Number.isFinite(view.zoom) ? view.zoom : 1, minZoom, maxZoom);
	const fit = footprint(container, image);
	const scale = fitScale(container, image) * zoom;
	const axis = (offset: number, start: number, extent: number, length: number) =>
		clamp(Number.isFinite(offset) ? offset : start, start + extent - length * scale, start);
	return {
		zoom,
		offsetX: axis(view.offsetX, fit.x, fit.width, image.width),
		offsetY: axis(view.offsetY, fit.y, fit.height, image.height)
	};
}

export function imageToScreen(point: Point, transform: Transform): Point {
	return {
		x: point.x * transform.scale + transform.offsetX,
		y: point.y * transform.scale + transform.offsetY
	};
}

export function screenToImage(point: Point, transform: Transform): Point {
	return {
		x: (point.x - transform.offsetX) / transform.scale,
		y: (point.y - transform.offsetY) / transform.scale
	};
}

export function rectToScreen(rect: Rect, transform: Transform): Rect {
	return {
		x: rect.x * transform.scale + transform.offsetX,
		y: rect.y * transform.scale + transform.offsetY,
		width: rect.width * transform.scale,
		height: rect.height * transform.scale
	};
}

/** Keep the same image point under a fixed pointer or a moving pinch centre.
 * Clamp once, after both scaling and translating, to avoid drift near edges. */
export function zoomAt(
	view: View,
	anchor: Point,
	factor: number,
	container: Size,
	image: Size,
	destination = anchor
): View {
	const before = transformOf(view, container, image);
	const zoom = clamp(view.zoom * factor, minZoom, maxZoom);
	const scale = fitScale(container, image) * zoom;
	const pinned = screenToImage(anchor, before);
	return clampView(
		{ zoom, offsetX: destination.x - pinned.x * scale, offsetY: destination.y - pinned.y * scale },
		container,
		image
	);
}

/** Wheel zoom factor from the dominant axis; Y wins ties, scrolling down zooms out. */
export function wheelFactor(deltaX: number, deltaY: number): number {
	const delta = Math.abs(deltaY) >= Math.abs(deltaX) ? deltaY : deltaX;
	return Math.exp(-wheelRate * clamp(delta, -wheelDeltaLimit, wheelDeltaLimit));
}

export function panBy(view: View, dx: number, dy: number, container: Size, image: Size): View {
	return clampView(
		{ zoom: view.zoom, offsetX: view.offsetX + dx, offsetY: view.offsetY + dy },
		container,
		image
	);
}

/** Zoom by one step around the viewport centre (+ and −, CNV-18). */
export function stepZoom(view: View, direction: 1 | -1, container: Size, image: Size): View {
	const center = { x: container.width / 2, y: container.height / 2 };
	return zoomAt(view, center, direction > 0 ? zoomStep : 1 / zoomStep, container, image);
}

/** Bring `rect` into view with a margin and a minimum span (Refocus, CNV-21). */
export function focusView(rect: Rect, container: Size, image: Size): View {
	const span = {
		width: Math.max(rect.width * focusMargin, image.width * focusMinimumSpan),
		height: Math.max(rect.height * focusMargin, image.height * focusMinimumSpan)
	};
	const fit = fitScale(container, image);
	const scale = Math.min(container.width / span.width, container.height / span.height);
	const zoom = clamp(scale / fit, minZoom, maxZoom);
	const applied = fit * zoom;
	const cx = rect.x + rect.width / 2;
	const cy = rect.y + rect.height / 2;
	return clampView(
		{
			zoom,
			offsetX: container.width / 2 - cx * applied,
			offsetY: container.height / 2 - cy * applied
		},
		container,
		image
	);
}

/**
 * A resized viewport keeps the zoom and the image point at its centre, then
 * re-clamps (CNV-18). An unzoomed view stays fitted.
 */
export function resizeView(view: View, before: Size, after: Size, image: Size): View {
	if (before.width <= 0 || before.height <= 0 || view.zoom <= minZoom) return fitView(after, image);
	const centre = screenToImage(
		{ x: before.width / 2, y: before.height / 2 },
		transformOf(view, before, image)
	);
	const scale = fitScale(after, image) * view.zoom;
	return clampView(
		{
			zoom: view.zoom,
			offsetX: after.width / 2 - centre.x * scale,
			offsetY: after.height / 2 - centre.y * scale
		},
		after,
		image
	);
}

/** The part of the image currently on screen, in original pixels. */
export function visibleImageRect(transform: Transform, container: Size, image: Size): Rect {
	const a = screenToImage({ x: 0, y: 0 }, transform);
	const b = screenToImage({ x: container.width, y: container.height }, transform);
	const x = clamp(a.x, 0, image.width);
	const y = clamp(a.y, 0, image.height);
	return {
		x,
		y,
		width: clamp(b.x, 0, image.width) - x,
		height: clamp(b.y, 0, image.height) - y
	};
}

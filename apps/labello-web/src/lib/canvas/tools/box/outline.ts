/**
 * Dashed box outlines in screen pixels (design-system.md, Strokes): every
 * corner is one continuous L-shaped dash, and the gaps along each edge are
 * spread evenly between the corner dashes, so the outline reads as a box at
 * any size and zoom.
 */
import type { Rect } from '../../geometry.js';

const fmt = (value: number) => Number(value.toFixed(2));

/** Dashes along one edge between two corner arms, as [start, end] offsets. */
export function edgeDashes(
	length: number,
	arm: number,
	dash: number,
	gap: number
): [number, number][] {
	const free = length - 2 * arm;
	if (free <= gap) return [];
	// n dashes need n + 1 gaps; use as many as fit with at least the nominal gap.
	const count = Math.max(0, Math.floor((free - gap) / (dash + gap)));
	if (count === 0) return [];
	const spacing = (free - count * dash) / (count + 1);
	return Array.from({ length: count }, (_, index) => {
		const start = arm + spacing * (index + 1) + dash * index;
		return [start, start + dash] as [number, number];
	});
}

/**
 * An SVG path for a dashed outline with continuous L corners. A box too small
 * for two arms per side gets a closed outline instead.
 */
export function dashedOutlinePath(
	rect: Rect,
	options: { dash: number; gap: number; arm: number }
): string {
	const { x, y, width, height } = rect;
	const armX = Math.min(options.arm, width / 2);
	const armY = Math.min(options.arm, height / 2);
	const right = x + width;
	const bottom = y + height;
	if (armX < options.arm && armY < options.arm) {
		return `M${fmt(x)},${fmt(y)}H${fmt(right)}V${fmt(bottom)}H${fmt(x)}Z`;
	}
	const parts = [
		`M${fmt(x)},${fmt(y + armY)}V${fmt(y)}H${fmt(x + armX)}`,
		`M${fmt(right - armX)},${fmt(y)}H${fmt(right)}V${fmt(y + armY)}`,
		`M${fmt(right)},${fmt(bottom - armY)}V${fmt(bottom)}H${fmt(right - armX)}`,
		`M${fmt(x + armX)},${fmt(bottom)}H${fmt(x)}V${fmt(bottom - armY)}`
	];
	for (const [a, b] of edgeDashes(width, armX, options.dash, options.gap)) {
		parts.push(`M${fmt(x + a)},${fmt(y)}H${fmt(x + b)}`);
		parts.push(`M${fmt(right - a)},${fmt(bottom)}H${fmt(right - b)}`);
	}
	for (const [a, b] of edgeDashes(height, armY, options.dash, options.gap)) {
		parts.push(`M${fmt(right)},${fmt(y + a)}V${fmt(y + b)}`);
		parts.push(`M${fmt(x)},${fmt(bottom - a)}V${fmt(bottom - b)}`);
	}
	return parts.join('');
}

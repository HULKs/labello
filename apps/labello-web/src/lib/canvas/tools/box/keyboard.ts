/**
 * Keyboard geometry on the canvas (decision 04, CNV-06/13/32): arrows move
 * the selected box by 1 original pixel, Shift by 10; Alt with an arrow moves
 * the right or bottom edge; Enter adds a box in the middle of the view.
 * Primary-modified chords are left to the action catalogue.
 */
import { clamp, moveRect, resizeRect, type Rect, type Size } from '../../geometry.js';

export const keyboardStep = 1;
export const keyboardLargeStep = 10;

export type BoxKeyCommand =
	| { kind: 'move'; dx: number; dy: number }
	| { kind: 'resize'; dw: number; dh: number }
	| { kind: 'create' };

export interface KeyInput {
	key: string;
	shiftKey: boolean;
	altKey: boolean;
	ctrlKey: boolean;
	metaKey: boolean;
}

const arrows: Record<string, [number, number]> = {
	ArrowLeft: [-1, 0],
	ArrowRight: [1, 0],
	ArrowUp: [0, -1],
	ArrowDown: [0, 1]
};

export function keyCommand(event: KeyInput): BoxKeyCommand | undefined {
	if (event.ctrlKey || event.metaKey) return undefined;
	if (event.key === 'Enter' && !event.shiftKey && !event.altKey) return { kind: 'create' };
	const direction = arrows[event.key];
	if (!direction) return undefined;
	const step = event.shiftKey ? keyboardLargeStep : keyboardStep;
	const [x, y] = direction;
	return event.altKey
		? { kind: 'resize', dw: x * step, dh: y * step }
		: { kind: 'move', dx: x * step, dy: y * step };
}

/** Apply a move or resize to `rect`; the result stays inside the image. */
export function applyKeyCommand(
	rect: Rect,
	command: Exclude<BoxKeyCommand, { kind: 'create' }>,
	image: Size
): Rect {
	if (command.kind === 'move') return moveRect(rect, command.dx, command.dy, image);
	let next = rect;
	if (command.dw !== 0)
		next = resizeRect(next, 'e', { x: next.x + next.width + command.dw, y: 0 }, image);
	if (command.dh !== 0)
		next = resizeRect(next, 's', { x: 0, y: next.y + next.height + command.dh }, image);
	return next;
}

/**
 * A new box from the keyboard: a quarter of the visible image in each
 * direction, centred in the view, on whole original pixels.
 */
export function keyboardCreateRect(visible: Rect, image: Size): Rect {
	const width = clamp(Math.round(visible.width / 4), 1, image.width);
	const height = clamp(Math.round(visible.height / 4), 1, image.height);
	const x = clamp(Math.round(visible.x + (visible.width - width) / 2), 0, image.width - width);
	const y = clamp(Math.round(visible.y + (visible.height - height) / 2), 0, image.height - height);
	return { x, y, width, height };
}

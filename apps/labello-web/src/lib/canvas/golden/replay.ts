/** Replays golden gesture vectors through the box editor, as the viewport would. */
import { BoxEditor } from '../tools/box/editor.svelte.js';
import { clampView, fitView, screenToImage, transformOf, visibleImageRect } from '../transform.js';
import type { ToolFrame } from '../types.js';
import type { GestureVector } from './vectors.js';

export function frameFor(vector: GestureVector): ToolFrame {
	const view = vector.view
		? clampView(vector.view, vector.container, vector.image)
		: fitView(vector.container, vector.image);
	const transform = transformOf(view, vector.container, vector.image);
	return {
		image: vector.image,
		container: vector.container,
		transform,
		visible: visibleImageRect(transform, vector.container, vector.image)
	};
}

/** Replays a gesture vector through the editor exactly as the viewport would. */
export function replayGesture(vector: GestureVector) {
	let next = 0;
	const changes: unknown[] = [];
	const editor = new BoxEditor({
		draft: { objects: structuredClone(vector.objects) },
		classId: 'robot',
		canCreate: vector.canCreate,
		newId: () => `new-${++next}`,
		onChange: (change) => changes.push(change)
	});
	if (vector.selected) editor.select(vector.selected);
	const frame = frameFor(vector);
	const input = (index: number) => ({
		point: screenToImage(vector.path[index]!, frame.transform),
		pointer: 'mouse' as const
	});
	editor.pointerDown(input(0), frame);
	for (let index = 1; index < vector.path.length; index += 1)
		editor.pointerMove(input(index), frame);
	if (vector.cancel) editor.cancel();
	else editor.pointerUp(input(vector.path.length - 1), frame);
	return { editor, changes };
}

import { describe, expect, it } from 'vitest';
import { toWireBox, type Rect } from '../geometry.js';
import { hitTest } from '../tools/box/hit-test.js';
import { applyKeyCommand, keyboardCreateRect, keyCommand } from '../tools/box/keyboard.js';
import {
	fitView,
	focusView,
	imageToScreen,
	panBy,
	resizeView,
	screenToImage,
	transformOf,
	wheelFactor,
	zoomAt,
	type View
} from '../transform.js';
import { replayGesture } from './replay.js';
import { vectors, type TransformVector } from './vectors.js';

const tolerance = vectors.tolerance;

function close(actual: number, expected: number) {
	expect(Math.abs(actual - expected)).toBeLessThanOrEqual(
		tolerance * Math.max(1, Math.abs(expected))
	);
}

function closeRect(actual: Rect | undefined, expected: Rect) {
	expect(actual).toBeDefined();
	close(actual!.x, expected.x);
	close(actual!.y, expected.y);
	close(actual!.width, expected.width);
	close(actual!.height, expected.height);
}

function runTransform(vector: TransformVector) {
	let container = vector.container;
	let view: View = fitView(container, vector.image);
	for (const op of vector.ops) {
		if ('zoomAt' in op)
			view = zoomAt(view, op.zoomAt.anchor, op.zoomAt.factor, container, vector.image);
		else if ('pan' in op) view = panBy(view, op.pan.dx, op.pan.dy, container, vector.image);
		else if ('focus' in op) view = focusView(op.focus, container, vector.image);
		else {
			view = resizeView(view, container, op.resize, vector.image);
			container = op.resize;
		}
	}
	return { view, container };
}

describe('golden transform vectors', () => {
	for (const vector of vectors.transform) {
		it(vector.name, () => {
			const { view, container } = runTransform(vector);
			const transform = transformOf(view, container, vector.image);
			close(view.zoom, vector.expect.zoom);
			close(transform.scale, vector.expect.scale);
			close(transform.offsetX, vector.expect.offsetX);
			close(transform.offsetY, vector.expect.offsetY);
			for (const { screen, image } of vector.points) {
				const toImage = screenToImage(screen, transform);
				close(toImage.x, image.x);
				close(toImage.y, image.y);
				const back = imageToScreen(image, transform);
				close(back.x, screen.x);
				close(back.y, screen.y);
			}
		});
	}

	for (const vector of vectors.wheel) {
		it(`wheel: ${vector.name}`, () =>
			close(wheelFactor(vector.deltaX, vector.deltaY), vector.factor));
	}
});

describe('golden hit vectors', () => {
	const { image, scale, objects } = vectors.hits;
	for (const vector of vectors.hits.cases) {
		it(vector.name, () => {
			const hit = hitTest({ objects }, vector.selected ?? undefined, vector.point, {
				image,
				scale,
				pointer: vector.pointer,
				canCreate: vector.canCreate,
				readOnly: vector.readOnly
			});
			expect(hit).toEqual(vector.expect);
		});
	}
});

describe('golden gesture vectors through the reducer', () => {
	for (const vector of vectors.gestures) {
		it(vector.name, () => {
			const { editor, changes } = replayGesture(vector);
			expect(editor.gesture).toBeUndefined();
			expect(editor.selectedId ?? null).toBe(vector.expect.selected);
			const expected = vector.expect.edit;
			if (!expected) {
				expect(changes).toEqual([]);
				expect(editor.draft.objects).toEqual(vector.objects);
				return;
			}
			expect(changes).toHaveLength(1);
			const id = expected.kind === 'add' ? 'new-1' : expected.id;
			const object = editor.draft.objects.find((candidate) => candidate.id === id);
			closeRect(object?.rect, expected.rect);
			if (expected.kind === 'add')
				expect(object).toMatchObject({ classId: 'robot', role: 'editable' });
		});
	}
});

describe('golden keyboard vectors', () => {
	const { image } = vectors.keyboard;
	for (const vector of vectors.keyboard.cases) {
		it(vector.name, () => {
			const command = keyCommand({
				key: vector.key,
				shiftKey: !!vector.shiftKey,
				altKey: !!vector.altKey,
				ctrlKey: false,
				metaKey: false
			});
			expect(command && command.kind !== 'create').toBe(true);
			if (!command || command.kind === 'create') return;
			closeRect(applyKeyCommand(vector.rect, command, image), vector.expect);
		});
	}
	for (const vector of vectors.keyboard.create) {
		it(vector.name, () => closeRect(keyboardCreateRect(vector.visible, image), vector.expect));
	}
});

describe('golden wire vectors', () => {
	for (const vector of vectors.wire) {
		it(vector.name, () => {
			const box = toWireBox(vector.rect, vector.original);
			if (vector.expect === null) {
				expect(box).toBeUndefined();
				return;
			}
			closeRect(box, vector.expect);
		});
	}
});

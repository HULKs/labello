import { flushSync } from 'svelte';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { createRendererPalette } from '#lib/design/palette.js';
import { vectors } from './golden/vectors.js';
import { replayGesture, frameFor } from './golden/replay.js';
import BoxOverlay from './tools/box/BoxOverlay.svelte';
import { BoxEditor } from './tools/box/editor.svelte.js';
import type { BoxDraft } from './tools/box/model.js';
import { rectToScreen } from './transform.js';
import { ViewportController } from './viewport.svelte.js';
import EditorCanvas from './editors/EditorCanvas.svelte';
import { polylineModule } from '#lib/test/polyline/module.js';

const palette = createRendererPalette([
	{ id: 'robot', name: 'Robot' },
	{ id: 'ball', name: 'Ball' }
]);

const scene: BoxDraft = {
	objects: [
		{
			id: 'a',
			classId: 'robot',
			role: 'editable',
			rect: { x: 100, y: 20, width: 400, height: 300 }
		},
		{
			id: 's',
			classId: 'robot',
			role: 'suggested',
			rect: { x: 900, y: 600, width: 200, height: 200 }
		},
		{
			id: 'c',
			classId: 'ball',
			role: 'context',
			rect: { x: 1200, y: 100, width: 100, height: 100 }
		},
		{
			id: 'x',
			classId: 'ball',
			role: 'suppressed',
			suppressedBy: 'a',
			rect: { x: 110, y: 30, width: 380, height: 290 }
		}
	]
};

async function overlay(editor: BoxEditor, showSuppressed = false) {
	const vector = vectors.gestures[0]!;
	const frame = frameFor(vector);
	const screen = await render(BoxOverlay, { editor, frame, palette, showSuppressed });
	return { frame, root: screen.container };
}

describe('box renderer', () => {
	it('draws committed golden edits where the transform puts them', async () => {
		for (const vector of vectors.gestures) {
			const edit = vector.expect.edit;
			if (!edit) continue;
			const { editor } = replayGesture(vector);
			const frame = frameFor(vector);
			const { container, unmount } = await render(BoxOverlay, { editor, frame, palette });
			const id = edit.kind === 'add' ? 'new-1' : edit.id;
			const outline = container.querySelector(`[data-object-id="${id}"] [data-mark="outline"]`)!;
			const expected = rectToScreen(edit.rect, frame.transform);
			for (const key of ['x', 'y', 'width', 'height'] as const)
				expect(Number(outline.getAttribute(key))).toBeCloseTo(expected[key], 4);
			expect(container.querySelectorAll('[data-handle]')).toHaveLength(8);
			await unmount();
		}
	});

	it('gives each role its stroke form and never shows suppressed boxes unasked', async () => {
		const editor = new BoxEditor({ draft: scene, className: (id) => palette.byId.get(id)?.name });
		let { root } = await overlay(editor);
		expect(root.querySelector('[data-object-id="x"]')).toBeNull();
		// Context marks have no glyph; selectable ones do, hollow for suggestions.
		expect(root.querySelector('[data-glyph="c"]')).toBeNull();
		expect(root.querySelector('[data-glyph="s"]')?.getAttribute('fill')).toBe('none');
		// The hollow glyph keeps the always-black halo under its class stroke (A5).
		const glyphHalo = root.querySelector('[data-glyph-halo="s"]')!;
		expect(glyphHalo.getAttribute('stroke')).toBe('#000000');
		expect(glyphHalo.nextElementSibling?.getAttribute('data-glyph')).toBe('s');
		expect(root.querySelector('[data-glyph-halo="a"]')).toBeNull();
		expect(root.querySelector('[data-glyph="a"]')?.getAttribute('fill')).toBe(
			palette.byId.get('robot')!.color
		);
		expect(root.querySelector('[data-object-id="s"] path[data-mark="outline"]')).not.toBeNull();
		expect(root.querySelectorAll('[data-handle]')).toHaveLength(0);
		root.remove();

		({ root } = await overlay(editor, true));
		const suppressed = root.querySelector('[data-object-id="x"] [data-mark="outline"]')!;
		expect(suppressed.getAttribute('stroke')).toBe('#a89fb4');
		expect(suppressed.getAttribute('stroke-dasharray')).toBe('10 3 2 3');
	});

	it('puts handles and the live-size tag only on the active editable box, below it when clipped', async () => {
		const editor = new BoxEditor({ draft: scene, className: (id) => palette.byId.get(id)?.name });
		editor.select('a');
		const { root, frame } = await overlay(editor);
		expect(root.querySelectorAll('[data-handle]')).toHaveLength(8);
		// The handles are named, outside the decorative layer.
		const group = root.querySelector('[data-testid="box-handles"]')!;
		expect(group.closest('[aria-hidden="true"]')).toBeNull();
		expect(group.getAttribute('role')).toBe('group');
		expect(group.getAttribute('aria-label')).toContain('Resize handles for Robot 1');
		expect(
			[...group.querySelectorAll('[role="img"]')].map((handle) => handle.getAttribute('aria-label'))
		).toEqual([
			'Top left corner',
			'Top edge',
			'Top right corner',
			'Right edge',
			'Bottom right corner',
			'Bottom edge',
			'Bottom left corner',
			'Left edge'
		]);
		const tag = root.querySelector<HTMLElement>('[data-testid="active-tag"]')!;
		expect(tag.textContent).toContain('Robot');
		expect(tag.textContent).toContain('400 × 300');
		// Box a starts 10 CSS pixels from the top: no room above, so the tag sits below it.
		const box = rectToScreen(scene.objects[0]!.rect, frame.transform);
		expect(parseFloat(tag.style.top)).toBeGreaterThan(box.y + box.height);
		root.remove();

		editor.readOnly = true;
		const readOnly = (await overlay(editor)).root;
		expect(readOnly.querySelectorAll('[data-handle]')).toHaveLength(0);
	});

	it('mirrors list focus as a dotted ring on a non-active object', async () => {
		const editor = new BoxEditor({ draft: scene });
		editor.select('a');
		editor.focusedId = 's';
		const { root } = await overlay(editor);
		expect(root.querySelector('[data-focus-ring="s"] rect[stroke-dasharray]')).not.toBeNull();
	});
});

describe('viewport controller', () => {
	it('can be fed from a host effect without looping, and keeps the view for the same image', () => {
		const controller = new ViewportController();
		controller.resize({ width: 800, height: 600 });
		let image = $state({ width: 1600, height: 1200 });
		let key = $state('one');
		const stop = $effect.root(() => {
			$effect(() => controller.setImage(image, key));
		});
		flushSync();
		controller.zoomIn();
		const zoomed = controller.view;
		// Original detail of the same image: same key, view kept.
		image = { width: 1600, height: 1200 };
		flushSync();
		expect(controller.view).toEqual(zoomed);
		// The next claim: another image, fitted.
		key = 'two';
		flushSync();
		expect(controller.view.zoom).toBe(1);
		stop();
	});
});

describe('editor hosts', () => {
	it('render whatever overlay a registered module supplies', async () => {
		const controller = new ViewportController();
		controller.resize({ width: 400, height: 300 });
		controller.setImage({ width: 800, height: 600 }, 'probe');
		const editor = polylineModule.create({
			draft: {
				lines: [
					{
						id: 'l1',
						classId: 'lane',
						points: [
							{ x: 0, y: 0 },
							{ x: 400, y: 300 }
						]
					}
				]
			}
		});
		const screen = await render(EditorCanvas, {
			module: polylineModule,
			editor,
			controller,
			picture: undefined,
			palette
		});
		const line = screen.container.querySelector(
			'[data-testid="polyline-overlay"] [data-line="l1"]'
		);
		expect(line?.getAttribute('points')).toBe('0,0 200,150');
	});
});

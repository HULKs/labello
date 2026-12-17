import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { recordedCapabilities, type CapabilityManifest } from '#lib/api/contract.js';
import {
	bundledEditors,
	defineEditorModule,
	editingFor,
	resolveKind,
	resolveKinds,
	type EditorModule,
	type RegisteredEditor
} from './editors/registry.js';
import { PolylineEditor, type PolylineDraft } from '#lib/test/polyline/editor.js';
import { polylineModule, polylineModuleTyped } from '#lib/test/polyline/module.js';
import BoxOverlay from './tools/box/BoxOverlay.svelte';
import { ViewportController } from './viewport.svelte.js';
import { EditHistory } from './history.js';
import {
	detailPixelLimit,
	ImageSource,
	previewByteLimit,
	type ImageFetch
} from './image-source.svelte.js';
import { changesFrom, draftFromAnnotations } from './tools/box/codec.js';
import { BoxEditor, type BoxChange } from './tools/box/editor.svelte.js';
import type { BoxDraft } from './tools/box/model.js';
import { dashedOutlinePath, edgeDashes } from './tools/box/outline.js';
import { fitView, focusView, resizeView, transformOf, visibleImageRect } from './transform.js';
import type { ToolFrame } from './types.js';

const manifest = recordedCapabilities as unknown as CapabilityManifest;
const image = { width: 1600, height: 1200 };
const container = { width: 800, height: 600 };

function frame(): ToolFrame {
	const transform = transformOf(fitView(container, image), container, image);
	return { image, container, transform, visible: visibleImageRect(transform, container, image) };
}

function key(key: string, modifiers: Partial<KeyboardEventInit> = {}) {
	return {
		key,
		shiftKey: false,
		altKey: false,
		ctrlKey: false,
		metaKey: false,
		...modifiers
	} as KeyboardEvent;
}

const draft: BoxDraft = {
	objects: [
		{
			id: 'a',
			classId: 'robot',
			role: 'editable',
			version: 3,
			rect: { x: 100, y: 100, width: 400, height: 300 }
		},
		{
			id: 'b',
			classId: 'ball',
			role: 'editable',
			version: 1,
			rect: { x: 800, y: 600, width: 50, height: 50 }
		},
		{ id: 'c', classId: 'ball', role: 'context', rect: { x: 0, y: 0, width: 10, height: 10 } }
	]
};

describe('grouped undo', () => {
	it('merges edits in one group within 600 ms and splits after', () => {
		const history = new EditHistory<number>();
		history.record(0, 'keys:a', 1000);
		history.record(1, 'keys:a', 1500);
		history.record(2, 'keys:a', 2050);
		expect(history.depth).toBe(1);
		history.record(3, 'keys:a', 2700);
		expect(history.depth).toBe(2);
		expect(history.undo(4)).toBe(3);
		expect(history.undo(3)).toBe(0);
		expect(history.redo(0)).toBe(3);
	});

	it('clears redo on a new edit and keeps at most the limit', () => {
		const history = new EditHistory<number>({ limit: 3 });
		for (let step = 0; step < 5; step += 1) history.record(step);
		expect(history.depth).toBe(3);
		history.undo(5);
		expect(history.canRedo).toBe(true);
		history.record(9);
		expect(history.canRedo).toBe(false);
	});

	it('never merges across a sealed step or a different group', () => {
		const history = new EditHistory<number>();
		history.record(0, 'keys:a', 0);
		history.seal();
		history.record(1, 'keys:a', 10);
		history.record(2, 'keys:b', 20);
		expect(history.depth).toBe(3);
	});
});

describe('box editor', () => {
	it('groups a run of arrow presses into one undo step', () => {
		const changes: BoxChange[] = [];
		const editor = new BoxEditor({ draft, onChange: (change) => changes.push(change) });
		editor.select('a');
		for (let press = 0; press < 5; press += 1)
			expect(editor.keydown(key('ArrowRight'), frame())).toBe(true);
		expect(editor.selected?.rect.x).toBe(105);
		expect(changes.map((change) => change.cause)).toEqual(['edit', 'edit', 'edit', 'edit', 'edit']);
		expect(editor.undo()).toBe(true);
		expect(editor.selected?.rect.x).toBe(100);
		expect(editor.canUndo).toBe(false);
		expect(editor.redo()).toBe(true);
		expect(editor.selected?.rect.x).toBe(105);
		expect(changes.at(-1)?.cause).toBe('redo');
	});

	it('leaves Primary chords and unselected arrows to the action catalogue', () => {
		const editor = new BoxEditor({ draft });
		expect(editor.keydown(key('ArrowRight'), frame())).toBe(false);
		editor.select('a');
		expect(editor.keydown(key('z', { ctrlKey: true }), frame())).toBe(false);
		expect(editor.keydown(key('ArrowLeft', { metaKey: true }), frame())).toBe(false);
	});

	it('adds a box with Enter only where drawing is allowed', () => {
		let next = 0;
		const editor = new BoxEditor({ draft, classId: 'robot', newId: () => `k${++next}` });
		expect(editor.keydown(key('Enter'), frame())).toBe(false);
		editor.canCreate = true;
		expect(editor.keydown(key('Enter'), frame())).toBe(true);
		expect(editor.selected).toMatchObject({
			id: 'k1',
			classId: 'robot',
			rect: { x: 600, y: 450, width: 400, height: 300 }
		});
	});

	it('deletes, selects around and describes objects without coordinates alone', () => {
		const editor = new BoxEditor({
			draft,
			className: (id) => ({ robot: 'Robot', ball: 'Ball' })[id]
		});
		editor.selectAdjacent(1);
		expect(editor.selectedId).toBe('a');
		editor.selectAdjacent(1);
		expect(editor.selectedId).toBe('b');
		editor.selectAdjacent(1);
		expect(editor.selectedId).toBe('a');
		expect(editor.description).toContain('Robot 1 selected, 1 of 2, 400 by 300 pixels.');
		expect(editor.deleteSelected()).toBe(true);
		expect(editor.selectedId).toBeUndefined();
		expect(editor.draft.objects.map((object) => object.id)).toEqual(['b', 'c']);
		editor.undo();
		expect(editor.draft.objects.map((object) => object.id)).toEqual(['a', 'b', 'c']);
	});

	it('never edits read-only or context objects', () => {
		const editor = new BoxEditor({ draft, readOnly: true });
		editor.select('a');
		expect(editor.canDelete).toBe(false);
		expect(editor.keydown(key('ArrowRight'), frame())).toBe(false);
		editor.select('c');
		expect(editor.selectedId).toBe('a');
		expect(editor.description).toContain('View only.');
	});

	it('read-only abandons the gesture in flight and makes undo and redo no-ops', () => {
		const changes: BoxChange[] = [];
		const editor = new BoxEditor({
			draft,
			canCreate: true,
			classId: 'robot',
			onChange: (change) => changes.push(change)
		});
		editor.select('a');
		editor.keydown(key('ArrowDown'), frame());
		expect(changes).toHaveLength(1);
		expect(editor.pointerDown({ point: { x: 1400, y: 1100 }, pointer: 'mouse' }, frame())).toBe(
			true
		);
		editor.pointerMove({ point: { x: 1500, y: 1150 }, pointer: 'mouse' }, frame());
		expect(editor.active).toBe(true);
		editor.readOnly = true;
		expect(editor.active).toBe(false);
		editor.pointerUp({ point: { x: 1550, y: 1180 }, pointer: 'mouse' }, frame());
		const before = editor.draft;
		expect(editor.canUndo).toBe(false);
		expect(editor.undo()).toBe(false);
		expect(editor.redo()).toBe(false);

		expect(editor.draft).toBe(before);
		expect(changes).toHaveLength(1);
		editor.readOnly = false;
		expect(editor.undo()).toBe(true);
	});

	it('clears undo when the host loads a new draft', () => {
		const editor = new BoxEditor({ draft });
		editor.select('a');
		editor.keydown(key('ArrowDown'), frame());
		expect(editor.canUndo).toBe(true);
		editor.load(draft);
		expect(editor.canUndo).toBe(false);
		expect(editor.selectedId).toBeUndefined();
	});
});

describe('editor registry', () => {
	it('edits bounding boxes and poses from the recorded descriptors', () => {
		const kinds = resolveKinds(manifest);
		expect(kinds.map((kind) => [kind.capability.key.id, kind.status])).toEqual([
			['bounding_box', 'editable'],
			['skeleton', 'editable']
		]);
		expect(editingFor(manifest, 'bounding_box')).toMatchObject({
			status: 'editable',
			editor: { geometry: 'box' }
		});
		expect(editingFor(manifest, 'skeleton')).toMatchObject({
			status: 'editable',
			editor: { geometry: 'pose' }
		});
	});

	it('lists kinds without a bundled editor read-only, with a reason', () => {
		const boxesOnly = bundledEditors.filter((module) => module.geometry === 'box');
		expect(editingFor(manifest, 'skeleton', boxesOnly)).toMatchObject({
			status: 'readOnly',
			reason: 'unknownKind',
			message: 'Skeleton can be viewed but not edited in this version of Labello.'
		});
		const polyline = {
			...manifest.kinds[0]!,
			key: { id: 'polyline', revision: 1 },
			displayName: 'Polyline'
		};
		expect(resolveKind(polyline)).toMatchObject({ status: 'readOnly', reason: 'unknownKind' });
		expect(editingFor(manifest, 'classification')).toBeUndefined();
	});

	it('registers a test-only polyline module without a core change', () => {
		const polyline = {
			...manifest.kinds[0]!,
			key: { id: 'polyline', revision: 1 },
			displayName: 'Polyline',
			draftSchema: { type: 'object', required: ['points'] }
		};
		const modules = [...bundledEditors, polylineModule];
		const editing = resolveKind(polyline, modules);
		expect(editing).toMatchObject({ status: 'editable', editor: { geometry: 'polyline' } });
		if (editing.status !== 'editable') return;
		const changes: unknown[] = [];
		const editor = editing.editor.create({
			draft: { lines: [] } satisfies PolylineDraft,
			classId: 'lane',
			onChange: (change) => changes.push(change)
		});
		expect(editor).toBeInstanceOf(PolylineEditor);
		expect(editing.editor.Overlay).toBe(polylineModuleTyped.Overlay);
		const at = (x: number, y: number) => ({ point: { x, y }, pointer: 'mouse' as const });
		expect(editor.pointerDown(at(1, 1), frame())).toBe(true);
		editor.pointerUp(at(5, 5), frame());
		expect(editor.objectCount).toBe(1);
		expect(changes).toHaveLength(1);
		// Box still resolves beside it.
		expect(resolveKind(manifest.kinds[0]!, modules)).toMatchObject({ status: 'editable' });
	});

	it('types a module by its own draft and editor and erases it once on registration', () => {
		expectTypeOf(polylineModule).toEqualTypeOf<RegisteredEditor>();
		expectTypeOf(polylineModuleTyped.create).returns.toEqualTypeOf<PolylineEditor>();
		expectTypeOf<RegisteredEditor['key']['id']>().toEqualTypeOf<string>();
		// A module cannot pair its editor with another kind's overlay.
		const mismatched: EditorModule<PolylineDraft, PolylineEditor> = {
			...polylineModuleTyped,
			// @ts-expect-error BoxOverlay draws a BoxEditor, not a PolylineEditor.
			Overlay: BoxOverlay
		};
		expect(defineEditorModule(mismatched).key.id).toBe('polyline');
	});

	it('refuses a newer revision or a draft schema without its fields', () => {
		const box = manifest.kinds[0]!;
		expect(resolveKind({ ...box, key: { id: 'bounding_box', revision: 2 } })).toMatchObject({
			status: 'readOnly',
			reason: 'unsupportedRevision'
		});
		expect(
			resolveKind({ ...box, draftSchema: { type: 'object', required: ['x', 'y', 'w', 'h'] } })
		).toMatchObject({ status: 'readOnly', reason: 'schemaMismatch' });
	});
});

describe('box codec', () => {
	const original = { width: 1000, height: 500 };

	it('reads server annotations in original pixels and skips other geometry', () => {
		expect(
			draftFromAnnotations(
				[
					{
						annotationId: 'a',
						classId: 'robot',
						version: 2,
						geometry: { kind: 'box', x: 0.1, y: 0.2, width: 0.5, height: 0.4 }
					},
					{
						annotationId: 'p',
						classId: 'robot',
						version: 1,
						geometry: { kind: 'pose', slots: [], templateRevision: 'r' }
					},
					{
						annotationId: 'bad',
						classId: 'robot',
						version: 1,
						geometry: { kind: 'box', x: 0.9, y: 0, width: 0.5, height: 0.1 }
					}
				],
				original
			)
		).toEqual([
			{
				id: 'a',
				classId: 'robot',
				role: 'editable',
				version: 2,
				rect: { x: 100, y: 100, width: 500, height: 200 }
			}
		]);
	});

	it('turns a draft into adds, versioned edits and removals', () => {
		const baseline: BoxDraft = {
			objects: [
				{
					id: 'kept',
					classId: 'robot',
					role: 'editable',
					version: 4,
					rect: { x: 0, y: 0, width: 100, height: 100 }
				},
				{
					id: 'moved',
					classId: 'robot',
					role: 'editable',
					version: 2,
					rect: { x: 0, y: 0, width: 100, height: 100 }
				},
				{
					id: 'gone',
					classId: 'robot',
					role: 'editable',
					version: 7,
					rect: { x: 0, y: 0, width: 100, height: 100 }
				},
				{ id: 'ctx', classId: 'ball', role: 'context', rect: { x: 0, y: 0, width: 1, height: 1 } }
			]
		};
		const next: BoxDraft = {
			objects: [
				baseline.objects[0]!,
				{ ...baseline.objects[1]!, rect: { x: 500, y: 250, width: 100, height: 100 } },
				{
					id: 'new',
					classId: 'ball',
					role: 'editable',
					rect: { x: 0, y: 0, width: 1000, height: 500 }
				}
			]
		};
		expect(changesFrom(baseline, next, original)).toEqual({
			ok: true,
			changes: [
				{
					kind: 'edit',
					annotationId: 'moved',
					expectedVersion: 2,
					geometry: { kind: 'box', x: 0.5, y: 0.5, width: 0.1, height: 0.2 }
				},
				{
					kind: 'add',
					annotationId: 'new',
					classId: 'ball',
					geometry: { kind: 'box', x: 0, y: 0, width: 1, height: 1 }
				},
				{ kind: 'remove', annotationId: 'gone', expectedVersion: 7 }
			]
		});
	});
});

describe('dashed outlines', () => {
	it('spreads edge gaps evenly between the corner arms', () => {
		const dashes = edgeDashes(100, 12, 8, 6);
		expect(dashes.length).toBe(5);
		const gaps = [
			dashes[0]![0] - 12,
			...dashes.slice(1).map((dash, index) => dash[0] - dashes[index]![1]),
			100 - 12 - dashes.at(-1)![1]
		];
		for (const gap of gaps) expect(gap).toBeCloseTo(gaps[0]!, 9);
		expect(gaps[0]!).toBeGreaterThanOrEqual(6);
	});

	it('draws a closed outline for a box too small for its corners', () => {
		expect(
			dashedOutlinePath({ x: 0, y: 0, width: 10, height: 10 }, { dash: 8, gap: 6, arm: 12 })
		).toBe('M0,0H10V10H0Z');
	});
});

describe('image source', () => {
	function png(width: number, height: number, original = { width: 4000, height: 3000 }) {
		return new Response(new Uint8Array(16), {
			headers: {
				'x-image-width': String(width),
				'x-image-height': String(height),
				'x-original-width': String(original.width),
				'x-original-height': String(original.height)
			}
		});
	}

	function source(fetch: ImageFetch, decoded = { width: 1280, height: 960 }) {
		let urls = 0;
		const revoked: string[] = [];
		const images = new ImageSource({
			fetch,
			decode: (url) =>
				Promise.resolve(url.includes('detail') ? { width: 4000, height: 3000 } : decoded),
			createUrl: () => `blob:${++urls}`,
			revokeUrl: (url) => revoked.push(url)
		});
		return { images, revoked };
	}

	it('shows the Data Saver preview in original-pixel space, then swaps in original detail', async () => {
		const requested: string[] = [];
		let created = 0;
		const revoked: string[] = [];
		const images = new ImageSource({
			fetch: (url) => {
				requested.push(url);
				return Promise.resolve(
					url.endsWith('/detail') ? new Response(new Uint8Array(32)) : png(1280, 960)
				);
			},
			decode: (url) =>
				Promise.resolve(
					url === 'blob:2' ? { width: 4000, height: 3000 } : { width: 1280, height: 960 }
				),
			createUrl: () => `blob:${++created}`,
			revokeUrl: (url) => revoked.push(url)
		});
		await images.load({ datasetId: 'd 1', imageId: 'i/2' });
		expect(requested[0]).toBe(
			'/api/datasets/d%201/images/i%2F2/encoded-preview?profile=data_saver_v1'
		);
		expect(images.phase).toBe('ready');
		expect(images.original).toEqual({ width: 4000, height: 3000 });
		expect(images.picture).toMatchObject({
			quality: 'preview',
			pixels: { width: 1280, height: 960 }
		});
		await images.loadOriginalDetail();
		expect(requested[1]).toBe('/api/datasets/d%201/images/i%2F2/detail');
		expect(images.detail).toBe('loaded');
		expect(images.picture).toMatchObject({ url: 'blob:2', quality: 'original' });
		expect(revoked).toEqual(['blob:1']);
		images.dispose();
		expect(revoked).toEqual(['blob:1', 'blob:2']);
		expect(images.liveUrls).toBe(0);
	});

	it('decodes the reserved picture before handoff and releases unused pictures', async () => {
		const decode = vi.fn(() => Promise.resolve({ width: 1280, height: 960 }));
		const revokeUrl = vi.fn();
		let created = 0;
		const images = new ImageSource({
			fetch: () => Promise.resolve(png(1280, 960)),
			decode,
			createUrl: () => `blob:${++created}`,
			revokeUrl
		});
		const ref = (imageId: string) => ({ datasetId: 'd', imageId });
		await images.load(ref('a'));
		images.preload([ref('b'), ref('c')]);
		await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(3));
		expect(images.shows(ref('a'))).toBe(true);
		await images.load(ref('b'));
		expect(images.shows(ref('b'))).toBe(true);
		expect(decode).toHaveBeenCalledTimes(3);
		images.preload([]);
		await vi.waitFor(() => expect(images.liveUrls).toBe(1));
		images.dispose();
		expect(revokeUrl).toHaveBeenCalledTimes(3);
	});

	it('fetches at most four previews ahead even with a full reservation queue', async () => {
		const requested: string[] = [];
		const { images } = source((url) => {
			requested.push(url);
			return Promise.resolve(png(1280, 960));
		});
		const ref = (imageId: string) => ({ datasetId: 'd', imageId });
		await images.load(ref('current'));
		images.preload(Array.from({ length: 200 }, (_, index) => ref(String(index))));
		expect(requested).toEqual(
			['current', '0', '1', '2', '3'].map(
				(id) => `/api/datasets/d/images/${id}/encoded-preview?profile=data_saver_v1`
			)
		);
		images.dispose();
	});

	it('opens a preloaded image without another request, and drops what is no longer next', async () => {
		const requested: string[] = [];
		const aborted: string[] = [];
		const { images } = source((url, { signal }) => {
			const id = url.split('/')[5]!;
			requested.push(id);
			signal.addEventListener('abort', () => aborted.push(id));
			return Promise.resolve(png(1280, 960));
		});
		const ref = (imageId: string) => ({ datasetId: 'd', imageId });
		await images.load(ref('a'));
		images.preload(['a', 'b', 'c'].map(ref));
		expect(requested).toEqual(['a', 'b', 'c']);
		// Preloading changes nothing on screen.
		expect(images.shows(ref('a'))).toBe(true);
		expect(images.liveUrls).toBe(1);
		await images.load(ref('b'));
		expect(requested).toEqual(['a', 'b', 'c']);
		expect(images.shows(ref('b'))).toBe(true);
		images.preload([ref('d')]);
		expect(aborted).toEqual(['a', 'c']);
		images.dispose();
		expect(aborted).toEqual(['a', 'c', 'd']);
	});

	it('never passes off the previous image as one that is loading or failed', async () => {
		let answer: ((response: Response) => void) | undefined;
		const { images } = source((url) =>
			url.includes('/a/')
				? Promise.resolve(png(1280, 960))
				: new Promise((resolve) => (answer = resolve))
		);
		await images.load({ datasetId: 'd', imageId: 'a' });
		const next = images.load({ datasetId: 'd', imageId: 'b' });
		expect(images.picture).toBeDefined();
		expect(images.shows({ datasetId: 'd', imageId: 'b' })).toBe(false);
		await vi.waitFor(() => expect(answer).toBeDefined());
		answer?.(new Response(null, { status: 500 }));
		await next;
		expect(images.phase).toBe('failed');
		expect(images.picture).toBeUndefined();
		expect(images.liveUrls).toBe(0);
	});

	it('refuses oversize previews and originals before decoding them', async () => {
		const big = new Response(new Uint8Array(8), {
			headers: {
				'content-length': String(previewByteLimit + 1),
				'x-image-width': '10',
				'x-image-height': '10',
				'x-original-width': '10',
				'x-original-height': '10'
			}
		});
		const { images } = source(() => Promise.resolve(big), { width: 10, height: 10 });
		await images.load({ datasetId: 'd', imageId: 'i' });
		expect(images.phase).toBe('failed');

		const side = Math.ceil(Math.sqrt(detailPixelLimit)) + 1;
		const huge = source(() => Promise.resolve(png(1280, 960, { width: side, height: side })));
		await huge.images.load({ datasetId: 'd', imageId: 'i' });
		expect(huge.images.phase).toBe('ready');
		expect(huge.images.detail).toBe('tooLarge');
	});

	it('rejects a preview whose decoded size disagrees with its headers', async () => {
		const { images, revoked } = source(() => Promise.resolve(png(1280, 960)), {
			width: 640,
			height: 480
		});
		await images.load({ datasetId: 'd', imageId: 'i' });
		expect(images.phase).toBe('failed');
		expect(images.picture).toBeUndefined();
		expect(revoked).toHaveLength(1);
	});

	it('keeps the current picture while the next image loads and ignores superseded answers', async () => {
		let release: (() => void) | undefined;
		const gate = new Promise<void>((done) => (release = done));
		let calls = 0;
		const { images } = source(async (_url, init) => {
			calls += 1;
			if (calls === 2) {
				await gate;
				if (init.signal.aborted) throw new DOMException('aborted', 'AbortError');
			}
			return png(1280, 960);
		});
		await images.load({ datasetId: 'd', imageId: 'one' });
		const first = images.picture;
		const slow = images.load({ datasetId: 'd', imageId: 'two' });
		expect(images.phase).toBe('loading');
		expect(images.picture).toBe(first);
		const third = images.load({ datasetId: 'd', imageId: 'three' });
		release!();
		await Promise.all([slow, third]);
		expect(images.ref?.imageId).toBe('three');
		expect(images.phase).toBe('ready');
		expect(images.liveUrls).toBe(1);
	});
});

describe('viewport view changes', () => {
	it('reframes the current selection on resize until manual navigation or an image change', () => {
		const desktop = { width: 800, height: 900 };
		const short = { width: 320, height: 79 };
		let selection = { x: 400, y: 240, width: 192, height: 360 };
		const controller = new ViewportController(() => selection);
		controller.resize(desktop);
		controller.setImage(image, 'one');
		controller.focus(selection);
		selection = { ...selection, x: 800 };
		controller.setImage(image, 'one');
		controller.resize(short);
		expect(controller.view).toEqual(focusView(selection, short, image));

		for (const navigate of [
			() => controller.zoomIn(),
			() => controller.pan(15, 5),
			() => controller.fit()
		]) {
			controller.focus(selection);
			navigate();
			const manual = controller.view;
			controller.resize(desktop);
			expect(controller.view).toEqual(resizeView(manual, short, desktop, image));
			controller.resize(short);
		}

		controller.focus(selection);
		controller.setImage(image, 'two');
		controller.resize(desktop);
		expect(controller.view).toEqual(fitView(desktop, image));
	});

	it('keeps a moving pinch anchored even when zooming out at a pan limit', () => {
		const controller = new ViewportController();
		controller.resize(container);
		controller.setImage(image, 'one');
		controller.zoomAround({ x: 0, y: 0 }, 2);
		// Moving the centre towards the corner offsets the change of scale exactly.
		controller.zoomAround({ x: 150, y: 100 }, 0.8, { x: 120, y: 80 });
		expect(controller.view).toEqual({ zoom: 1.6, offsetX: 0, offsetY: 0 });
	});

	it('tells listeners on every navigation request and on a transform change', () => {
		const controller = new ViewportController();
		controller.resize(container);
		controller.setImage(image, 'one');
		let calls = 0;
		const stop = controller.onViewChange(() => (calls += 1));
		// Already fitted at minimum zoom: each request is a clamped no-op but still a request.
		const fitted = controller.view;
		controller.fit();
		controller.zoomOut();
		controller.wheel({ x: 10, y: 10 }, 0, 100);
		controller.pan(40, 40);
		expect(controller.view).toEqual(fitted);
		expect(calls).toBe(4);
		controller.zoomIn();
		expect(calls).toBe(5);
		controller.focus({ x: 10, y: 10, width: 20, height: 20 });
		expect(calls).toBe(6);
		controller.resize({ width: 700, height: 600 });
		expect(calls).toBe(7);
		// A refreshed preview of the same image keeps the view and is no request.
		controller.setImage(image, 'one');
		expect(calls).toBe(7);
		controller.resize({ width: 700, height: 600 });
		expect(calls).toBe(7);
		stop();
		controller.zoomIn();
		expect(calls).toBe(7);
	});
});

it('a blank drag redraws only the exact pending companion and keeps the box identity', () => {
	const changes: BoxChange[] = [];
	const editor = new BoxEditor({ draft, onChange: (change) => changes.push(change) });
	editor.select('a');
	const begin = { pointer: 'mouse' as const, point: { x: 1200, y: 900 } };
	const end = { pointer: 'mouse' as const, point: { x: 1450, y: 1150 } };
	const scene = frame();
	expect(editor.pointerDown(begin, scene)).toBe(false);
	editor.redrawBox = { id: 'a', version: 4 };
	expect(editor.pointerDown(begin, scene)).toBe(false);
	editor.redrawBox = { id: 'a', version: 3 };
	expect(editor.pointerDown(begin, scene)).toBe(true);
	editor.redrawBox = undefined;
	editor.pointerUp(end, scene);
	expect(changes).toEqual([]);
	editor.redrawBox = { id: 'a', version: 3 };
	expect(editor.pointerDown(begin, scene)).toBe(true);
	editor.pointerUp(end, scene);
	expect(changes.map(({ edit }) => edit)).toEqual([
		{
			kind: 'change',
			id: 'a',
			before: draft.objects[0]!.rect,
			rect: { x: 1200, y: 900, width: 250, height: 250 }
		}
	]);
	expect(editor.draft.objects).toHaveLength(draft.objects.length);
	expect(editor.selected?.version).toBe(3);
});

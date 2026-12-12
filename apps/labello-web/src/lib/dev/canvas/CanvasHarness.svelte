<script lang="ts">
	import { onDestroy } from 'svelte';
	import { Fullscreen, Hand, Minus, Plus, ScanSearch, LocateFixed } from '@lucide/svelte';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import { offerEditingActions, offerViewportActions } from '#lib/canvas/actions.svelte.js';
	import EditorCanvas from '#lib/canvas/editors/EditorCanvas.svelte';
	import { bundledEditors, editingFor } from '#lib/canvas/editors/registry.js';
	import type { Size } from '#lib/canvas/geometry.js';
	import { ImageSource } from '#lib/canvas/image-source.svelte.js';
	import type { BoxDraft } from '#lib/canvas/tools/box/model.js';
	import { vectors } from '#lib/canvas/golden/vectors.js';
	import type { DraftChange } from '#lib/canvas/types.js';
	import { ViewportController } from '#lib/canvas/viewport.svelte.js';
	import { recordedCapabilities, type CapabilityManifest } from '#lib/api/contract.js';
	import { createRendererPalette } from '#lib/design/palette.js';
	import { canvas as copy } from '#lib/strings/en.js';
	import { denseScene, harnessClasses, sampleScene, syntheticFetch } from './synthetic.js';

	/**
	 * Development harness for the box canvas: Playwright replays golden
	 * vectors, checks the zoom and DPR matrix and measures dense scenes here.
	 * Query: image=WxH, size=WxH (fixed viewport), mode=overview|objects|readonly,
	 * scene=sample|dense|empty, count=N, vector=<golden gesture index>.
	 */
	const query = new URL(location.href).searchParams;
	const parseSize = (value: string | null): Size | undefined => {
		const match = value && /^(\d+)x(\d+)$/.exec(value);
		return match ? { width: Number(match[1]), height: Number(match[2]) } : undefined;
	};
	const vectorIndex = query.get('vector');
	const vector = vectorIndex === null ? undefined : vectors.gestures[Number(vectorIndex)];
	const original = vector?.image ?? parseSize(query.get('image')) ?? { width: 1600, height: 1200 };
	const fixed = vector?.container ?? parseSize(query.get('size'));
	const mode = query.get('mode') ?? 'overview';

	const manifest = recordedCapabilities as unknown as CapabilityManifest;
	const editing = editingFor(manifest, 'bounding_box');
	const palette = createRendererPalette(harnessClasses);
	const changes: DraftChange<unknown>[] = [];
	let next = 0;

	function initialDraft(): BoxDraft {
		if (vector) return { objects: structuredClone(vector.objects) };
		const scene = query.get('scene') ?? 'sample';
		if (scene === 'empty') return { objects: [] };
		if (scene === 'dense') return denseScene(Number(query.get('count') ?? 500), original);
		return sampleScene(original);
	}

	// The harness's synthetic scenes are boxes. When the recorded manifest makes
	// the kind read-only, the same module still renders it, select-only.
	const module =
		editing?.status === 'editable'
			? editing.editor
			: bundledEditors.find((entry) => entry.key.id === 'bounding_box')!;
	const editor = module.create({
		draft: initialDraft(),
		classId: 'robot',
		canCreate: vector ? vector.canCreate : mode === 'overview',
		readOnly: mode === 'readonly' || editing?.status !== 'editable',
		className: (id) => palette.byId.get(id)?.name,
		newId: () => `new-${++next}`,
		onChange: (change) => changes.push(change)
	});
	const { ObjectList, Inspector } = module;
	if (vector?.selected) editor.select(vector.selected);

	const controller = new ViewportController();
	const source = new ImageSource({ fetch: syntheticFetch(original) });
	let claims = 0;

	function open(frame: number) {
		void source.load({ datasetId: 'harness', imageId: `frame-${frame}` });
	}
	open(0);

	$effect(() => {
		const size = source.original;
		const key = source.ref?.imageId;
		controller.setImage(size, size ? key : undefined);
	});
	$effect(() => {
		if (vector?.view && source.original) controller.view = vector.view;
	});

	offerViewportActions(controller, { focusTarget: () => editor.focusTarget, source: () => source });
	offerEditingActions(() => editor);

	/** The next claim: another frame and a fresh draft, as a work queue would deliver. */
	async function claim(count = 500) {
		claims += 1;
		await source.load({ datasetId: 'harness', imageId: `frame-${claims}` });
		editor.load(denseScene(count, original, claims + 1));
	}

	const hooks = { editor, controller, source, changes, palette, claim, vectors };
	(window as unknown as { labelloCanvas: typeof hooks }).labelloCanvas = hooks;
	onDestroy(() => {
		delete (window as unknown as { labelloCanvas?: typeof hooks }).labelloCanvas;
		source.dispose();
	});

	const detailText = $derived(
		source.detail === 'loading'
			? copy.detail.loading
			: source.detail === 'loaded'
				? copy.detail.loaded
				: source.detail === 'tooLarge'
					? copy.detail.tooLarge
					: source.detail === 'failed'
						? copy.detail.failed
						: copy.quality.preview
	);
</script>

<svelte:head><title>Labello canvas harness</title></svelte:head>

<div class="flex h-dvh min-h-0 flex-col bg-lb-ground text-lb-ink">
	<div
		class="flex min-h-14 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-lb-rule bg-lb-surface px-4 py-1"
	>
		<h1 class="text-lg font-semibold">Canvas harness</h1>
		<div role="toolbar" aria-label="View" class="flex flex-wrap items-center gap-1">
			<ActionButton id="fit" variant="quiet" iconOnly>
				{#snippet icon()}<Fullscreen aria-hidden="true" />{/snippet}
			</ActionButton>
			<ActionButton id="zoomIn" variant="quiet" iconOnly>
				{#snippet icon()}<Plus aria-hidden="true" />{/snippet}
			</ActionButton>
			<ActionButton id="zoomOut" variant="quiet" iconOnly>
				{#snippet icon()}<Minus aria-hidden="true" />{/snippet}
			</ActionButton>
			<ActionButton id="togglePan" variant="quiet" iconOnly>
				{#snippet icon()}<Hand aria-hidden="true" />{/snippet}
			</ActionButton>
			<ActionButton id="refocus" variant="quiet" iconOnly>
				{#snippet icon()}<LocateFixed aria-hidden="true" />{/snippet}
			</ActionButton>
			<ActionButton id="loadOriginalDetail" variant="quiet" iconOnly>
				{#snippet icon()}<ScanSearch aria-hidden="true" />{/snippet}
			</ActionButton>
		</div>
		<p class="ml-auto text-sm text-lb-muted" role="status" data-testid="detail-status">
			{detailText}
		</p>
	</div>
	<div class="flex min-h-0 flex-1 flex-col md:flex-row">
		<div class="flex min-h-[60%] min-w-0 flex-1 items-start justify-start md:min-h-0">
			<div
				class={fixed ? 'shrink-0' : 'h-full w-full'}
				style:width={fixed ? `${fixed.width}px` : undefined}
				style:height={fixed ? `${fixed.height}px` : undefined}
			>
				<EditorCanvas
					{module}
					{editor}
					{controller}
					{palette}
					picture={source.picture}
					phase={source.phase}
					class="h-full w-full"
				>
					{#snippet status({ phase })}
						<div class="absolute inset-0 grid place-items-center">
							<p class="text-lb-muted" role="status">
								{phase === 'failed' ? copy.unavailable : copy.loading}
							</p>
						</div>
					{/snippet}
				</EditorCanvas>
			</div>
		</div>
		<aside
			aria-label="Inspector"
			class="flex max-h-[40%] w-full shrink-0 flex-col gap-4 overflow-y-auto border-t border-lb-rule bg-lb-surface py-4 md:max-h-none md:w-80 md:border-t-0 md:border-l"
		>
			{#if controller.image && Inspector}
				<Inspector {editor} image={controller.image} class="px-4" />
			{/if}
			<ObjectList {editor} {palette} />
		</aside>
	</div>
</div>

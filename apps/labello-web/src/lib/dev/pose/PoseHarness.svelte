<script lang="ts">
	import { onDestroy } from 'svelte';
	import { Fullscreen, LocateFixed, Minus, Plus, Undo2 } from '@lucide/svelte';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import { offerEditingActions, offerViewportActions } from '#lib/canvas/actions.svelte.js';
	import EditorCanvas from '#lib/canvas/editors/EditorCanvas.svelte';
	import { bundledEditors, editingFor } from '#lib/canvas/editors/registry.js';
	import type { Size } from '#lib/canvas/geometry.js';
	import { ImageSource } from '#lib/canvas/image-source.svelte.js';
	import { offerPoseActions } from '#lib/canvas/tools/pose/actions.svelte.js';
	import {
		poseChangesFrom,
		poseDraftFromProjection,
		poseToWire
	} from '#lib/canvas/tools/pose/codec.js';
	import type { PoseEditor } from '#lib/canvas/tools/pose/editor.svelte.js';
	import type { PoseDraft } from '#lib/canvas/tools/pose/model.js';
	import PoseObjectList from '#lib/canvas/tools/pose/PoseObjectList.svelte';
	import PosePointList from '#lib/canvas/tools/pose/PosePointList.svelte';
	import type { DraftChange } from '#lib/canvas/types.js';
	import { ViewportController } from '#lib/canvas/viewport.svelte.js';
	import {
		recordedCapabilities,
		type CapabilityManifest,
		type EditorAnnotation
	} from '#lib/api/contract.js';
	import { createRendererPalette } from '#lib/design/palette.js';
	import { canvas as copy } from '#lib/strings/en.js';
	import { poseVectors } from '#lib/canvas/golden/pose-vectors.js';
	import { syntheticFetch } from '../canvas/synthetic.js';
	import { poseHarnessClasses, poseScene, type PoseScene } from './scenes.js';

	/**
	 * Development harness for the pose tool: Playwright enters slots with
	 * pointer, pen, touch and keyboard here and checks pinned-template
	 * rendering. Query: size=WxH (fixed viewport), mode=overview|objects|readonly,
	 * scene=golden|empty|pinned|suggested, restore=<JSON annotations> (reopens
	 * a draft saved with `save()` through the production projection codec).
	 */
	const query = new URL(location.href).searchParams;
	const parseSize = (value: string | null): Size | undefined => {
		const match = value && /^(\d+)x(\d+)$/.exec(value);
		return match ? { width: Number(match[1]), height: Number(match[2]) } : undefined;
	};
	const original = { width: 1600, height: 1200 };
	const fixed = parseSize(query.get('size'));
	const mode = query.get('mode') ?? 'overview';
	const scene = (query.get('scene') ?? 'golden') as PoseScene;
	const restored = query.get('restore');
	// A reopened draft: the saved annotations decoded against the pinned
	// template exactly as a claim's projection is, with that as the baseline.
	const baseline: PoseDraft = restored
		? poseDraftFromProjection(
				{
					annotations: JSON.parse(restored) as EditorAnnotation[],
					template: poseVectors.template
				},
				original,
				{ labels: (id) => poseVectors.labels[id] }
			).draft
		: poseScene(scene);

	const manifest = recordedCapabilities as unknown as CapabilityManifest;
	const editing = editingFor(manifest, 'skeleton');
	const palette = createRendererPalette(poseHarnessClasses);
	const changes: DraftChange<unknown>[] = [];
	let next = 0;

	const module =
		editing?.status === 'editable'
			? editing.editor
			: bundledEditors.find((entry) => entry.key.id === 'skeleton')!;
	const editor = module.create({
		draft: baseline,
		classId: 'robot',
		canCreate: mode === 'overview',
		readOnly: mode === 'readonly' || editing?.status !== 'editable',
		className: (id) => palette.byId.get(id)?.name,
		newId: () => `new-${++next}`,
		onChange: (change) => changes.push(change)
	}) as PoseEditor;

	const controller = new ViewportController();
	const source = new ImageSource({ fetch: syntheticFetch(original) });
	void source.load({ datasetId: 'harness', imageId: 'frame-2' });

	$effect(() => {
		const size = source.original;
		controller.setImage(size, size ? source.shown?.imageId : undefined);
	});

	offerViewportActions(controller, { focusTarget: () => editor.focusTarget, source: () => source });
	offerEditingActions(() => editor);
	offerPoseActions(() => editor);

	/** The draft as the wire carries it, for assertions. */
	function wire() {
		return editor.draft.objects.map((object) => ({
			id: object.id,
			geometry: poseToWire(object, original)
		}));
	}

	/**
	 * Save as the draft owner would: every pose through the wire codec, at the
	 * version it was loaded with (a new pose as the server's first version, 1),
	 * plus the change list against the loaded baseline.
	 */
	function save() {
		const annotations: EditorAnnotation[] = editor.draft.objects.flatMap((object) => {
			const geometry = poseToWire(object, original);
			return geometry
				? [
						{
							annotationId: object.id,
							classId: object.classId,
							version: object.version ?? 1,
							geometry
						}
					]
				: [];
		});
		return { annotations, changes: poseChangesFrom(baseline, editor.draft, original) };
	}

	function load(draft: PoseDraft) {
		editor.load(draft);
	}

	const hooks = { editor, controller, source, changes, wire, save, load, poseScene };
	(window as unknown as { labelloPose: typeof hooks }).labelloPose = hooks;
	onDestroy(() => {
		delete (window as unknown as { labelloPose?: typeof hooks }).labelloPose;
		source.dispose();
	});
</script>

<svelte:head><title>Labello pose harness</title></svelte:head>

<div class="flex h-dvh min-h-0 flex-col bg-lb-ground text-lb-ink">
	<div
		class="flex min-h-14 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-lb-rule bg-lb-surface px-4 py-1"
	>
		<h1 class="text-lg font-semibold">Pose harness</h1>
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
			<ActionButton id="refocus" variant="quiet" iconOnly>
				{#snippet icon()}<LocateFixed aria-hidden="true" />{/snippet}
			</ActionButton>
		</div>
		<div role="toolbar" aria-label="Points" class="flex flex-wrap items-center gap-1">
			<ActionButton id="toggleOccluded" variant="quiet" />
			<ActionButton id="markNotPresent" variant="quiet" />
			<ActionButton id="undo" variant="quiet" iconOnly>
				{#snippet icon()}<Undo2 aria-hidden="true" />{/snippet}
			</ActionButton>
		</div>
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
			{#if controller.image}
				<PosePointList {editor} {palette} image={controller.image} class="px-4" />
			{/if}
			<PoseObjectList {editor} {palette} />
		</aside>
	</div>
</div>

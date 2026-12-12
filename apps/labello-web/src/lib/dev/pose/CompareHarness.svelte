<script lang="ts">
	import { onDestroy } from 'svelte';
	import { Fullscreen, LocateFixed } from '@lucide/svelte';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import { offerViewportActions } from '#lib/canvas/actions.svelte.js';
	import ChangeList from '#lib/canvas/compare/ChangeList.svelte';
	import ComparisonCanvas from '#lib/canvas/compare/ComparisonCanvas.svelte';
	import ComparisonToggle from '#lib/canvas/compare/ComparisonToggle.svelte';
	import { comparisonScene, objectBounds, type ChangeEntry } from '#lib/canvas/compare/scene.js';
	import { comparisonTool } from '#lib/canvas/compare/tool.js';
	import {
		ComparisonState,
		offerComparisonActions,
		type ComparisonMode
	} from '#lib/canvas/compare/state.svelte.js';
	import type { Size } from '#lib/canvas/geometry.js';
	import { ImageSource } from '#lib/canvas/image-source.svelte.js';
	import { templateCatalog } from '#lib/canvas/tools/pose/template.js';
	import { ViewportController } from '#lib/canvas/viewport.svelte.js';
	import { createRendererPalette } from '#lib/design/palette.js';
	import { canvas as copy } from '#lib/strings/en.js';
	import { syntheticFetch } from '../canvas/synthetic.js';
	import {
		comparisonOriginals,
		comparisonReview,
		goldenTemplate,
		poseHarnessClasses
	} from './scenes.js';

	/**
	 * Development harness for the read-only review comparison: box and pose
	 * changes from a review projection, the Proposed / Original / Overlay
	 * toggle (O) and the change list. Query: size=WxH, mode=proposed|original|overlay.
	 */
	const query = new URL(location.href).searchParams;
	const parseSize = (value: string | null): Size | undefined => {
		const match = value && /^(\d+)x(\d+)$/.exec(value);
		return match ? { width: Number(match[1]), height: Number(match[2]) } : undefined;
	};
	const original = { width: 1600, height: 1200 };
	const fixed = parseSize(query.get('size'));
	const palette = createRendererPalette(poseHarnessClasses);
	const comparison = new ComparisonState((query.get('mode') ?? 'overlay') as ComparisonMode);
	const scene = comparisonScene(
		{ originals: comparisonOriginals, review: comparisonReview },
		{ original, templates: templateCatalog([goldenTemplate]) },
		(id) => palette.byId.get(id)?.name
	);

	const controller = new ViewportController();
	const source = new ImageSource({ fetch: syntheticFetch(original) });
	void source.load({ datasetId: 'harness', imageId: 'frame-3' });
	$effect(() => {
		const size = source.original;
		controller.setImage(size, size ? source.shown?.imageId : undefined);
	});

	let focusId = $state<string>();
	const tool = comparisonTool(() => ({ scene, mode: comparison.mode, focusId }));
	offerViewportActions(controller, { focusTarget: () => tool.focusTarget });
	offerComparisonActions(() => comparison);

	function show(change: ChangeEntry) {
		focusId = change.objectId;
		const object = scene.objects.find((candidate) => candidate.id === change.objectId);
		const bounds = object && objectBounds(object);
		if (bounds) controller.focus(bounds);
	}

	const hooks = { state: comparison, scene, controller, source };
	(window as unknown as { labelloCompare: typeof hooks }).labelloCompare = hooks;
	onDestroy(() => {
		delete (window as unknown as { labelloCompare?: typeof hooks }).labelloCompare;
		source.dispose();
	});
</script>

<svelte:head><title>Labello comparison harness</title></svelte:head>

<div class="flex h-dvh min-h-0 flex-col bg-lb-ground text-lb-ink">
	<div
		class="flex min-h-14 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-lb-rule bg-lb-surface px-4 py-1"
	>
		<h1 class="text-lg font-semibold">Comparison harness</h1>
		<ComparisonToggle state={comparison} />
		<div role="toolbar" aria-label="View" class="flex flex-wrap items-center gap-1">
			<ActionButton id="toggleOriginal" variant="quiet" />
			<ActionButton id="fit" variant="quiet" iconOnly>
				{#snippet icon()}<Fullscreen aria-hidden="true" />{/snippet}
			</ActionButton>
			<ActionButton id="refocus" variant="quiet" iconOnly>
				{#snippet icon()}<LocateFixed aria-hidden="true" />{/snippet}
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
				<ComparisonCanvas
					{scene}
					mode={comparison.mode}
					{controller}
					{palette}
					{focusId}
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
				</ComparisonCanvas>
			</div>
		</div>
		<aside
			aria-label="Review"
			class="flex max-h-[40%] w-full shrink-0 flex-col gap-4 overflow-y-auto border-t border-lb-rule bg-lb-surface p-4 md:max-h-none md:w-80 md:border-t-0 md:border-l"
		>
			<ChangeList {scene} onShow={show} />
		</aside>
	</div>
</div>

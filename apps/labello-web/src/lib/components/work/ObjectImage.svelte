<script lang="ts">
	import { ClassGlyph } from '#lib/components/ui/class-chip/index.js';
	import {
		defaultClassColors,
		halo,
		strokeStyles,
		type RendererPalette
	} from '#lib/design/palette.js';
	import PoseMarks from '#lib/canvas/tools/pose/PoseMarks.svelte';
	import { rectToScreen } from '#lib/canvas/transform.js';
	import { inspectionLabels, inspectionMarks, tagHeight } from './inspection-marks.js';
	import type { ToolFrame } from '#lib/canvas/types.js';
	import type { InspectionAnnotations } from '#lib/api/contract.js';
	import { untrack, type Snippet } from 'svelte';
	import { Fullscreen, ScanSearch, ZoomIn, ZoomOut, Hand } from '@lucide/svelte';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import { offerViewportActions } from '#lib/canvas/actions.svelte.js';
	import { ImageSource, type ImageFetch } from '#lib/canvas/image-source.svelte.js';
	import Viewport from '#lib/canvas/Viewport.svelte';
	import { ViewportController } from '#lib/canvas/viewport.svelte.js';
	import { canvas as copy } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';

	/**
	 * An image in the shared viewport, view only, for Inspect: the Data Saver
	 * preview, navigation and an explicit original-detail load. Work draws and
	 * edits objects through `WorkCanvas`.
	 */
	type Mark = InspectionAnnotations['items'][number];

	let {
		marks = [],
		describe,
		palette,
		datasetId,
		imageId,
		fetch,
		source: shared,
		placeholder,
		sidebar,
		class: className
	}: {
		marks?: InspectionAnnotations['items'];
		describe: (mark: Mark) => string;
		palette?: RendererPalette;
		datasetId: string;
		imageId: string;
		fetch?: ImageFetch;
		source?: ImageSource;
		placeholder?: string;
		sidebar?: Snippet;
		class?: string;
	} = $props();

	const source = $derived(shared ?? new ImageSource({ fetch }));
	const matches = $derived(source.shows({ datasetId, imageId }));
	const controller = new ViewportController();
	const id = $props.id();

	$effect(() => {
		if (shared) return;
		const ref = { datasetId, imageId };
		untrack(() => void source.load(ref));
	});
	$effect(() => {
		const current = source;
		if (!shared) return () => current.dispose();
	});
	$effect(() => {
		const size = matches ? source.original : undefined;
		controller.setImage(size, size ? source.shown?.imageId : undefined);
	});

	offerViewportActions(controller, { source: () => source });

	const items = $derived(matches && source.original ? inspectionMarks(marks, source.original) : []);
	const saved = $derived(palette?.strokes.saved ?? strokeStyles.saved);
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

<div class={cn('flex min-h-0 flex-col', className)} data-testid="object-image">
	<div class="flex min-h-0 flex-1">
		<Viewport
			{controller}
			picture={matches ? source.picture : undefined}
			phase={!matches && source.ref?.imageId !== imageId ? 'loading' : source.phase}
			label={copy.label}
			class="min-h-0 min-w-0 flex-1"
		>
			{#snippet overlay(frame: ToolFrame)}
				{#if source.phase === 'ready' && matches && items.length}
					<div role="group" aria-label="Committed annotations" class="absolute inset-0">
						<svg
							role="presentation"
							class="absolute inset-0 size-full overflow-visible"
							focusable="false"
						>
							{#each items as item, index (item.mark.annotationId)}
								{@const mark = item.mark}
								{@const entry = palette?.byId.get(mark.classId)}
								{@const color = entry?.color ?? defaultClassColors[0]}
								<g
									role="img"
									data-annotation-id={mark.annotationId}
									aria-label={entry?.name ?? mark.classId}
									aria-describedby={id + '-mark-' + index}
								>
									<desc id={id + '-mark-' + index}>{describe(mark)}</desc>
									{#if 'rect' in item}
										{@const rect = rectToScreen(item.rect, frame.transform)}
										<rect {...rect} fill="none" stroke={halo} stroke-width={saved.halo} />
										<rect
											{...rect}
											data-mark="outline"
											fill={color}
											fill-opacity={saved.fillOpacity}
											stroke={color}
											stroke-width={saved.stroke}
										/>
									{:else}
										<PoseMarks
											id={mark.annotationId}
											slots={item.pose.slots}
											template={item.pose}
											transform={frame.transform}
											{color}
										/>
									{/if}
								</g>
							{/each}
						</svg>
						{#each inspectionLabels(items, frame) as label (label.mark.annotationId)}
							{@const entry = palette?.byId.get(label.mark.classId)}
							<!-- The spacer shrinks first to keep the entire tag inside the right edge. -->
							<div class="absolute inset-x-0 flex" style:top="{label.top}px" aria-hidden="true">
								<div style:width="{label.left}px"></div>
								<div
									data-class-id={label.mark.classId}
									class="flex max-w-[min(10rem,100%)] shrink-0 items-center gap-1 rounded-mark bg-black px-1.5 text-xs leading-none font-bold text-white"
									style:height="{tagHeight}px"
								>
									<ClassGlyph
										shape={entry?.glyph ?? 'circle'}
										color={entry?.color ?? defaultClassColors[0]}
										size={10}
									/>
									<span class="truncate">{entry?.name ?? copy.unknownClass}</span>
								</div>
							</div>
						{/each}
					</div>
				{/if}
			{/snippet}
			{#snippet status({ phase })}
				<div class="absolute inset-0 grid place-items-center p-6 text-center">
					{#if phase === 'failed'}
						<div class="flex flex-col items-center gap-3" role="alert">
							<p class="font-semibold text-lb-ink">{copy.unavailable}</p>
							<p class="text-sm text-lb-muted">{copy.unavailableBody}</p>
							<button
								type="button"
								class="pointer-events-auto min-h-11 rounded-control border border-lb-edge px-4 text-sm text-lb-ink hover:bg-lb-raised"
								onclick={() => source.retry()}
							>
								{copy.retry}
							</button>
						</div>
					{:else}
						{#if placeholder}
							<img src={placeholder} alt="" class="absolute inset-0 size-full object-contain" />
						{/if}
						<p class="text-lb-muted" class:sr-only={!!placeholder} role="status">{copy.loading}</p>
					{/if}
				</div>
			{/snippet}
		</Viewport>
		{@render sidebar?.()}
	</div>
	<div
		class="@container flex min-h-11 shrink-0 flex-wrap items-center justify-start gap-0 border-t border-lb-rule bg-lb-surface px-1"
		role="toolbar"
		aria-label={copy.viewTools}
	>
		<ActionButton id="zoomOut" variant="quiet" iconOnly>
			{#snippet icon()}<ZoomOut aria-hidden="true" />{/snippet}
		</ActionButton>
		<span class="w-12 text-center text-sm tabular-nums">
			{Math.round(controller.view.zoom * 100)}%
		</span>
		<ActionButton id="zoomIn" variant="quiet" iconOnly>
			{#snippet icon()}<ZoomIn aria-hidden="true" />{/snippet}
		</ActionButton>
		<ActionButton id="togglePan" variant="quiet" iconOnly aria-pressed={controller.panMode}>
			{#snippet icon()}<Hand aria-hidden="true" />{/snippet}
		</ActionButton>
		<ActionButton id="fit" variant="quiet" iconOnly>
			{#snippet icon()}<Fullscreen aria-hidden="true" />{/snippet}
		</ActionButton>
		<ActionButton id="loadOriginalDetail" variant="quiet" iconOnly>
			{#snippet icon()}<ScanSearch aria-hidden="true" />{/snippet}
		</ActionButton>
		<p
			class={source.detail === 'failed' || source.detail === 'tooLarge'
				? 'basis-full px-2 text-center text-sm text-lb-warning'
				: 'min-w-0 flex-1 truncate px-3 text-right text-sm text-lb-muted @max-[440px]:sr-only'}
			title={detailText}
			role="status"
			data-testid="detail-status"
		>
			{detailText}
		</p>
	</div>
</div>

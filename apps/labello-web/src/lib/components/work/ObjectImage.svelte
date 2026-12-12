<script lang="ts">
	import { ClassGlyph } from '#lib/components/ui/class-chip/index.js';
	import { defaultClassColors, type RendererPalette } from '#lib/design/palette.js';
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
		tools,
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
		tools?: Snippet;
		class?: string;
	} = $props();

	// svelte-ignore state_referenced_locally
	const source = shared ?? new ImageSource({ fetch });
	const matches = $derived(source.shows({ datasetId, imageId }));
	const controller = new ViewportController();
	const id = $props.id();

	$effect(() => {
		if (shared) return;
		const ref = { datasetId, imageId };
		untrack(() => void source.load(ref));
	});
	$effect(() => {
		if (!shared) return () => source.dispose();
	});
	$effect(() => {
		const size = matches ? source.original : undefined;
		controller.setImage(size, size ? source.shown?.imageId : undefined);
	});

	offerViewportActions(controller, { source: () => source });

	const labels = $derived.by(() => {
		const groups = Map.groupBy(marks, (mark) =>
			mark.objectGroupId ? 'group/' + mark.objectGroupId : 'mark/' + mark.annotationId
		);
		return [...groups.values()].flatMap((group) => {
			const anchor =
				group.find((mark) => mark.geometry.type === 'bounding_box') ??
				group.find(
					(mark) =>
						mark.geometry.type === 'skeleton' &&
						mark.geometry.geometry.keypoints.some((p) => p.point)
				);
			return anchor ? [anchor] : [];
		});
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

{#snippet classGlyph(mark: Mark, x: number, y: number)}
	{@const entry = palette?.byId.get(mark.classId)}
	<g aria-hidden="true" data-class-id={mark.classId} transform="translate({x} {y})">
		<ClassGlyph
			shape={entry?.glyph ?? 'circle'}
			color={entry?.color ?? defaultClassColors[0]}
			size={10}
		/>
	</g>
{/snippet}

<div class={cn('flex min-h-0 flex-col', className)} data-testid="object-image">
	<Viewport
		{controller}
		picture={matches ? source.picture : undefined}
		phase={!matches && source.ref?.imageId !== imageId ? 'loading' : source.phase}
		label={copy.label}
		class="min-h-0 flex-1"
	>
		{#snippet overlay(frame: ToolFrame)}
			{#if source.phase === 'ready' && source.shows({ datasetId, imageId }) && marks.length}
				{@const width = frame.image.width * frame.transform.scale}
				{@const height = frame.image.height * frame.transform.scale}
				<svg
					role="group"
					aria-label="Committed annotations"
					class="absolute top-0 left-0 overflow-visible"
					style:transform="translate({frame.transform.offsetX}px, {frame.transform.offsetY}px)"
					style:width="{width}px"
					style:height="{height}px"
				>
					{#each marks as mark, index (mark.annotationId)}
						{@const entry = palette?.byId.get(mark.classId)}
						{@const color = entry?.color ?? defaultClassColors[0]}
						<g
							role="img"
							transform="scale({width} {height})"
							data-annotation-id={mark.annotationId}
							aria-label={entry?.name ?? mark.classId}
							aria-describedby={id + '-mark-' + index}
							stroke={color}
							fill="none"
							style:filter={mark.geometry.type === 'skeleton'
								? 'drop-shadow(0 1px 1px black)'
								: undefined}
						>
							<desc id={id + '-mark-' + index}>
								{describe(mark)}
							</desc>
							<title>{entry?.name ?? mark.classId} · {mark.workflowId}</title>
							{#if mark.geometry.type === 'bounding_box'}
								{@const box = mark.geometry.geometry}
								<rect
									x={box.x}
									y={box.y}
									width={box.width}
									height={box.height}
									stroke="black"
									stroke-width="4"
									vector-effect="non-scaling-stroke"
									aria-hidden="true"
								/>
								<rect
									x={box.x}
									y={box.y}
									width={box.width}
									height={box.height}
									vector-effect="non-scaling-stroke"
									stroke-width="2"
								/>
							{:else if mark.geometry.type === 'skeleton'}
								{@const points = mark.geometry.geometry.keypoints}
								{#each mark.edges ?? [] as edge (edge.from + ' ' + edge.to)}
									{@const from = points.find((p) => p.name === edge.from)?.point}
									{@const to = points.find((p) => p.name === edge.to)?.point}
									{#if from && to}<line
											x1={from.x}
											y1={from.y}
											x2={to.x}
											y2={to.y}
											vector-effect="non-scaling-stroke"
											stroke-width="2"
										/>{/if}
								{/each}
								{#each points as p (p.name)}
									{#if p.point}<ellipse
											cx={p.point.x}
											cy={p.point.y}
											rx={3 / width}
											ry={3 / height}
											fill={p.state === 'visible' ? color : 'none'}
											vector-effect="non-scaling-stroke"
											stroke-width="2"
										/>{/if}
								{/each}
							{/if}
						</g>
					{/each}
					{#each labels as mark (mark.annotationId)}
						{@const point =
							mark.geometry.type === 'bounding_box'
								? mark.geometry.geometry
								: mark.geometry.geometry.keypoints.find((p) => p.point)?.point}
						{#if point}
							{@const pose = mark.geometry.type === 'skeleton'}
							{@const left = point.x * width + 6}
							{@const baseline = Math.max(14, point.y * height - 5)}
							{#if pose}{@render classGlyph(mark, left, baseline - 9)}{/if}
							<text
								aria-hidden="true"
								x={left + (pose ? 14 : 0)}
								y={baseline}
								fill="white"
								stroke="black"
								stroke-width="3"
								paint-order="stroke"
								font-size="12"
							>
								{palette?.byId.get(mark.classId)?.name ?? mark.classId}{mark.objectGroupId
									? ' · ' + mark.objectGroupId
									: ''}
							</text>{/if}
					{/each}
					<!-- Draw class marks last so an overlapping outline cannot hide a glyph. -->
					{#each marks as mark (mark.annotationId)}
						{#if mark.geometry.type === 'bounding_box'}
							{@const box = mark.geometry.geometry}
							{@render classGlyph(mark, box.x * width - 5, box.y * height - 5)}
						{/if}
					{/each}
				</svg>{/if}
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
	<div
		class="@container flex min-h-11 shrink-0 flex-wrap items-center justify-center gap-0 border-t border-lb-rule bg-lb-surface px-1"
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
				: 'min-w-0 flex-1 truncate px-2 text-sm text-lb-muted @max-[720px]:sr-only'}
			title={detailText}
			role="status"
			data-testid="detail-status"
		>
			{detailText}
		</p>
		{@render tools?.()}
	</div>
</div>

<script lang="ts">
	import { devicePixelRatio } from 'svelte/reactivity/window';
	import { ClassGlyph } from '#lib/components/ui/class-chip/index.js';
	import { cn } from '#lib/utils.js';
	import { drawPlaceholder, placeholderColor, rasterize } from '#lib/inspect/preview.js';
	import type { InspectionTile } from '#lib/api/contract.js';
	import type { RendererPalette } from '#lib/design/palette.js';
	import type { ThumbnailState } from '#lib/inspect/thumbnails.svelte.js';
	import { inspect as copy, formatCount } from '#lib/strings/en.js';
	let {
		thumbnail,
		visible,
		fileName,
		selected,
		showMarks,
		preview,
		palette
	}: {
		visible: boolean;
		fileName: string;
		selected: boolean;
		showMarks: boolean;
		thumbnail: ThumbnailState | undefined;
		preview: InspectionTile['preview'];
		palette: RendererPalette;
	} = $props();
	let image = $state<HTMLImageElement>();
	let bounds = $state<DOMRectReadOnly>();
	let overlay = $state<HTMLCanvasElement>();
	let placeholder = $state<HTMLCanvasElement>();
	let loadedUrl = $state<string>();
	let failedUrl = $state<string>();
	const url = $derived(thumbnail?.kind === 'ready' ? thumbnail.url : undefined);
	const loaded = $derived(!!url && url === loadedUrl);
	const hash = $derived(preview?.thumbHash);
	$effect(() => {
		if (!hash?.length || !placeholder) return;
		return drawPlaceholder(placeholder, hash, visible);
	});
	$effect(() => {
		if (overlay && image && loaded && preview && bounds)
			rasterize(overlay, image, preview, palette, bounds, devicePixelRatio.current ?? 1);
	});
</script>

{#if !loaded}<span class="sr-only">{fileName}</span>{/if}
{#if thumbnail?.kind === 'failed' || (url && failedUrl === url)}
	<span class="grid size-full place-content-center text-sm text-lb-muted">
		{copy.thumbnailFailed}
	</span>
{:else}
	{#if !loaded}
		<span
			aria-hidden="true"
			class="absolute inset-0 bg-lb-edge/40"
			style:background-color={hash?.length ? placeholderColor(hash) : undefined}
		></span>
		{#if hash?.length}
			<canvas
				aria-hidden="true"
				bind:this={placeholder}
				data-testid="thumbhash"
				class="absolute inset-0 size-full"
			></canvas>
		{/if}
	{/if}
	{#if url}
		<img
			bind:this={image}
			src={url}
			alt=""
			decoding="async"
			onload={() => (loadedUrl = image?.currentSrc)}
			onerror={() => (failedUrl = image?.src)}
			class="absolute inset-0 size-full object-contain"
		/>
		{#if loaded && showMarks && preview?.marks.length}
			<canvas
				aria-hidden="true"
				data-testid="thumbnail-marks"
				bind:this={overlay}
				bind:contentRect={bounds}
				class="pointer-events-none absolute inset-0 size-full"
			></canvas>
			<span
				data-testid="thumbnail-classes"
				aria-hidden="true"
				class="pointer-events-none absolute inset-x-0.5 top-0.5 flex h-4 flex-wrap gap-1 overflow-hidden opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
			>
				{#each new Set(preview.marks.map((mark) => mark.classId)) as id (id)}
					{@const entry = palette.byId.get(id)}
					{#if entry}
						<span
							class="flex h-4 max-w-full items-center gap-1 rounded-mark bg-black px-1 text-xs leading-none font-bold text-white"
						>
							<ClassGlyph shape={entry.glyph} color={entry.color} size={10} />
							<span class="truncate">{entry.name}</span>
						</span>
					{/if}
				{/each}
			</span>
		{/if}
	{/if}
{/if}

{#if loaded}
	<span
		class={cn(
			'absolute inset-x-0 bottom-0 flex items-center gap-1 bg-black/75 px-2 py-1 text-xs text-white group-hover:opacity-100 group-focus-visible:opacity-100',
			!selected && 'opacity-0'
		)}
	>
		<span class="flex-1 truncate">{fileName}</span>
		{#if showMarks && preview?.count}<span aria-hidden="true" class="font-bold tabular-nums">
				{formatCount(preview.count)}
			</span>{/if}
	</span>
{/if}

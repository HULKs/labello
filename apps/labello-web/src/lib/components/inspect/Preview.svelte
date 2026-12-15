<script lang="ts">
	import { devicePixelRatio } from 'svelte/reactivity/window';
	import { drawPlaceholder, placeholderColor, rasterize } from '#lib/inspect/preview.js';
	import type { InspectionTile } from '#lib/api/contract.js';
	import type { RendererPalette } from '#lib/design/palette.js';
	import type { ThumbnailState } from '#lib/inspect/thumbnails.svelte.js';
	import { inspect as copy } from '#lib/strings/en.js';
	let {
		thumbnail,
		visible,
		fileName,
		showMarks,
		preview,
		thumbHash,
		palette
	}: {
		visible: boolean;
		fileName: string;
		showMarks: boolean;
		thumbnail: ThumbnailState | undefined;
		preview: InspectionTile['preview'];
		thumbHash?: InspectionTile['thumbHash'];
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
	const hash = $derived(thumbHash ?? preview?.thumbHash);
	$effect(() => {
		if (!hash?.length || !placeholder) return;
		return drawPlaceholder(placeholder, hash, visible);
	});
	$effect(() => {
		if (overlay && image && loaded && preview && bounds)
			rasterize(overlay, image, preview, palette, bounds, devicePixelRatio.current ?? 1);
	});
</script>

<span class="sr-only">{fileName}</span>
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
		{/if}
	{/if}
{/if}

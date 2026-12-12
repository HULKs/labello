<script lang="ts">
	import { drawPlaceholder } from '#lib/inspect/preview.js';
	import type { InspectionTile } from '#lib/api/contract.js';
	import type { RendererPalette } from '#lib/design/palette.js';
	import type { ThumbnailState } from '#lib/inspect/thumbnails.svelte.js';
	import { rasterize } from '#lib/inspect/preview.js';
	import { inspect as copy } from '#lib/strings/en.js';
	let {
		thumbnail,
		showMarks,
		preview,
		palette
	}: {
		showMarks: boolean;
		thumbnail: ThumbnailState | undefined;
		preview: InspectionTile['preview'];
		palette: RendererPalette;
	} = $props();
	let image = $state<HTMLImageElement>();
	let overlay = $state<HTMLCanvasElement>();
	let placeholder = $state<HTMLCanvasElement>();
	let loaded = $state(false);
	$effect(() => {
		const hash = preview?.thumbHash;
		if (!hash || !placeholder) return;
		return drawPlaceholder(placeholder, hash);
	});
	$effect(() => {
		if (overlay && image && loaded && preview) rasterize(overlay, image, preview, palette);
	});
</script>

{#if thumbnail?.kind === 'failed'}
	<span class="grid size-full place-content-center text-sm text-lb-muted">
		{copy.thumbnailFailed}
	</span>
{:else}
	{#if preview?.thumbHash && !loaded}
		<canvas
			aria-hidden="true"
			bind:this={placeholder}
			data-testid="thumbhash"
			class="absolute inset-0 size-full object-contain"
		></canvas>
	{/if}
	{#if thumbnail?.kind === 'ready'}
		<img
			bind:this={image}
			src={thumbnail.url}
			alt=""
			decoding="async"
			onload={() => (loaded = true)}
			class="absolute inset-0 size-full object-contain"
		/>
		{#if loaded && showMarks && preview?.marks.length}
			<canvas
				aria-hidden="true"
				data-testid="thumbnail-marks"
				bind:this={overlay}
				class="pointer-events-none absolute inset-0 size-full object-contain"
			></canvas>
		{/if}
	{/if}
{/if}

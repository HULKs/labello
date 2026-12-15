<script lang="ts">
	import { drawPlaceholder, placeholderColor } from '#lib/inspect/preview.js';

	let { hash, visible }: { hash?: number[] | Uint8Array; visible: boolean } = $props();
	let canvas = $state<HTMLCanvasElement>();
	$effect(() => {
		if (hash?.length && canvas) return drawPlaceholder(canvas, hash, visible);
	});
</script>

<span
	aria-hidden="true"
	class="absolute inset-0 rounded-[3px] bg-lb-edge/40"
	style:background-color={hash?.length ? placeholderColor(hash) : undefined}
></span>
{#if hash?.length}
	<canvas
		aria-hidden="true"
		bind:this={canvas}
		data-testid="thumbhash"
		class="absolute inset-0 size-full"
	></canvas>
{/if}

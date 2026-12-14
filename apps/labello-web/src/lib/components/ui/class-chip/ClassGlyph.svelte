<script lang="ts">
	import { glyphPaths, halo, type GlyphShape } from '#lib/design/palette.js';
	import { cn } from '#lib/utils.js';

	/**
	 * A class glyph in the class colour over the black halo: filled when saved,
	 * hollow for a suggestion. 12 px in chrome, 10 px on the canvas.
	 */
	let {
		shape,
		color,
		hollow = false,
		size = 12,
		class: className
	}: {
		shape: GlyphShape;
		color: string;
		hollow?: boolean;
		size?: number;
		class?: string;
	} = $props();
</script>

<svg
	class={cn('shrink-0 overflow-visible', className)}
	width={size}
	height={size}
	viewBox="0 0 14 14"
	aria-hidden="true"
	data-glyph={shape}
>
	{#if hollow}
		<path
			d={glyphPaths[shape]}
			fill="none"
			stroke={halo}
			stroke-width="3.5"
			vector-effect="non-scaling-stroke"
		/>
		<path
			d={glyphPaths[shape]}
			fill="none"
			stroke={color}
			stroke-width="1.5"
			vector-effect="non-scaling-stroke"
		/>
	{:else}
		<path
			d={glyphPaths[shape]}
			fill={color}
			stroke={halo}
			stroke-width="1.5"
			vector-effect="non-scaling-stroke"
			paint-order="stroke"
		/>
	{/if}
</svg>

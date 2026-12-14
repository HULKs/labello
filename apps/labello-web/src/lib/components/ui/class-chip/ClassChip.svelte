<script lang="ts">
	import type { PaletteClass } from '#lib/design/palette.js';
	import { cn } from '#lib/utils.js';
	import ClassGlyph from './ClassGlyph.svelte';

	/**
	 * A class reference in chrome: glyph in the class colour over a black halo,
	 * then the name in ink. The filled variant (class colour fill, class ink
	 * text) is only for the active object tag and the import mapping table.
	 * Text is never drawn in a class colour.
	 */
	let {
		entry,
		filled = false,
		hollow = false,
		size,
		class: className
	}: {
		/** From the renderer palette, so the chip matches the mark on the image. */
		entry: PaletteClass;
		filled?: boolean;
		hollow?: boolean;
		/** Live pixel size on the active tag, `106 × 202`. */
		size?: string;
		class?: string;
	} = $props();
</script>

<span
	class={cn(
		'inline-flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-mark font-semibold',
		filled ? 'border border-lb-halo px-1.5 text-lb-class-ink' : 'text-lb-ink',
		className
	)}
	style:background-color={filled ? entry.color : undefined}
	data-class={entry.id}
>
	<ClassGlyph shape={entry.glyph} color={filled ? 'var(--lb-class-ink)' : entry.color} {hollow} />
	<span class="truncate">{entry.name}</span>
	{#if size}<span class="font-mono text-[0.9em] font-normal">{size}</span>{/if}
</span>

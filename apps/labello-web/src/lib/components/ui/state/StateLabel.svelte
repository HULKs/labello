<script lang="ts">
	import { ui } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import type { GlyphState } from './glyph.js';
	import StateGlyph from './StateGlyph.svelte';

	let {
		state,
		label = ui.states[state],
		class: className
	}: { state: GlyphState; label?: string; class?: string } = $props();
</script>

<!-- A state in chrome is always a shape and a word. -->
<span
	class={cn('inline-flex items-center gap-1.5 text-sm whitespace-nowrap text-lb-muted', className)}
	data-state={state}
>
	<StateGlyph {state} class="size-3.5" />
	{label}
</span>

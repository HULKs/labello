<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { GlyphState } from './glyph.js';
	import StateGlyph from './StateGlyph.svelte';

	let {
		state,
		title,
		body,
		reference,
		urgent = false,
		actions
	}: {
		state: GlyphState;
		title: string;
		body: string;
		reference?: string;
		/** Errors that block the current action are announced assertively. */
		urgent?: boolean;
		actions?: Snippet;
	} = $props();
</script>

<section
	class="flex max-w-[60ch] flex-col gap-4"
	role={urgent ? 'alert' : 'status'}
	aria-labelledby="outcome-title"
	data-outcome-state={state}
>
	<div class="flex items-start gap-3">
		<span class="mt-1"><StateGlyph {state} /></span>
		<div class="flex flex-col gap-2">
			<h2 id="outcome-title" class="text-xl font-bold text-lb-ink">{title}</h2>
			<p class="text-base text-lb-muted">{body}</p>
			{#if reference}
				<p class="font-mono text-xs text-lb-muted">{reference}</p>
			{/if}
		</div>
	</div>
	{#if actions}
		<div class="flex flex-wrap gap-3 pl-8">{@render actions()}</div>
	{/if}
</section>

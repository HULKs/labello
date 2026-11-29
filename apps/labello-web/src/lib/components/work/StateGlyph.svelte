<script lang="ts">
	import type { GlyphState } from './glyph.js';

	let { state }: { state: GlyphState } = $props();
</script>

<svg
	class="size-5 shrink-0"
	viewBox="0 0 20 20"
	aria-hidden="true"
	data-state={state}
	fill="none"
	stroke-linejoin="round"
>
	{#if state === 'complete'}
		<circle cx="10" cy="10" r="7" fill="var(--lb-state-complete)" />
	{:else if state === 'progress'}
		<circle cx="10" cy="10" r="6.25" stroke="var(--lb-state-progress)" stroke-width="1.5" />
		<path d="M10 3.75a6.25 6.25 0 0 1 0 12.5z" fill="var(--lb-state-progress)" />
	{:else if state === 'pending'}
		<circle cx="10" cy="10" r="6.25" stroke="var(--lb-state-pending)" stroke-width="1.5" />
	{:else if state === 'warning'}
		<path d="M10 2.75 17.5 16.5h-15z" stroke="var(--lb-state-warning)" stroke-width="1.5" />
		<path d="M10 8v4" stroke="var(--lb-state-warning)" stroke-width="1.6" stroke-linecap="round" />
		<circle cx="10" cy="14.25" r="0.9" fill="var(--lb-state-warning)" />
	{:else}
		<path d="M10 2.75 17.5 16.5h-15z" fill="var(--lb-state-danger)" />
		<path d="M10 8v4" stroke="var(--lb-class-ink)" stroke-width="1.6" stroke-linecap="round" />
		<circle cx="10" cy="14.25" r="0.9" fill="var(--lb-class-ink)" />
	{/if}
</svg>

<script lang="ts">
	import { cn } from '#lib/utils.js';
	import type { GlyphState } from './glyph.js';

	let { state, class: className }: { state: GlyphState; class?: string } = $props();
	const clip = $props.id();
</script>

<!-- Fixed shapes from design-system.md, States. Colour never carries a state alone. -->
<svg
	class={cn('size-5 shrink-0', className)}
	viewBox="0 0 20 20"
	aria-hidden="true"
	data-state={state}
	fill="none"
	stroke-linejoin="round"
>
	{#if state === 'complete'}
		<circle cx="10" cy="10" r="7" fill="var(--lb-state-complete)" />
	{:else if state === 'review'}
		<circle cx="10" cy="10" r="6" stroke="var(--lb-state-review)" stroke-width="2" />
	{:else if state === 'progress'}
		<circle cx="10" cy="10" r="6.25" stroke="var(--lb-state-progress)" stroke-width="1.5" />
		<path d="M10 3.75a6.25 6.25 0 0 1 0 12.5z" fill="var(--lb-state-progress)" />
	{:else if state === 'pending'}
		<circle cx="10" cy="10" r="6.25" stroke="var(--lb-state-pending)" stroke-width="1.5" />
	{:else if state === 'correction'}
		<path d="M10 2.75 17.5 16.5h-15z" stroke="var(--lb-state-correction)" stroke-width="1.5" />
	{:else if state === 'warning'}
		<path d="M10 2.75 17.5 16.5h-15z" stroke="var(--lb-state-warning)" stroke-width="1.5" />
		<path d="M10 8v4" stroke="var(--lb-state-warning)" stroke-width="1.6" stroke-linecap="round" />
		<circle cx="10" cy="14.25" r="0.9" fill="var(--lb-state-warning)" />
	{:else if state === 'danger'}
		<path d="M10 2.75 17.5 16.5h-15z" fill="var(--lb-state-danger)" />
		<path d="M10 8v4" stroke="var(--lb-danger-ink)" stroke-width="1.6" stroke-linecap="round" />
		<circle cx="10" cy="14.25" r="0.9" fill="var(--lb-danger-ink)" />
	{:else if state === 'excluded'}
		<defs>
			<clipPath id={clip}><rect x="3.5" y="3.5" width="13" height="13" /></clipPath>
		</defs>
		<rect
			x="3.5"
			y="3.5"
			width="13"
			height="13"
			stroke="var(--lb-state-excluded)"
			stroke-width="1.5"
		/>
		<path
			clip-path="url(#{clip})"
			d="M0 10 10 0M0 16 16 0M4 20 20 4M10 20 20 10"
			stroke="var(--lb-state-excluded)"
			stroke-width="1.25"
		/>
	{:else}
		<path
			d="m4.5 10.5 3.5 3.5 7.5-8"
			stroke="var(--lb-state-saved)"
			stroke-width="1.75"
			stroke-linecap="round"
		/>
	{/if}
</svg>

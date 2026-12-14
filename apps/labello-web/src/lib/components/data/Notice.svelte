<script lang="ts">
	import type { Snippet } from 'svelte';
	import { StateGlyph, type GlyphState } from '#lib/components/ui/state/index.js';
	import { cn } from '#lib/utils.js';

	/** An empty, failed or stale state: what happened, then the action available next. */
	let {
		state,
		title,
		body,
		urgent = false,
		level = 2,
		class: className,
		actions
	}: {
		state: GlyphState;
		title: string;
		body?: string;
		urgent?: boolean;
		level?: 2 | 3;
		class?: string;
		actions?: Snippet;
	} = $props();

	const id = $props.id();
</script>

<section
	class={cn('flex max-w-[60ch] flex-col gap-3', className)}
	role={urgent ? 'alert' : 'status'}
	aria-labelledby="{id}-title"
	data-notice-state={state}
>
	<div class="flex items-start gap-3">
		<span class="mt-1"><StateGlyph {state} /></span>
		<div class="flex min-w-0 flex-col gap-1.5">
			<svelte:element
				this={level === 2 ? 'h2' : 'h3'}
				id="{id}-title"
				class={cn('font-bold text-lb-ink', level === 2 ? 'text-xl' : 'text-base')}
			>
				{title}
			</svelte:element>
			{#if body}<p class="text-base text-lb-muted">{body}</p>{/if}
		</div>
	</div>
	{#if actions}
		<div class="flex flex-wrap gap-3 pl-8">{@render actions()}</div>
	{/if}
</section>

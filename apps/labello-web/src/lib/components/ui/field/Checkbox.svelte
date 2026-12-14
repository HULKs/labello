<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements';
	import { cn } from '#lib/utils.js';

	/** A native checkbox with its label; the whole 44 px row is the target. */
	let {
		checked = $bindable(false),
		label,
		hideLabel = false,
		locked,
		class: className,
		...rest
	}: Omit<HTMLInputAttributes, 'checked' | 'type'> & {
		checked?: boolean;
		label: string;
		/** Keep the label for assistive technology only. */
		hideLabel?: boolean;
		/** Why it can't change now. It stays focusable and explains itself. */
		locked?: string;
	} = $props();

	const id = $props.id();
</script>

<label
	class={cn(
		'inline-flex min-h-11 min-w-11 items-center gap-3 text-base text-lb-ink',
		locked && 'text-lb-muted',
		className
	)}
	title={locked}
>
	<input
		type="checkbox"
		class={cn('size-5 shrink-0 accent-lb-signal', locked && 'opacity-60')}
		bind:checked
		aria-disabled={locked ? 'true' : undefined}
		aria-describedby={locked ? `${id}-locked` : undefined}
		onclick={(event) => locked && event.preventDefault()}
		{...rest}
	/>
	<span class={hideLabel ? 'sr-only' : ''}>{label}</span>
</label>
{#if locked}<span id="{id}-locked" class="sr-only">{locked}</span>{/if}

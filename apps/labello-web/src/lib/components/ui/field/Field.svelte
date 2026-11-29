<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cn } from '#lib/utils.js';
	import { StateGlyph } from '#lib/components/ui/state/index.js';
	import type { ControlAttributes } from './types.js';

	/**
	 * Label above, help below, then the error (filled triangle, danger text) or
	 * a non-blocking warning (hollow amber triangle). The control receives the
	 * IDs it must reference, so `aria-describedby` and `aria-invalid` cannot drift.
	 * Errors never move focus while someone types.
	 */
	let {
		label,
		help,
		error,
		warning,
		required = false,
		class: className,
		control,
		fix
	}: {
		label: string;
		help?: string;
		error?: string;
		warning?: string;
		required?: boolean;
		class?: string;
		control: Snippet<[ControlAttributes]>;
		/** A one-click fix shown with the error, such as "Use #1cd1b1". */
		fix?: Snippet;
	} = $props();

	const id = $props.id();
	const describedby = $derived(
		[help && `${id}-help`, error && `${id}-error`, !error && warning && `${id}-warning`]
			.filter(Boolean)
			.join(' ') || undefined
	);
</script>

<div class={cn('flex min-w-0 flex-col gap-1.5', className)}>
	<label for={id} class="text-sm font-semibold text-lb-ink">{label}</label>
	{@render control({
		id,
		'aria-describedby': describedby,
		'aria-invalid': error ? 'true' : undefined,
		required: required || undefined
	})}
	{#if help}<p id="{id}-help" class="text-xs text-lb-muted">{help}</p>{/if}
	{#if error}
		<div class="flex flex-wrap items-center gap-x-3 gap-y-2">
			<p id="{id}-error" class="flex items-start gap-1.5 text-sm text-lb-danger">
				<StateGlyph state="danger" class="mt-px size-4" />{error}
			</p>
			{@render fix?.()}
		</div>
	{:else if warning}
		<p id="{id}-warning" class="flex items-start gap-1.5 text-sm text-lb-ink">
			<StateGlyph state="warning" class="mt-px size-4" />{warning}
		</p>
	{/if}
</div>

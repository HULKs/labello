<script lang="ts" generics="Value extends string">
	import type { Snippet } from 'svelte';
	import { RadioGroup } from 'bits-ui';
	import { cn } from '#lib/utils.js';

	/**
	 * Passes, view switches and source choices: a `radiogroup` with a visible
	 * label. Arrow keys move the selection; Tab leaves the group. Four segments
	 * at most; beyond that use a select.
	 */
	let {
		label,
		options,
		value = $bindable(),
		onValueChange,
		hideLabel = false,
		segment,
		class: className
	}: {
		label: string;
		options: readonly { value: Value; label: string; disabled?: boolean }[];
		value: Value;
		onValueChange?: (value: Value) => void;
		/** Keep the group name for assistive technology but not on screen. */
		hideLabel?: boolean;
		segment?: Snippet<[{ value: Value; label: string; checked: boolean }]>;
		class?: string;
	} = $props();

	const labelId = $props.id();
	$effect(() => {
		if (options.length > 4)
			console.warn(`Segmented control "${label}" has more than four segments`);
	});
</script>

<div class={cn('inline-flex max-w-full flex-col gap-2', className)}>
	<span id={labelId} class={hideLabel ? 'sr-only' : 'text-sm font-semibold text-lb-ink'}>
		{label}
	</span>
	<RadioGroup.Root
		bind:value={
			() => value,
			(next) => {
				value = next;
				onValueChange?.(next);
			}
		}
		orientation="horizontal"
		loop
		aria-labelledby={labelId}
		class="inline-flex max-w-full flex-wrap gap-0.5 rounded-control border border-lb-edge bg-lb-sunken p-0.5"
	>
		{#each options as option (option.value)}
			<RadioGroup.Item
				value={option.value}
				disabled={option.disabled}
				class="inline-flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-[4px] px-3.5 font-semibold whitespace-nowrap text-lb-muted shadow-[inset_0_-2px_0_transparent] transition-colors duration-(--lb-dur-1) ease-lb hover:text-lb-ink data-[state=checked]:bg-lb-raised data-[state=checked]:text-lb-ink data-[state=checked]:shadow-[inset_0_-2px_0_var(--lb-signal)] data-disabled:text-lb-faint"
			>
				{#snippet children({ checked })}
					{#if segment}
						{@render segment({ value: option.value, label: option.label, checked })}
					{:else}
						{option.label}
					{/if}
				{/snippet}
			</RadioGroup.Item>
		{/each}
	</RadioGroup.Root>
</div>

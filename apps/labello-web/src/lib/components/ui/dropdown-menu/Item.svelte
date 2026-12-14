<script lang="ts">
	import type { Snippet } from 'svelte';
	import { DropdownMenu } from 'bits-ui';
	import type { Chord } from '#lib/actions/chords.js';
	import { cn } from '#lib/utils.js';
	import { Kbd } from '#lib/components/ui/kbd/index.js';

	let {
		class: className,
		destructive = false,
		shortcut,
		apple,
		children,
		...rest
	}: Omit<DropdownMenu.ItemProps, 'children'> & {
		destructive?: boolean;
		shortcut?: Chord;
		apple?: boolean;
		children: Snippet;
	} = $props();
</script>

<DropdownMenu.Item
	class={cn(
		'data-highlighted:outline-lb-focus flex h-10 cursor-default items-center gap-3 rounded-control px-3 text-base outline-none select-none data-highlighted:bg-[color-mix(in_oklch,var(--lb-raised),var(--lb-ink)_8%)] data-highlighted:outline-2 data-highlighted:-outline-offset-2 pointer-coarse:h-11 data-disabled:text-lb-faint',
		destructive && 'text-lb-danger',
		className
	)}
	{...rest}
>
	<span class="min-w-0 flex-1 truncate">{@render children()}</span>
	{#if shortcut}<Kbd chord={shortcut} {apple} class="ml-auto" />{/if}
</DropdownMenu.Item>

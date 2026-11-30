<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Tooltip } from 'bits-ui';

	let {
		text,
		side = 'top',
		disabled = false,
		children
	}: {
		text: string;
		side?: 'top' | 'bottom' | 'left' | 'right';
		/** Keep the trigger mounted but never open, e.g. while a visible label says the same. */
		disabled?: boolean;
		/** Render the trigger and spread `props` onto it (Bits UI child snippet). */
		children: Snippet<[Record<string, unknown>]>;
	} = $props();
</script>

<!-- Hover and keyboard focus show the same tooltip. It repeats the visible or
     accessible name with the shortcut, so it is never the only source of either. -->
<Tooltip.Provider delayDuration={500} disableHoverableContent>
	<Tooltip.Root {disabled}>
		<Tooltip.Trigger>
			{#snippet child({ props })}{@render children(props)}{/snippet}
		</Tooltip.Trigger>
		<Tooltip.Portal>
			<Tooltip.Content
				role="tooltip"
				{side}
				sideOffset={6}
				collisionPadding={8}
				class="motion-fade z-50 max-w-72 rounded-panel bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-float data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=instant-open]:animate-in data-[state=instant-open]:fade-in-0"
			>
				{text}
			</Tooltip.Content>
		</Tooltip.Portal>
	</Tooltip.Root>
</Tooltip.Provider>

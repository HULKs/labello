<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Tooltip } from 'bits-ui';

	let {
		text,
		side = 'top',
		disabled = false,
		toggleOnClick = false,
		children
	}: {
		text: string;
		side?: 'top' | 'bottom' | 'left' | 'right';
		/** Keep the trigger mounted but never open, e.g. while a visible label says the same. */
		disabled?: boolean;
		/** A tap can explain an unavailable control that has no activation of its own. */
		toggleOnClick?: boolean;
		/** Render the trigger and spread `props` onto it (Bits UI child snippet). */
		children: Snippet<[Record<string, unknown>]>;
	} = $props();

	let open = $state(false);
</script>

<!-- Keep the name or description available even while the tooltip is closed. -->
<!-- Touch leaves the trigger before the click. Keep a tappable hint open until that click. -->
<Tooltip.Provider delayDuration={500} disableHoverableContent={!toggleOnClick}>
	<Tooltip.Root {disabled} bind:open disableCloseOnTriggerClick={toggleOnClick}>
		<Tooltip.Trigger onclick={toggleOnClick && !disabled ? () => (open = !open) : undefined}>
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

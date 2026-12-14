<script lang="ts">
	import { ui } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import Dialog from './Dialog.svelte';

	/**
	 * A destructive confirmation. Focus starts on the least destructive action;
	 * the filled danger button exists only here.
	 */
	let {
		open = $bindable(false),
		title,
		description,
		confirmLabel,
		cancelLabel = ui.cancel,
		destructive = true,
		onConfirm,
		returnFocus
	}: {
		open?: boolean;
		title: string;
		description: string;
		confirmLabel: string;
		cancelLabel?: string;
		destructive?: boolean;
		onConfirm: () => void;
		returnFocus?: () => HTMLElement | null | undefined;
	} = $props();

	let cancel = $state<HTMLElement | null>(null);
</script>

<Dialog bind:open {title} {description} initialFocus={() => cancel} {returnFocus}>
	{#snippet footer()}
		<Button bind:ref={cancel} onclick={() => (open = false)}>{cancelLabel}</Button>
		<Button
			variant={destructive ? 'dangerFilled' : 'primary'}
			onclick={() => {
				open = false;
				onConfirm();
			}}
		>
			{confirmLabel}
		</Button>
	{/snippet}
</Dialog>

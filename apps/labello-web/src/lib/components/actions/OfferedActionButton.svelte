<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import type { ActionId } from '#lib/actions/catalog.js';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import ActionButton from './ActionButton.svelte';

	/**
	 * Offer `id` while this button is on screen, and render it. For a control
	 * that only exists in one state, such as a notice's Retry: the action, and
	 * its activation contract, live exactly as long as the control.
	 */
	let {
		id,
		run,
		enabled,
		disabledReason,
		ref = $bindable(null),
		...rest
	}: {
		id: ActionId;
		run: () => void;
		/** Availability, read on every activation: button, shortcut or command search. */
		enabled?: () => boolean;
		disabledReason?: () => string | undefined;
	} & Omit<ComponentProps<typeof ActionButton>, 'id'> = $props();

	// One action per mounted control: a different `id` is a different control.
	// svelte-ignore state_referenced_locally
	offerAction(id, {
		run: () => run(),
		enabled: () => enabled?.() ?? true,
		disabledReason: () => disabledReason?.()
	});
</script>

<ActionButton {id} bind:ref {...rest} />

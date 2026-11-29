<script lang="ts">
	import type { Snippet } from 'svelte';
	import { ActionRegistry, provideActions } from './registry.svelte.js';

	let {
		registry = new ActionRegistry(),
		children
	}: { registry?: ActionRegistry; children: Snippet } = $props();

	// One registry and one keyboard listener per tab, for the lifetime of the app.
	// svelte-ignore state_referenced_locally
	const actions = provideActions(registry);
</script>

<svelte:window
	onkeydown={(event: KeyboardEvent) => actions.handleKeydown(event)}
	onkeyup={(event: KeyboardEvent) => actions.handleKeyup(event)}
	onblur={() => actions.releaseAll()}
/>

{@render children()}

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { ActionRegistry, provideActions } from './registry.svelte.js';

	let {
		registry = new ActionRegistry(),
		children
	}: { registry?: ActionRegistry; children: Snippet } = $props();

	// One registry and one set of keyboard listeners per tab, for the lifetime of the app.
	// svelte-ignore state_referenced_locally
	const actions = provideActions(registry);
</script>

<!-- Keys are recorded in the capture phase, before a focused control asks
     whether its native activation may proceed. Presses whose release may never
     arrive (focus left the window, the page was hidden) are forgotten. -->
<svelte:window
	onkeydowncapture={(event: KeyboardEvent) => actions.observeKeydown(event)}
	onkeydown={(event: KeyboardEvent) => actions.handleKeydown(event)}
	onkeyup={(event: KeyboardEvent) => actions.handleKeyup(event)}
	onblur={() => actions.releaseAll()}
/>
<svelte:document
	onvisibilitychange={() => {
		if (document.visibilityState === 'hidden') actions.releaseAll();
	}}
/>

{@render children()}

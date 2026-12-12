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

<!-- Presses are recorded in the capture phase, before any control sees them,
     for the activation gate. Presses whose release may never arrive (focus left
     the window, the page was hidden) are forgotten. -->
<svelte:window
	onkeydowncapture={(event: KeyboardEvent) => actions.observeKeydown(event)}
	onkeydown={(event: KeyboardEvent) => actions.handleKeydown(event)}
	onkeyupcapture={(event: KeyboardEvent) => actions.handleKeyup(event)}
	onpointerdowncapture={(event: PointerEvent) => actions.handlePointerdown(event)}
	onpointerupcapture={(event: PointerEvent) => actions.handlePointerup(event)}
	onpointercancelcapture={(event: PointerEvent) => actions.handlePointercancel(event)}
	onmouseup={(event: MouseEvent) => actions.handleMouseup(event)}
	onclickcapture={(event: MouseEvent) => actions.handleClick(event)}
	onblur={() => actions.releaseAll()}
/>
<svelte:document
	onvisibilitychange={() => {
		if (document.visibilityState === 'hidden') actions.releaseAll();
	}}
/>

{@render children()}

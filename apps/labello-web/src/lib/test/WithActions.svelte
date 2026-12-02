<script lang="ts">
	import type { Component } from 'svelte';
	import ActionScope from '#lib/actions/ActionScope.svelte';
	import CommandSearch from '#lib/components/actions/CommandSearch.svelte';
	import type { ActionRegistry } from '#lib/actions/registry.svelte.js';

	// Test harness: renders `component` inside an action scope, as the shell does.
	let {
		component: Inner,
		inner,
		registry,
		search = false
	}: {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any component under test
		component: Component<any>;
		inner: Record<string, unknown>;
		registry?: ActionRegistry;
		/** Also mount command search (Ctrl+K), as the signed-in shell does. */
		search?: boolean;
	} = $props();
</script>

<ActionScope {registry}>
	<Inner {...inner} />
	{#if search}<CommandSearch />{/if}
</ActionScope>

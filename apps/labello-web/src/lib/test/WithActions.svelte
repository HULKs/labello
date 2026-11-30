<script lang="ts">
	import type { Component } from 'svelte';
	import ActionScope from '#lib/actions/ActionScope.svelte';
	import type { ActionRegistry } from '#lib/actions/registry.svelte.js';

	// Test harness: renders `component` inside an action scope, as the shell does.
	let {
		component: Inner,
		inner,
		registry
	}: {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any component under test
		component: Component<any>;
		inner: Record<string, unknown>;
		registry?: ActionRegistry;
	} = $props();
</script>

<ActionScope {registry}>
	<Inner {...inner} />
</ActionScope>

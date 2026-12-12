<script lang="ts">
	import type { BarItem } from '#lib/components/actions/types.js';
	import ActionBar from '#lib/components/actions/ActionBar.svelte';

	// Test harness: an action bar in a container of a given width.
	let { width, items }: { width: number; items: BarItem[] } = $props();
</script>

<div style:width="{width}px">
	<ActionBar label="Image actions" {items} />
</div>

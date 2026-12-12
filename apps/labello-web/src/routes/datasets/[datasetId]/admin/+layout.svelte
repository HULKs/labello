<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import { useShell } from '#lib/app-context.js';
	import AdminShell from '#lib/components/admin/AdminShell.svelte';
	import { DatasetView } from '#lib/data/dataset.svelte.js';

	let { children }: { children: Snippet } = $props();
	const datasetId = $derived(page.params.datasetId ?? '');
	const dataset = new DatasetView(useShell(), () => datasetId);
</script>

{#key `${dataset.userId}\u0000${datasetId}`}
	<AdminShell {datasetId}>{@render children()}</AdminShell>
{/key}

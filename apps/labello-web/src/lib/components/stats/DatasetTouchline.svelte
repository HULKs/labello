<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { completionCounts, progressView } from '#lib/stats/progress.js';
	import { progressInterval, progressQuery, summaryQuery } from '#lib/stats/queries.js';
	import ProgressTouchline from './ProgressTouchline.svelte';

	/** The completeness rail for one dataset; it shares Progress's read and cache entry. */
	let { datasetId }: { datasetId: string } = $props();

	const api = useApi();
	const shell = useShell();
	const dataset = new DatasetView(shell, () => datasetId);
	const progress = createQuery(() => ({
		...progressQuery(api, dataset.userId, datasetId),
		refetchInterval: (query) => progressInterval(query.state.data)
	}));
	// Keep the dialog's pending summary alive after Escape. A late refusal
	// still clears progress, while an outage cannot veto a fresh progress read.
	createQuery(() => ({
		...summaryQuery(api, dataset.userId, datasetId),
		enabled: false
	}));
	const view = $derived(progressView(progress.data ?? undefined));
</script>

{#if view.sample}
	<ProgressTouchline {datasetId} counts={completionCounts(view.sample)} updating={view.updating} />
{/if}

<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { page } from '$app/state';
	import { useApi, useShell } from '#lib/app-context.js';
	import { unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { withOverlay } from '#lib/navigation/overlays.js';
	import { completionCounts, progressView } from '#lib/stats/progress.js';
	import { progressInterval, statsKey } from '#lib/stats/queries.js';
	import { Touchline } from '#lib/components/ui/touchline/index.js';

	/** The completeness rail for one dataset; it shares Progress's read and cache entry. */
	let { datasetId }: { datasetId: string } = $props();

	const api = useApi();
	const shell = useShell();
	const dataset = new DatasetView(shell, () => datasetId);
	const progress = createQuery(() => ({
		queryKey: statsKey(dataset.userId, datasetId, 'progress'),
		queryFn: async () => unwrap(await api.stats.progress(datasetId)),
		enabled: !!dataset.userId,
		staleTime: 0,
		refetchInterval: (query) => progressInterval(query.state.data)
	}));
	const view = $derived(progressView(progress.data));
	const href = $derived.by(() => {
		const url = withOverlay(new URL(page.url.href), { kind: 'stats', scope: datasetId });
		return `${url.pathname}${url.search}`;
	});
</script>

{#if view.sample}
	<Touchline counts={completionCounts(view.sample)} updating={view.updating} progressHref={href} />
{/if}

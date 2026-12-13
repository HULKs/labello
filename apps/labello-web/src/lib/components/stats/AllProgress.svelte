<script lang="ts">
	import type { StatisticsLinks } from '#lib/navigation/overlays.js';
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import { unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { rolloverInterval, statsKey } from '#lib/stats/queries.js';
	import { stats as copy } from '#lib/strings/en.js';
	import PairProgress from './PairProgress.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import Notice from '#lib/components/data/Notice.svelte';

	/**
	 * Across datasets there is no whole-image count: each dataset counts its own
	 * images. This view lists eligible pair completion per dataset and links
	 * each to its own Progress, where the image headline lives.
	 */
	let { links, grantKey }: { links: StatisticsLinks; grantKey: string } = $props();

	const api = useApi();
	const shell = useShell();
	const account = new DatasetView(shell, () => '');

	const summary = createQuery(() => ({
		queryKey: statsKey(account.userId, null, 'progress-summary', grantKey),
		queryFn: async ({ signal }) => unwrap(await api.stats.summary(null, signal)),
		gcTime: 0,
		enabled: !!account.userId,
		refetchInterval: rolloverInterval()
	}));

	const rows = $derived(
		(summary.data?.data.datasets ?? []).map((entry) => ({
			id: entry.datasetId,
			name: entry.name,
			...entry.progress
		}))
	);
</script>

{#if summary.data && !summary.isError}
	{@const total = summary.data.data.progress}
	<div class="flex flex-col gap-6" data-testid="all-progress">
		<div class="grid gap-2">
			{#if total.percent != null}
				<p class="flex flex-wrap items-baseline gap-x-3">
					<strong class="text-3xl">
						{copy.progress.share(total.percent)}
					</strong>{copy.progress.pairs(total.completed, total.eligible)}
				</p>
				<div aria-hidden="true" class="h-2 overflow-hidden rounded-sm bg-lb-sunken">
					<div class="h-full bg-lb-signal" style:width={total.percent + '%'}></div>
				</div>
			{:else}<p class="font-semibold">{copy.progress.pairsNone}</p>{/if}
			<p class="flex flex-wrap justify-between gap-x-4 text-sm text-lb-muted">
				<span>{copy.progress.datasetCount(rows.length)}</span>{copy.sampled(summary.data.sampledAt)}
			</p>
		</div>
		{#if rows.length}<PairProgress {rows} {links} />{/if}
	</div>
{:else if summary.isError}
	<Notice state="danger" level={3} urgent {...copy.failed}>
		{#snippet actions()}
			<Button variant="secondary" onclick={() => summary.refetch()}>{copy.retry}</Button>
		{/snippet}
	</Notice>
{:else}
	<p class="text-sm text-lb-muted" role="status">{copy.loading}</p>
{/if}

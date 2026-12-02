<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import { unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { rolloverInterval, statsKey } from '#lib/stats/queries.js';
	import { formatCount, stats as copy } from '#lib/strings/en.js';
	import { DataTable, type Column } from '#lib/components/ui/table/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import Notice from '#lib/components/data/Notice.svelte';

	/**
	 * Across datasets there is no whole-image count: each dataset counts its own
	 * images. This view lists eligible pair completion per dataset and links
	 * each to its own Progress, where the image headline lives.
	 */
	let { scopeHref }: { scopeHref: (scope: string) => string } = $props();

	const api = useApi();
	const shell = useShell();
	const account = new DatasetView(shell, () => '');

	const summary = createQuery(() => ({
		queryKey: statsKey(account.userId, null, 'summary'),
		queryFn: async () => unwrap(await api.stats.summary(null)),
		enabled: !!account.userId,
		refetchInterval: rolloverInterval()
	}));

	interface Row {
		datasetId: string;
		name: string;
		completed: number;
		eligible: number;
		percent: number | null;
	}
	const rows = $derived<Row[]>(
		(summary.data?.data.datasets ?? []).map((entry) => ({
			datasetId: entry.datasetId,
			name: entry.name,
			completed: entry.progress.completed,
			eligible: entry.progress.eligible,
			percent: entry.progress.percent ?? null
		}))
	);
	const columns: Column<Row>[] = [
		{
			key: 'name',
			label: copy.progress.datasetColumn,
			value: (row: Row) => row.name,
			sortable: true
		},
		{
			key: 'completed',
			label: copy.progress.completeColumn,
			value: (row: Row) => row.completed,
			align: 'end',
			sortable: true
		},
		{
			key: 'eligible',
			label: copy.progress.eligibleColumn,
			value: (row: Row) => row.eligible,
			align: 'end',
			sortable: true
		},
		{
			key: 'percent',
			label: copy.progress.shareColumn,
			value: (row: Row) =>
				row.percent === null ? copy.progress.notEligible : `${row.percent.toFixed(2)}%`,
			align: 'end'
		}
	];
</script>

{#if summary.data}
	{@const total = summary.data.data.progress}
	<div class="flex flex-col gap-6" data-testid="all-progress">
		<p class="flex flex-col gap-1">
			<span class="text-xl font-bold">
				{total.percent != null
					? copy.progress.pairsPercent(total.percent)
					: copy.progress.pairsNone}
			</span>
			<span class="text-sm text-lb-muted">
				{copy.progress.pairs(total.completed, total.eligible)} · {copy.sampled(
					summary.data.sampledAt
				)}
			</span>
		</p>
		<DataTable
			caption={copy.progress.datasetsCaption}
			{columns}
			{rows}
			rowKey={(row: Row) => row.datasetId}
			rowHref={(row: Row) => scopeHref(row.datasetId)}
		/>
		<p class="text-sm text-lb-muted">{formatCount(rows.length)} · {copy.allDatasets}</p>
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

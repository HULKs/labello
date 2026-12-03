<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import type { ProgressSample } from '#lib/api/contract.js';
	import { unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import {
		blockerRows,
		blockerTotals,
		completePercent,
		denominatorChange,
		progressView,
		remainingBuckets,
		type BlockerRow
	} from '#lib/stats/progress.js';
	import { progressInterval, rolloverInterval, statsKey } from '#lib/stats/queries.js';
	import { formatCount, stats as copy } from '#lib/strings/en.js';
	import { DataTable, type Column } from '#lib/components/ui/table/index.js';
	import { RampSwatch } from '#lib/components/ui/touchline/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import ProgressImages from './ProgressImages.svelte';
	import Notice from '#lib/components/data/Notice.svelte';

	/**
	 * Whole-image completeness first (decision A1): "N of M images fully
	 * labeled", then what stands between the rest and done. The eligible-pair
	 * percentage is secondary.
	 */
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
	const summary = createQuery(() => ({
		queryKey: statsKey(dataset.userId, datasetId, 'summary'),
		queryFn: async () => unwrap(await api.stats.summary(datasetId)),
		enabled: !!dataset.userId,
		refetchInterval: rolloverInterval()
	}));

	const view = $derived(progressView(progress.data));
	const sample = $derived(view.sample);
	const entry = $derived(summary.data?.data.datasets.find((row) => row.datasetId === datasetId));
	const nameOf = (id: string) => entry?.workflowNames[id] ?? id;

	// The first sample this view showed: a later one with a different image count
	// explains why the share moved.
	let firstSeen = $state<ProgressSample | null>(null);
	$effect(() => {
		if (sample && !firstSeen) firstSeen = sample;
	});
	const moved = $derived(denominatorChange(firstSeen, sample));

	const rows = $derived(sample ? blockerRows(sample, nameOf) : []);
	const totals = $derived(blockerTotals(rows));
	const columns: Column<BlockerRow>[] = [
		{
			key: 'name',
			label: copy.progress.columns.workflow,
			value: (row: BlockerRow) => row.name,
			sortable: true
		},
		{
			key: 'images',
			label: copy.progress.columns.images,
			value: (row: BlockerRow) => row.images,
			align: 'end',
			sortable: true
		},
		{
			key: 'needsLabeling',
			label: copy.progress.columns.needsLabeling,
			value: (row: BlockerRow) => row.needsLabeling,
			align: 'end',
			sortable: true
		},
		{
			key: 'needsReview',
			label: copy.progress.columns.needsReview,
			value: (row: BlockerRow) => row.needsReview,
			align: 'end',
			sortable: true
		},
		{
			key: 'preparation',
			label: copy.progress.columns.preparation,
			value: (row: BlockerRow) => row.preparation,
			align: 'end'
		},
		{
			key: 'repair',
			label: copy.progress.columns.repair,
			value: (row: BlockerRow) => row.repair,
			align: 'end'
		}
	];
	let sort = $state<{ key: string; direction: 'ascending' | 'descending' }>({
		key: 'images',
		direction: 'descending'
	});

	const buckets = $derived.by(() => {
		if (!sample) return [];
		const [one, two, more] = remainingBuckets(sample);
		return [
			{ key: 'done0', label: copy.progress.buckets.done, images: sample.completeImages },
			{ key: 'done1', label: copy.progress.buckets.one, images: one?.images ?? 0 },
			{ key: 'done2', label: copy.progress.buckets.two, images: two?.images ?? 0 },
			{ key: 'done3', label: copy.progress.buckets.more, images: more?.images ?? 0 },
			{ key: 'out', label: copy.progress.buckets.outside, images: sample.outsideFullCoverage },
			{ key: 'unknown', label: copy.progress.buckets.unknown, images: sample.unknownImages }
		] as const;
	});
	const fills: Record<string, string> = {
		done0: 'bg-lb-done-0',
		done1: 'bg-lb-done-1',
		done2: 'bg-lb-done-2',
		done3: 'bg-lb-done-3 shadow-[inset_0_0_0_1px_var(--lb-edge)]',
		out: 'hatch',
		unknown: 'dotted-unknown'
	};
	const largest = $derived(Math.max(1, ...buckets.map((bucket) => bucket.images)));
	const unfinished = $derived(
		sample ? Object.entries(sample.nextActionBreakdown).filter(([, count]) => count > 0) : []
	);
	const inspectHref = (query: string) =>
		`/datasets/${encodeURIComponent(datasetId)}/inspect?${query}`;
</script>

{#if !sample}
	{#if view.unavailable}
		<Notice state="warning" level={3} {...copy.progress.unavailableFirst} />
	{:else if progress.isError}
		<Notice state="danger" level={3} urgent {...copy.failed}>
			{#snippet actions()}
				<Button variant="secondary" onclick={() => progress.refetch()}>{copy.retry}</Button>
			{/snippet}
		</Notice>
	{:else}
		<Notice state="progress" level={3} {...copy.progress.updatingFirst} />
	{/if}
{:else}
	<div class="flex flex-col gap-8" data-testid="progress-tab">
		<section class="flex flex-col gap-3" aria-labelledby="progress-headline">
			<h3 id="progress-headline" class="sr-only">{copy.progress.headlineLabel}</h3>
			<p class="flex flex-wrap items-baseline gap-x-3 gap-y-1" data-testid="progress-headline">
				<span class="text-4xl font-bold tabular-nums">{formatCount(sample.completeImages)}</span>
				<span class="text-xl font-semibold">
					{copy.progress.headlineRest(sample.indexedImages)}
				</span>
				{#if completePercent(sample) !== null}
					<span class="text-base text-lb-muted">
						{copy.progress.percent(completePercent(sample) ?? 0)}
					</span>
				{/if}
			</p>
			{#if sample.indexedImages > 0 && sample.enabledWorkflows > 0}
				<p class="text-base">{copy.progress.oneLeft(sample.remainingHistogram[1] ?? 0)}</p>
			{/if}
			<div class="flex flex-wrap gap-x-4 gap-y-1 text-sm text-lb-muted">
				{#if entry}
					<span data-testid="progress-pairs">
						{#if entry.progress.percent != null}
							{copy.progress.pairsPercent(entry.progress.percent)} ({copy.progress.pairs(
								entry.progress.completed,
								entry.progress.eligible
							)})
						{:else}
							{copy.progress.pairsNone}
						{/if}
					</span>
				{/if}
				<span>{copy.progress.enabled(sample.enabledWorkflows)}</span>
				<span>{copy.progress.repair(sample.nextActionBreakdown.needsRepair)}</span>
				<span>{copy.sampled(sample.sampledAt)}</span>
			</div>
			{#if view.updating}
				<p class="text-sm font-semibold text-lb-muted" role="status">{copy.progress.updating}</p>
			{:else if view.unavailable}
				<Notice state="warning" level={3} {...copy.progress.unavailable} />
			{/if}
			{#if moved}
				<p class="max-w-[60ch] text-sm text-lb-muted" role="status" data-testid="denominator">
					{copy.progress.denominator(moved.from, moved.to)}
				</p>
			{/if}
		</section>

		{#if sample.indexedImages === 0}
			<Notice state="pending" level={3} {...copy.progress.noImages} />
		{:else if sample.enabledWorkflows === 0}
			<Notice state="pending" level={3} {...copy.progress.noWorkflows} />
		{:else}
			<section class="flex flex-col gap-3" aria-labelledby="progress-histogram">
				<h3 id="progress-histogram" class="text-lg font-bold">{copy.progress.histogram}</h3>
				<table class="w-full max-w-[40rem] border-collapse text-sm">
					<caption class="sr-only">{copy.progress.histogramCaption}</caption>
					<tbody>
						{#each buckets as bucket (bucket.key)}
							{#if bucket.key !== 'unknown' || bucket.images > 0}
								<tr class="h-9" data-bucket={bucket.key}>
									<th scope="row" class="w-44 pr-3 text-left font-normal">
										<span class="flex items-center gap-2">
											<RampSwatch level={bucket.key} />{bucket.label}
										</span>
									</th>
									<td class="pr-3">
										<span class="block h-2 rounded-r-[2px] bg-lb-sunken">
											<span
												class="block h-2 rounded-r-[2px] {fills[bucket.key]}"
												style:width="{(bucket.images / largest) * 100}%"
											></span>
										</span>
									</td>
									<td class="w-20 text-right font-bold tabular-nums">
										{formatCount(bucket.images)}
									</td>
								</tr>
							{/if}
						{/each}
					</tbody>
				</table>
				{#if sample.outsideFullCoverage > 0}
					<div class="flex max-w-[60ch] flex-col gap-1 text-sm">
						<p class="font-semibold">{copy.progress.outside(sample.outsideFullCoverage)}</p>
						<p class="text-lb-muted">{copy.progress.outsideBody}</p>
					</div>
				{/if}
				{#if sample.unknownImages > 0}
					<div class="flex max-w-[60ch] flex-col gap-1 text-sm">
						<p class="font-semibold">{copy.progress.unknown(sample.unknownImages)}</p>
						<p class="text-lb-muted">{copy.progress.unknownBody}</p>
					</div>
				{/if}
			</section>
		{/if}

		{#if sample.indexedImages > 0}
			{#key dataset.userId + '/' + datasetId}<ProgressImages {dataset} />{/key}
		{/if}

		{#if sample.indexedImages > 0 && sample.enabledWorkflows > 0}
			<section class="flex flex-col gap-3" aria-labelledby="progress-blockers">
				<h3 id="progress-blockers" class="text-lg font-bold">{copy.progress.lastBlockers}</h3>
				<p class="max-w-[60ch] text-sm text-lb-muted">{copy.progress.lastBlockersBody}</p>
				{#if rows.length}
					<DataTable
						caption={copy.progress.lastBlockersCaption}
						hideCaption
						{columns}
						{rows}
						rowKey={(row: BlockerRow) => row.workflowId}
						rowHref={(row: BlockerRow) =>
							inspectHref(`workflow=${encodeURIComponent(row.workflowId)}`)}
						bind:sort
					/>
					<p class="text-sm" data-testid="blocker-totals">
						<b>{copy.progress.allWorkflows}:</b>
						{copy.progress.imagesUnit(totals.images)} · {copy.progress.columns.needsLabeling}
						{formatCount(totals.needsLabeling)} · {copy.progress.columns.needsReview}
						{formatCount(totals.needsReview)}
					</p>
				{:else}
					<p class="text-sm text-lb-muted">{copy.progress.noLastBlockers}</p>
				{/if}
			</section>

			{#if unfinished.length}
				<section class="flex flex-col gap-2" aria-labelledby="progress-next">
					<h3 id="progress-next" class="text-lg font-bold">{copy.progress.nextAction}</h3>
					<dl class="grid max-w-[28rem] grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
						{#each unfinished as [action, count] (action)}
							<dt>{copy.progress.nextActions[action] ?? action}</dt>
							<dd class="text-right font-bold tabular-nums">{formatCount(count)}</dd>
						{/each}
					</dl>
				</section>
			{/if}
		{/if}
	</div>
{/if}

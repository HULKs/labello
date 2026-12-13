<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import type { ProgressSample } from '#lib/api/contract.js';
	import { destinationPath } from '#lib/navigation/paths.js';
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
	import {
		progressInterval,
		progressQuery,
		progressResult,
		rolloverInterval,
		statsKey
	} from '#lib/stats/queries.js';
	import { formatCount, stats as copy } from '#lib/strings/en.js';
	import { DataTable, type Column } from '#lib/components/ui/table/index.js';
	import { RampSwatch } from '#lib/components/ui/touchline/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import PairProgress from './PairProgress.svelte';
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
		...progressQuery(api, dataset.userId, datasetId),
		refetchInterval: (query) => progressInterval(query.state.data)
	}));
	const summary = createQuery(() => ({
		queryKey: statsKey(dataset.userId, datasetId, 'summary'),
		queryFn: async ({ signal }) => progressResult(await api.stats.summary(datasetId, signal)),
		staleTime: 0,
		enabled: !!dataset.userId,
		refetchInterval: rolloverInterval()
	}));

	const view = $derived(progressView(progress.data ?? undefined));
	const denied = $derived(progress.data === null || summary.data === null);
	const sample = $derived(denied ? null : view.sample);
	const entry = $derived(summary.data?.data.datasets.find((row) => row.datasetId === datasetId));
	const nameOf = (id: string) => entry?.workflowNames[id] ?? id;

	// The first sample this view showed: a later one with a different image count
	// explains why the share moved.
	let firstSeen = $state<ProgressSample | null>(null);
	$effect(() => {
		if (denied) firstSeen = null;
		else if (sample && !firstSeen) firstSeen = sample;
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
	const inspectHref = (query: string) => `${destinationPath(datasetId, 'inspect')}?${query}`;
</script>

{#if denied}
	<p role="alert">
		{copy.unavailable}
		<Button
			onclick={() => {
				void progress.refetch();
				void summary.refetch();
			}}
		>
			{copy.retry}
		</Button>
	</p>
{:else if !sample}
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
	<div class="flex flex-col gap-5" data-testid="progress-tab">
		<section class="flex flex-col gap-3" aria-labelledby="progress-headline">
			<h3 id="progress-headline" class="sr-only">{copy.progress.headlineLabel}</h3>
			<p class="flex flex-wrap items-baseline gap-x-3 gap-y-1" data-testid="progress-headline">
				<span class="text-4xl font-bold tabular-nums">{formatCount(sample.completeImages)}</span>
				<span class="text-xl font-semibold">
					{copy.progress.headlineRest(sample.indexedImages)}
				</span>
				{#if completePercent(sample) !== null}
					<span class="ml-auto text-base font-semibold text-lb-muted">
						{copy.progress.percent(completePercent(sample) ?? 0)}
					</span>
				{/if}
			</p>
			{#if sample.indexedImages && sample.enabledWorkflows}
				<div class="flex h-3 gap-0.5 overflow-hidden rounded-sm" aria-hidden="true">
					{#each buckets as bucket (bucket.key)}
						{#if bucket.images}<span class={fills[bucket.key]} style:flex-grow={bucket.images}
							></span>{/if}
					{/each}
				</div>
			{/if}
			<div
				class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm text-lb-muted"
			>
				<span>{copy.progress.enabled(sample.enabledWorkflows)}</span>
				<span>{copy.sampled(sample.sampledAt)}</span>
			</div>
			{#if progress.isError}
				<p role="alert">
					{copy.progress.unavailable.title}
					<Button onclick={() => progress.refetch()}>{copy.retry}</Button>
				</p>
			{:else if view.updating}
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
			<div class="grid gap-x-8 gap-y-3 min-[48rem]:grid-cols-[1.4fr_1fr]">
				<section class="min-w-0" aria-labelledby="progress-histogram">
					<h3 id="progress-histogram" class="text-lg font-bold">{copy.progress.histogram}</h3>
					<table class="w-full max-w-[40rem] border-collapse text-sm">
						<caption class="sr-only">{copy.progress.histogramCaption}</caption>
						<tbody>
							{#each buckets as bucket (bucket.key)}
								{#if bucket.key !== 'unknown' || bucket.images > 0}
									<tr class="h-8" data-bucket={bucket.key}>
										<th scope="row" class="w-40 pr-2 text-left font-normal">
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
										<td class="w-12 text-right font-bold tabular-nums">
											{formatCount(bucket.images)}
										</td>
									</tr>
								{/if}
							{/each}
						</tbody>
					</table>
				</section>
				{#if unfinished.length}
					<section class="flex flex-col gap-0" aria-labelledby="progress-next">
						<h3 id="progress-next" class="text-lg font-bold">{copy.progress.nextAction}</h3>
						<dl class="grid max-w-[28rem] grid-cols-[1fr_auto] gap-x-4 text-sm leading-8">
							{#each unfinished as [action, count] (action)}
								<dt>{copy.progress.nextActions[action] ?? action}</dt>
								<dd class="text-right font-bold tabular-nums">{formatCount(count)}</dd>
							{/each}
						</dl>
					</section>
				{/if}
			</div>
			{#if sample.outsideFullCoverage > 0}
				<div class="flex flex-wrap gap-x-1 text-sm">
					<p class="font-semibold">{copy.progress.outside(sample.outsideFullCoverage)}</p>
					<p class="text-lb-muted">{copy.progress.outsideBody}</p>
				</div>
			{/if}
			{#if sample.unknownImages > 0}
				<div class="flex flex-wrap gap-x-1 text-sm">
					<p class="font-semibold">{copy.progress.unknown(sample.unknownImages)}</p>
					<p class="text-lb-muted">{copy.progress.unknownBody}</p>
				</div>
			{/if}
		{/if}

		{#if sample.indexedImages > 0 && sample.enabledWorkflows > 0}
			<section
				class="flex flex-col gap-1 border-t border-lb-rule pt-4"
				aria-labelledby="progress-blockers"
			>
				<h3 id="progress-blockers" class="text-lg font-bold">{copy.progress.lastBlockers}</h3>

				{#if rows.length}
					<p class="text-sm text-lb-muted">
						{copy.progress.oneLeft(sample.remainingHistogram[1] ?? 0)}
					</p>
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
		{/if}
		{#if summary.isError}
			<p role="alert">
				{copy.progress.pairsFailed}<Button onclick={() => summary.refetch()}>{copy.retry}</Button>
			</p>
		{:else if entry}
			<section class="grid min-w-0 gap-3 border-t border-lb-rule pt-4">
				<p data-testid="progress-pairs" class="flex flex-wrap items-baseline gap-x-3">
					{#if entry.progress.percent != null}
						<strong class="text-xl">{copy.progress.share(entry.progress.percent)}</strong>
						{copy.progress.pairs(entry.progress.completed, entry.progress.eligible)}
					{:else}{copy.progress.pairsNone}{/if}
				</p>
				{#if Object.keys(entry.workflows).length}
					<PairProgress
						rows={Object.entries(entry.workflows).map(([id, progress]) => ({
							id,
							name: nameOf(id),
							...progress
						}))}
					/>
				{/if}
			</section>
		{:else if summary.isPending}
			<p role="status">{copy.loading}</p>
		{/if}
		{#if sample.indexedImages > 0}
			{#key dataset.userId + '/' + datasetId}<ProgressImages {dataset} />{/key}
		{/if}
	</div>
{/if}

<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import { unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { activityRanges, rangeEnding, utcDay, type ActivityRange } from '#lib/stats/activity.js';
	import { rolloverInterval, statsKey } from '#lib/stats/queries.js';
	import { formatCount, stats as copy } from '#lib/strings/en.js';
	import { Segmented } from '#lib/components/ui/segmented/index.js';
	import { DataTable, type Column } from '#lib/components/ui/table/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import Notice from '#lib/components/data/Notice.svelte';

	/**
	 * Daily confirmed items as a stacked bar chart with a daily table that
	 * carries every value (decision 11, Accessibility). Days are UTC and come
	 * from the server; the browser computes no score.
	 */
	let { datasetId }: { datasetId: string | null } = $props();

	const api = useApi();
	const shell = useShell();
	const account = new DatasetView(shell, () => datasetId ?? '');

	let range = $state<ActivityRange>('30');
	let who = $state<'mine' | 'team'>('mine');
	// The server's day once it has answered; the browser's UTC day until then.
	let serverDay = $state(utcDay(new Date()));
	const span = $derived(rangeEnding(serverDay, range));

	const chart = createQuery(() => ({
		queryKey: statsKey(account.userId, datasetId, 'chart', span.start, span.end, who),
		queryFn: async () =>
			unwrap(
				await api.stats.chart({
					datasetId,
					start: span.start,
					end: span.end,
					userId: who === 'mine' ? account.userId : null
				})
			),
		enabled: !!account.userId,
		refetchInterval: rolloverInterval()
	}));
	$effect(() => {
		const day = chart.data?.serverDay;
		if (day && day !== serverDay) serverDay = day;
	});

	interface Day {
		day: string;
		labeled: number;
		reviewed: number;
		accepted: number;
		rejected: number;
		score: number | null;
		annotations: number;
		reviews: number;
	}
	const days = $derived.by((): Day[] => {
		const data = chart.data?.data;
		if (!data) return [];
		const throughput = new Map(data.throughput.map((point) => [point.day, point]));
		return (data.series?.days ?? []).map((entry) => ({
			day: entry.daily.day,
			labeled: entry.daily.labeled,
			reviewed: entry.daily.reviewed,
			accepted: entry.daily.accepted,
			rejected: entry.daily.rejected,
			score: entry.displayedScore ?? null,
			annotations: throughput.get(entry.daily.day)?.annotations ?? 0,
			reviews: throughput.get(entry.daily.day)?.reviews ?? 0
		}));
	});
	const totals = $derived(
		days.reduce(
			(sum, day) => ({ labeled: sum.labeled + day.labeled, reviewed: sum.reviewed + day.reviewed }),
			{ labeled: 0, reviewed: 0 }
		)
	);
	const peak = $derived(Math.max(1, ...days.map((day) => day.labeled + day.reviewed)));
	const scored = $derived(chart.data?.scoringStatus === 'supported');
	const opening = $derived(chart.data?.data.series?.openingDisplayedScore ?? null);

	const columns = $derived<Column<Day>[]>([
		{
			key: 'day',
			label: copy.activity.columns.day,
			value: (row: Day) => row.day,
			mono: true,
			sortable: true
		},
		{
			key: 'labeled',
			label: copy.activity.columns.labeled,
			value: (row: Day) => row.labeled,
			align: 'end',
			sortable: true
		},
		{
			key: 'reviewed',
			label: copy.activity.columns.reviewed,
			value: (row: Day) => row.reviewed,
			align: 'end',
			sortable: true
		},
		{
			key: 'accepted',
			label: copy.activity.columns.accepted,
			value: (row: Day) => row.accepted,
			align: 'end'
		},
		{
			key: 'rejected',
			label: copy.activity.columns.rejected,
			value: (row: Day) => row.rejected,
			align: 'end'
		},
		...(scored
			? [
					{
						key: 'score',
						label: copy.activity.columns.score,
						value: (row: Day) => row.score ?? '—',
						align: 'end' as const
					}
				]
			: []),
		...(datasetId
			? [
					{
						key: 'annotations',
						label: copy.activity.columns.annotations,
						value: (row: Day) => row.annotations,
						align: 'end' as const
					},
					{
						key: 'reviews',
						label: copy.activity.columns.reviews,
						value: (row: Day) => row.reviews,
						align: 'end' as const
					}
				]
			: [])
	]);
	let sort = $state<{ key: string; direction: 'ascending' | 'descending' }>({
		key: 'day',
		direction: 'descending'
	});
	// The position, so a new range or person never shows the previous one's day.
	let hoveredAt = $state(-1);
	const hovered = $derived(days[hoveredAt]);
</script>

<div class="flex flex-col gap-6" data-testid="activity-tab">
	<div class="flex flex-wrap items-end gap-4">
		<Segmented
			label={copy.activity.range}
			options={activityRanges.map((value) => ({
				value,
				label: copy.activity.ranges[value] ?? value
			}))}
			bind:value={range}
		/>
		<Segmented
			label={copy.activity.who}
			options={[
				{ value: 'mine', label: copy.activity.mine },
				{ value: 'team', label: copy.activity.team }
			]}
			bind:value={who}
		/>
	</div>

	{#if chart.isError && !chart.data}
		<Notice state="danger" level={3} urgent {...copy.failed}>
			{#snippet actions()}
				<Button variant="secondary" onclick={() => chart.refetch()}>{copy.retry}</Button>
			{/snippet}
		</Notice>
	{:else if chart.data}
		<section class="flex flex-col gap-3" aria-labelledby="activity-chart">
			<h3 id="activity-chart" class="text-lg font-bold">{copy.activity.chart}</h3>
			<ul class="flex flex-wrap gap-4 text-sm" aria-label={copy.activity.chart}>
				<li class="flex items-center gap-2">
					<span class="block size-3 rounded-[2px] bg-lb-done-0" aria-hidden="true"></span>
					{copy.activity.legendLabeled}: <b class="tabular-nums">{formatCount(totals.labeled)}</b>
				</li>
				<li class="flex items-center gap-2">
					<span class="bg-lb-state-review block size-3 rounded-[2px]" aria-hidden="true"></span>
					{copy.activity.legendReviewed}: <b class="tabular-nums">{formatCount(totals.reviewed)}</b>
				</li>
			</ul>
			{#if totals.labeled + totals.reviewed === 0}
				<p class="text-sm text-lb-muted">{copy.activity.empty}</p>
			{:else}
				<div
					class="relative"
					role="presentation"
					onpointermove={(event) => {
						const box = event.currentTarget.getBoundingClientRect();
						const index = Math.floor(((event.clientX - box.left) / box.width) * days.length);
						hoveredAt = Math.min(days.length - 1, Math.max(0, index));
					}}
					onpointerleave={() => (hoveredAt = -1)}
				>
					<svg
						role="img"
						aria-label={copy.activity.chartLabel(totals.labeled, totals.reviewed, days.length)}
						viewBox="0 0 {days.length * 10} 100"
						preserveAspectRatio="none"
						class="h-40 w-full"
					>
						<line
							x1="0"
							x2={days.length * 10}
							y1="100"
							y2="100"
							stroke="var(--lb-rule)"
							vector-effect="non-scaling-stroke"
						/>
						{#each days as day, index (day.day)}
							{@const labeled = (day.labeled / peak) * 96}
							{@const reviewed = (day.reviewed / peak) * 96}
							<g>
								{#if labeled > 0}
									<rect
										x={index * 10 + 2}
										y={100 - labeled}
										width="6"
										height={labeled}
										fill="var(--lb-done-0)"
									/>
								{/if}
								{#if reviewed > 0}
									<rect
										x={index * 10 + 2}
										y={100 - labeled - reviewed - (labeled > 0 ? 1 : 0)}
										width="6"
										height={reviewed}
										fill="var(--lb-state-review)"
									/>
								{/if}
							</g>
						{/each}
					</svg>
					<p class="mt-1 flex justify-between font-mono text-xs text-lb-muted" aria-hidden="true">
						<span>{span.start}</span><span>{span.end}</span>
					</p>
					{#if hovered}
						<p class="mt-1 text-sm" aria-hidden="true" data-testid="activity-hover">
							<b class="font-mono">{hovered.day}</b> · {copy.activity.columns.labeled}
							{formatCount(hovered.labeled)} · {copy.activity.columns.reviewed}
							{formatCount(hovered.reviewed)}
						</p>
					{/if}
				</div>
			{/if}
			<p class="max-w-[60ch] text-sm text-lb-muted">
				{copy.activity.units.items}
				{#if scored}{copy.activity.units.score}{/if}
				{#if datasetId}{copy.activity.units.throughput}{/if}
				{#if scored && opening !== null}{copy.activity.opening(opening)}.{/if}
				{copy.serverDay(chart.data.serverDay)} · {copy.sampled(chart.data.sampledAt)}
			</p>
		</section>
		{#if days.length}
			<DataTable
				caption={copy.activity.tableCaption}
				{columns}
				rows={days}
				rowKey={(row: Day) => row.day}
				bind:sort
				dense
			/>
		{/if}
	{:else}
		<p class="text-sm text-lb-muted" role="status">{copy.loading}</p>
	{/if}
</div>

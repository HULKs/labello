<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import { unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import type { RankingMetric, StatisticsPeriod } from '#lib/api/contract.js';
	import { periods } from '#lib/stats/ranking.js';
	import { readRoster, firstDay, calendarDays } from '#lib/stats/history.js';
	import { Field, Select } from '#lib/components/ui/field/index.js';
	import ActivityCalendar from './ActivityCalendar.svelte';
	import PeerHistory from './PeerHistory.svelte';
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
	let {
		datasetId,
		period = $bindable<StatisticsPeriod>('overall'),
		metric = $bindable<RankingMetric>('score'),
		grantKey = ''
	}: {
		datasetId: string | null;
		period?: StatisticsPeriod;
		metric?: RankingMetric;
		grantKey?: string;
	} = $props();

	const api = useApi();
	const shell = useShell();
	const account = new DatasetView(shell, () => datasetId ?? '');

	let view = $state<'calendar' | 'history'>('calendar'),
		who = $state<'mine' | 'team' | 'person'>('mine'),
		person = $state(''),
		year = $state('');
	const expectedScope = $derived(datasetId ?? 'across accessible datasets');
	const summary = createQuery(() => ({
		queryKey: statsKey(account.userId, datasetId, 'summary', grantKey),
		queryFn: async ({ signal }) => unwrap(await api.stats.summary(datasetId, signal)),
		enabled: !!account.userId,
		refetchInterval: rolloverInterval()
	}));
	const sample = $derived(
		summary.isSuccess && summary.data.scope === expectedScope ? summary.data : undefined
	);
	const end = $derived(sample?.serverDay ?? '');
	const roster = createQuery(() => ({
		queryKey: statsKey(account.userId, datasetId, 'roster', grantKey, end, 'labeled', 'overall'),
		queryFn: ({ signal }) => readRoster(api.stats, datasetId, 'labeled', 'overall', end, signal),
		enabled: !!end && view === 'calendar' && who === 'person',
		gcTime: 0,
		refetchInterval: rolloverInterval()
	}));
	const subject = $derived(
		view === 'history' || who === 'team'
			? null
			: who === 'mine'
				? account.userId
				: roster.isSuccess && roster.data?.some((row) => row.userId === person)
					? person
					: ''
	);
	// One day provides the all-time balance as of today even while browsing a prior year.
	const latest = createQuery(() => ({
		queryKey: statsKey(account.userId, datasetId, 'chart', grantKey, end, end, subject, view),
		queryFn: async ({ signal }) =>
			unwrap(await api.stats.chart({ datasetId, start: end, end, userId: subject }, signal)),
		enabled: view === 'calendar' && !!end && period === 'overall' && subject !== '',
		gcTime: 0,
		refetchInterval: rolloverInterval()
	}));
	const latestSeries = $derived(
		latest.isSuccess && latest.data.scope === expectedScope && latest.data.serverDay === end
			? latest.data.data.series
			: null
	);
	// Older servers omit this bound. A zero opening balance does not prove that earlier years are empty.
	const earliest = $derived(
		view === 'calendar' && period === 'overall' && subject !== ''
			? latestSeries?.earliestActivityDay
			: null
	);
	const earliestYear = $derived(
		earliest && /^\d{4}-\d{2}-\d{2}$/.test(earliest) && earliest <= end
			? earliest.slice(0, 4)
			: undefined
	);
	const start = $derived(end ? firstDay(period, end) : '');
	const lastYear = $derived(end.slice(0, 4));
	const firstYear = $derived(period === 'overall' ? (earliestYear ?? '0001') : start.slice(0, 4));
	const visibleYear = $derived(
		year && year <= lastYear ? year : (earliestYear ?? start.slice(0, 4))
	);
	const span = $derived(
		period === 'overall'
			? {
					start: visibleYear + '-01-01',
					end: visibleYear === lastYear ? end : visibleYear + '-12-31'
				}
			: { start, end }
	);
	function moveYear(delta: number) {
		year = String(Number(visibleYear) + delta).padStart(4, '0');
	}
	const chart = createQuery(() => ({
		queryKey: statsKey(
			account.userId,
			datasetId,
			'chart',
			grantKey,
			span.start,
			span.end,
			subject,
			view
		),
		queryFn: async ({ signal }) =>
			unwrap(await api.stats.chart({ datasetId, ...span, userId: subject }, signal)),
		enabled: !!end && subject !== '' && view === 'calendar',
		gcTime: 0,
		refetchInterval: rolloverInterval()
	}));
	const current = $derived(
		chart.isSuccess && chart.data.scope === expectedScope && chart.data.serverDay === end
			? chart.data
			: undefined
	);
	const periodCount = $derived(
		period === 'overall'
			? (latestSeries?.days.at(-1)?.cumulative ?? latestSeries?.opening)
			: undefined
	);
	const periodTotal = $derived(
		period === 'overall'
			? periodCount
				? periodCount.labeled + periodCount.reviewed
				: null
			: current?.data.series?.totalActivity
	);
	const entriesInRange = $derived(
		current?.data.series ? calendarDays(current.data.series, span.start, span.end) : []
	);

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
		const data = current?.data;
		if (!data) return [];
		const throughput = new Map(data.throughput.map((point) => [point.day, point]));
		return entriesInRange.map((entry) => ({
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
	const scored = $derived(current?.scoringStatus === 'supported');
	const opening = $derived(current?.data.series?.openingDisplayedScore ?? null);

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
			key: 'total',
			label: 'Confirmed items',
			value: (row: Day) => row.labeled + row.reviewed,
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
		<Field label={copy.leaderboard.period}>
			{#snippet control(attrs)}<Select {...attrs} bind:value={period}>
					{#each periods as option (option)}<option value={option}>
							{copy.leaderboard.periods[option]}
						</option>{/each}
				</Select>{/snippet}
		</Field>
		<Segmented
			label="Activity view"
			options={[
				{ value: 'calendar', label: 'Calendar' },
				{ value: 'history', label: 'Contributor history' }
			]}
			bind:value={view}
			onValueChange={() => {
				year = '';
			}}
		/>
	</div>
	{#if period === 'overall' && sample}
		<div class="flex flex-wrap items-center gap-2" aria-label="UTC year">
			<Button variant="secondary" disabled={visibleYear <= firstYear} onclick={() => moveYear(-1)}>
				Previous year
			</Button>
			<strong>{visibleYear} UTC</strong><Button
				variant="secondary"
				disabled={visibleYear >= lastYear}
				onclick={() => moveYear(1)}
			>
				Next year
			</Button>
			<span class="text-sm text-lb-muted">
				{earliestYear
					? 'Earliest activity: ' + earliest + ' UTC.'
					: 'Earliest activity date unavailable.'}
			</span>
		</div>{/if}
	{#if summary.isError || (summary.isSuccess && !sample)}<p role="alert">Statistics unavailable.</p>
		<Button variant="secondary" onclick={() => summary.refetch()}>Retry</Button>
	{:else if !sample}<p role="status">{copy.loading}</p>
	{:else if view === 'history'}
		{#key JSON.stringify([sample.scope, account.userId, period])}<PeerHistory
				{grantKey}
				bind:rankingMetric={metric}
				{datasetId}
				userId={account.userId}
				{period}
				start={span.start}
				end={span.end}
				serverDay={end}
			/>{/key}
	{:else}
		<div class="flex flex-wrap items-end gap-3">
			<Segmented
				label={copy.activity.who}
				options={[
					{ value: 'mine', label: copy.activity.mine },
					{ value: 'team', label: copy.activity.team },
					{ value: 'person', label: 'Contributor' }
				]}
				bind:value={who}
				onValueChange={() => {
					year = '';
				}}
			/>
			{#if who === 'person'}<Field label="Contributor">
					{#snippet control(attrs)}<Select
							{...attrs}
							value={person}
							onchange={(e: Event) => {
								person = (e.currentTarget as HTMLSelectElement).value;
								year = '';
							}}
						>
							<option value="">
								Choose a contributor
							</option>{#each roster.data ?? [] as row (row.userId)}<option value={row.userId}>
									{row.displayName}
								</option>{/each}
						</Select>{/snippet}
				</Field>{/if}
		</div>
		{#if who === 'person' && roster.isError}<p role="alert">Contributor list unavailable.</p>
			<Button variant="secondary" onclick={() => roster.refetch()}>Retry</Button>
		{:else if subject === ''}<p>
				Choose a contributor to see daily activity.
			</p>{:else if chart.isError || (chart.isSuccess && !current)}
			<Notice state="danger" level={3} urgent {...copy.failed}>
				{#snippet actions()}<Button variant="secondary" onclick={() => chart.refetch()}>
						{copy.retry}
					</Button>{/snippet}
			</Notice>
		{:else if current && !current.data.series}<p>Contributor activity is unavailable.</p>
		{:else if current}
			<section class="flex flex-col gap-3" aria-labelledby="activity-chart">
				<h3 id="activity-chart" class="text-lg font-bold">{copy.activity.chart}</h3>
				<ul class="flex flex-wrap gap-4 text-sm" aria-label={copy.activity.chart}>
					<li class="flex items-center gap-2">
						<span class="block size-3 rounded-[2px] bg-lb-done-0" aria-hidden="true"></span>
						{copy.activity.legendLabeled}: <b class="tabular-nums">{formatCount(totals.labeled)}</b>
					</li>
					<li class="flex items-center gap-2">
						<span class="bg-lb-state-review block size-3 rounded-[2px]" aria-hidden="true"></span>
						{copy.activity.legendReviewed}:
						<b class="tabular-nums">{formatCount(totals.reviewed)}</b>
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
					{copy.serverDay(current.serverDay)} · {copy.sampled(current.sampledAt)}
				</p>
			</section>
			{#if days.length}
				{#key JSON.stringify([subject, span.start, span.end])}<ActivityCalendar
						entries={entriesInRange}
						{period}
						{periodTotal}
						start={span.start}
						end={span.end}
					/>{/key}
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
	{/if}
</div>

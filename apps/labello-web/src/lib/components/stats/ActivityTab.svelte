<script lang="ts">
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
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
	import { stats as copy } from '#lib/strings/en.js';
	import { Segmented } from '#lib/components/ui/segmented/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import Notice from '#lib/components/data/Notice.svelte';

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
	const allTimeTotal = $derived(periodCount ? periodCount.labeled + periodCount.reviewed : null);
	const entriesInRange = $derived(
		current?.data.series ? calendarDays(current.data.series, span.start, span.end) : []
	);
</script>

<div class="flex flex-col gap-4" data-testid="activity-tab">
	<div class="flex flex-wrap items-end gap-3">
		<Field label={copy.leaderboard.period} class="min-w-36 max-sm:grow">
			{#snippet control(attrs)}<Select {...attrs} bind:value={period}>
					{#each periods as option (option)}<option value={option}>
							{copy.leaderboard.periods[option]}
						</option>{/each}
				</Select>{/snippet}
		</Field>
		<Segmented
			label={copy.activity.view}
			hideLabel
			class="text-sm max-sm:grow max-sm:[&_[role=radio]]:grow"
			options={[
				{ value: 'calendar', label: copy.activity.calendar },
				{ value: 'history', label: copy.activity.history }
			]}
			bind:value={view}
			onValueChange={() => {
				year = '';
			}}
		/>
		{#if view === 'calendar' && sample}
			<Segmented
				label={copy.activity.who}
				hideLabel
				class="text-sm max-sm:grow [&_[role=radio]]:grow [&_[role=radio]]:px-2"
				options={[
					{ value: 'mine', label: copy.activity.mine },
					{ value: 'team', label: copy.activity.team },
					{ value: 'person', label: copy.activity.contributor }
				]}
				bind:value={who}
				onValueChange={() => {
					year = '';
				}}
			/>
			{#if who === 'person'}<Field label={copy.activity.contributor} class="w-56 max-sm:w-full">
					{#snippet control(attrs)}<Select
							{...attrs}
							value={person}
							onchange={(e: Event) => {
								person = (e.currentTarget as HTMLSelectElement).value;
								year = '';
							}}
						>
							<option value="">
								{copy.activity.choose}
							</option>{#each roster.data ?? [] as row (row.userId)}<option value={row.userId}>
									{row.displayName}
								</option>{/each}
						</Select>{/snippet}
				</Field>{/if}
		{/if}
	</div>
	{#if period === 'overall' && sample && subject !== ''}
		<div
			class="flex flex-wrap items-center gap-x-3 gap-y-1"
			role="group"
			aria-label={copy.activity.year}
		>
			<Button
				size="icon"
				aria-label={copy.activity.previousYear}
				disabled={visibleYear <= firstYear}
				onclick={() => moveYear(-1)}
			>
				<ChevronLeft />
			</Button>
			<strong>{visibleYear} UTC</strong>
			<Button
				size="icon"
				aria-label={copy.activity.nextYear}
				disabled={visibleYear >= lastYear}
				onclick={() => moveYear(1)}
			>
				<ChevronRight />
			</Button>
			{#if view === 'calendar'}
				{#if earliestYear}<span class="text-sm text-lb-muted">
						{copy.activity.earliest(earliest ?? '')}
					</span>{/if}
				<span class="text-sm text-lb-muted sm:ml-auto">
					{copy.leaderboard.periods.overall} · {allTimeTotal === null
						? latest.isPending
							? copy.loading
							: copy.activity.noTotal
						: copy.activity.confirmedItems(allTimeTotal)}
				</span>
				{#if latest.isError}<Button onclick={() => latest.refetch()}>{copy.retry}</Button>{/if}
			{/if}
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
		{#if who === 'person' && roster.isError}<p role="alert">{copy.activity.unavailableRoster}</p>
			<Button variant="secondary" onclick={() => roster.refetch()}>Retry</Button>
		{:else if who === 'person' && roster.isPending}<p role="status">{copy.loading}</p>
		{:else if who === 'person' && roster.data === null}<p>{copy.activity.unavailableRoster}</p>
		{:else if who === 'person' && !roster.data?.length}<p>{copy.activity.noContributors}</p>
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
			{#if entriesInRange.length}
				{#key JSON.stringify([subject, span.start, span.end])}
					<ActivityCalendar entries={entriesInRange} start={span.start} end={span.end} />
				{/key}
			{/if}
		{:else}
			<p class="text-sm text-lb-muted" role="status">{copy.loading}</p>
		{/if}
	{/if}
</div>

<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi } from '#lib/app-context.js';
	import { unwrap } from '#lib/api/errors.js';
	import type { RankingMetric, StatisticsPeriod } from '#lib/api/contract.js';
	import {
		calendarDays,
		historyValue,
		historyStepAt,
		readRoster,
		stairs,
		type HistoryMetric,
		type Series
	} from '#lib/stats/history.js';
	import { addDays } from '#lib/stats/activity.js';
	import { acceptanceShare } from '#lib/stats/ranking.js';
	import { statsKey, rolloverInterval } from '#lib/stats/queries.js';
	import { Field, Select } from '#lib/components/ui/field/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { formatCount, stats as copy } from '#lib/strings/en.js';
	let {
		datasetId,
		userId,
		period,
		start,
		end,
		serverDay,
		grantKey,
		rankingMetric = $bindable<RankingMetric>('score')
	}: {
		datasetId: string | null;
		userId: string;
		period: StatisticsPeriod;
		start: string;
		end: string;
		serverDay: string;
		grantKey: string;
		rankingMetric?: RankingMetric;
	} = $props();
	const api = useApi();
	const metrics: HistoryMetric[] = ['score', 'labeled', 'reviewed', 'acceptance'];
	const metric = $derived(rankingMetric === 'streak' ? 'score' : rankingMetric);
	let search = $state(''),
		selection = $state<string[] | null>(null),
		date = $state('');
	const roster = createQuery(() => ({
		queryKey: statsKey(userId, datasetId, 'roster', grantKey, serverDay, metric, period),
		queryFn: ({ signal }) => readRoster(api.stats, datasetId, metric, period, serverDay, signal),
		gcTime: 0,
		refetchInterval: rolloverInterval()
	}));
	const allPeople = createQuery(() => ({
		queryKey: statsKey(userId, datasetId, 'roster', grantKey, serverDay, 'labeled', 'overall'),
		queryFn: ({ signal }) =>
			readRoster(api.stats, datasetId, 'labeled', 'overall', serverDay, signal),
		gcTime: 0,
		refetchInterval: rolloverInterval()
	}));
	const ranked = $derived(roster.isSuccess ? (roster.data ?? []) : []);
	const people = $derived.by(() => {
		if (!roster.isSuccess || !allPeople.isSuccess) return [];
		const currentIds = new Set(ranked.map((p) => p.userId));
		return [...ranked, ...(allPeople.data ?? []).filter((p) => !currentIds.has(p.userId))];
	});
	const selected = $derived(
		selection === null ? ranked.slice(0, 3) : people.filter((p) => selection?.includes(p.userId))
	);

	const ids = $derived(selected.map((p) => p.userId));
	function toggle(id: string) {
		selection = ids.includes(id) ? ids.filter((k) => k !== id) : [...ids, id];
	}
	const result = createQuery(() => ({
		queryKey: statsKey(
			userId,
			datasetId,
			'peer-history',
			grantKey,
			start,
			end,
			serverDay,
			metric,
			ids
		),
		enabled: !!ids.length,
		gcTime: 0,
		refetchInterval: rolloverInterval(),
		queryFn: async ({ signal }) => {
			const subjects = [...ids];
			const requestedDay = serverDay;
			const requestedMetric = metric;
			const query = { datasetId, start, end };
			const series: Series[] = [];
			for (let i = 0; i < subjects.length; i += 4) {
				signal.throwIfAborted();
				const batch = await Promise.all(
					subjects.slice(i, i + 4).map(async (id) => {
						const sample = unwrap(await api.stats.chart({ ...query, userId: id }, signal));
						if (
							sample.scope !== (query.datasetId ?? 'across accessible datasets') ||
							sample.serverDay !== requestedDay ||
							!sample.data.series ||
							(requestedMetric === 'score' && sample.scoringStatus !== 'supported')
						)
							throw new Error('History unavailable');
						return {
							...sample.data.series,
							days: calendarDays(sample.data.series, query.start, query.end)
						};
					})
				);
				series.push(...batch);
			}
			return series;
		}
	}));
	const series = $derived(result.isSuccess ? result.data : []);
	const lines = $derived(
		series.map((s) => [
			historyValue(metric, s.opening, s.openingDisplayedScore),
			...s.days.map((d) => historyValue(metric, d.cumulative, d.displayedScore))
		])
	);
	const bounds = $derived.by(() => {
		let low = 0,
			high = metric === 'acceptance' ? 100 : 1;
		for (const line of lines)
			for (const y of line)
				if (y !== null) {
					low = Math.min(low, y);
					high = Math.max(high, y);
				}
		return { low, high };
	});
	const openingDay = $derived(addDays(start, -1));
	const selectedDay = $derived(date >= openingDay && date <= end ? date : end);
	const queryText = $derived(search.trim().toLocaleLowerCase());
	function exact(s: Series) {
		const day = s.days.find((d) => d.daily.day === selectedDay);
		const opening = selectedDay === openingDay;
		const counts = opening ? s.opening : day?.cumulative;
		if (!counts) return 'Unavailable';
		const decisions = counts.accepted + counts.rejected;
		if (metric === 'acceptance')
			return (
				(acceptanceShare(counts.accepted, decisions) ?? 'Unrated') +
				' (' +
				counts.accepted +
				' of ' +
				decisions +
				')'
			);
		const value = historyValue(
			metric,
			counts,
			opening ? s.openingDisplayedScore : day?.displayedScore
		);
		return value === null ? 'Unavailable' : formatCount(value);
	}
	const colors = [
		'var(--lb-signal)',
		'var(--lb-done-0)',
		'var(--lb-state-warning)',
		'var(--lb-state-danger)',
		'var(--lb-done-1)'
	];
</script>

<section class="grid min-w-0 gap-4" aria-labelledby="peer-history">
	<h3 id="peer-history" class="text-lg font-bold">Contributor history</h3>
	<Field label="History metric" class="max-w-60">
		{#snippet control(attrs)}<Select
				{...attrs}
				value={metric}
				onchange={(e: Event) => {
					rankingMetric = (e.currentTarget as HTMLSelectElement).value as HistoryMetric;
					selection = null;
					search = '';
				}}
			>
				{#each metrics as m (m)}<option value={m}>{copy.leaderboard.metrics[m]}</option>{/each}
			</Select>{/snippet}
	</Field>
	{#if roster.isError || allPeople.isError}<p role="alert">Contributor ranking unavailable.</p>
		<Button
			variant="secondary"
			onclick={() => {
				void roster.refetch();
				void allPeople.refetch();
			}}
		>
			Retry
		</Button>
	{:else if roster.isPending || allPeople.isPending}<p role="status">{copy.loading}</p>
	{:else if roster.data === null || allPeople.data === null}<p>
			History ranking unavailable for this metric.
		</p>
	{:else if !people.length}<p>No contributors in this period.</p>
	{:else}
		<details class="rounded-panel border border-lb-rule p-3">
			<summary class="cursor-pointer font-semibold">
				Compare contributors ({selected.length} selected)
			</summary>
			<label class="mt-3 grid gap-1">
				Find a contributor<input
					type="search"
					bind:value={search}
					class="min-h-11 rounded-control border border-lb-rule bg-lb-raised px-3"
				/>
			</label>
			<div class="flex flex-wrap gap-2 py-2">
				<Button variant="quiet" onclick={() => (selection = people.map((p) => p.userId))}>
					Select all {people.length}
				</Button><Button variant="quiet" onclick={() => (selection = [])}>Clear selection</Button>
			</div>
			<div class="grid max-h-52 overflow-y-auto sm:grid-cols-2">
				{#each people.filter((p) => p.displayName
						.toLocaleLowerCase()
						.includes(queryText)) as p (p.userId)}<label class="flex min-h-11 items-center gap-2">
						<input
							type="checkbox"
							checked={ids.includes(p.userId)}
							onchange={() => toggle(p.userId)}
						/>{p.displayName}
					</label>{:else}<p>No matching contributors.</p>{/each}
			</div>
		</details>
		{#if !ids.length}<p>Select a contributor to see their history.</p>
		{:else if result.isError}<p role="alert">Contributor history unavailable.</p>
			<Button variant="secondary" onclick={() => result.refetch()}>Retry</Button>
		{:else if !series.length}<p role="status">Loading contributor history…</p>
		{:else}
			<p class="text-sm text-lb-muted">
				Cumulative {(copy.leaderboard.metrics[metric] ?? metric).toLowerCase()} · {start} through {end}
				(UTC). Lines start at the balance before this range.
			</p>
			<div class="grid grid-cols-[auto_1fr] gap-x-2">
				<div
					class="flex flex-col justify-between pt-1 pb-3 font-mono text-xs text-lb-muted"
					aria-hidden="true"
				>
					<span>{formatCount(bounds.high)}{metric === 'acceptance' ? '%' : ''}</span><span>
						{formatCount(bounds.low)}{metric === 'acceptance' ? '%' : ''}
					</span>
				</div>
				<div
					role="presentation"
					onpointermove={(e) => {
						const box = e.currentTarget.getBoundingClientRect();
						const days = series[0]?.days ?? [];
						const step = historyStepAt((e.clientX - box.left) / box.width, days.length + 1);
						date = step === 0 ? openingDay : (days[step - 1]?.daily.day ?? end);
					}}
				>
					<svg
						viewBox="0 0 600 120"
						preserveAspectRatio="none"
						class="block h-40 w-full outline outline-lb-rule"
						role="img"
						aria-label="Cumulative contributor histories. Choose a day below for exact values."
					>
						{#each lines as line, i (ids[i])}<path
								d={stairs(line, bounds.high, bounds.low)}
								stroke={colors[i % colors.length]}
								fill="none"
								stroke-width="2"
								vector-effect="non-scaling-stroke"
								stroke-dasharray={i % 3 === 0 ? undefined : i % 3 === 1 ? '7 3' : '2 2'}
							/>{/each}
					</svg>
				</div>
				<div></div>
				<div class="flex justify-between font-mono text-xs text-lb-muted">
					<span>Opening</span><span>{end}</span>
				</div>
			</div>
			<label class="flex flex-wrap items-center gap-2 font-semibold">
				History day (UTC)<input
					type="date"
					min={openingDay}
					max={end}
					value={selectedDay}
					onchange={(e) => (date = e.currentTarget.value)}
					class="min-h-11 rounded-control border border-lb-rule bg-lb-raised px-2"
				/>
			</label>
			{#if selectedDay === openingDay}<p class="text-sm text-lb-muted">
					Opening balance before {start} UTC
				</p>{/if}
			<ol aria-label="Contributor values on selected day" class="grid gap-1">
				{#each series as s, i (ids[i])}<li class="flex items-center gap-2">
						<span class="border-l-4 px-2 font-mono" style:border-color={colors[i % colors.length]}>
							{i + 1}
						</span>
						{selected[i]?.displayName} <strong class="ml-auto tabular-nums">{exact(s)}</strong>
					</li>{/each}
			</ol>
		{/if}{/if}
</section>

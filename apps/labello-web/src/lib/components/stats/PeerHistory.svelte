<script lang="ts">
	import DayPicker from './DayPicker.svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi } from '#lib/app-context.js';
	import { onDestroy } from 'svelte';
	import type { RankingMetric, StatisticsPeriod } from '#lib/api/contract.js';
	import {
		ContributorHistoryReader,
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
	const charts = new ContributorHistoryReader(api.stats);
	onDestroy(() => charts.cancel());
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
		queryFn: ({ signal }) =>
			charts.read([...ids], { datasetId, start, end }, serverDay, metric, signal)
	}));
	const series = $derived(result.isSuccess ? result.data : []);
	const lines = $derived(
		series.map((s) => [
			historyValue(metric, s.opening, s.openingDisplayedScore),
			...s.days.map((d) => historyValue(metric, d.cumulative, d.displayedScore))
		])
	);
	const bounds = $derived.by(() => {
		let low = Infinity,
			high = -Infinity;
		for (const line of lines)
			for (const y of line)
				if (y !== null) {
					low = Math.min(low, y);
					high = Math.max(high, y);
				}
		if (!Number.isFinite(low)) return { low: 0, high: metric === 'acceptance' ? 100 : 1 };
		low = Math.floor(low);
		high = Math.ceil(high);
		if (low === high) {
			if (low > 0) low--;
			else high++;
		}
		return { low, high };
	});
	function dash(i: number) {
		return i % 3 === 0 ? undefined : i % 3 === 1 ? '7 3' : '2 2';
	}
	const openingDay = $derived(addDays(start, -1));
	const selectedDay = $derived(date >= openingDay && date <= end ? date : end);
	const cursor = $derived.by(() => {
		const days = series[0]?.days ?? [];
		// The opening balance occupies the first interval, before the daily samples.
		const step = days.findIndex((d) => d.daily.day === selectedDay) + 1;
		return (step + 0.5) / (days.length + 1);
	});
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
				copy.leaderboard.decisions(counts.accepted, decisions) +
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

<section class="grid min-w-0 grid-cols-1 gap-4" aria-labelledby="peer-history">
	<h3 id="peer-history" class="sr-only">{copy.activity.history}</h3>
	<Field label="History metric" class="w-full sm:max-w-60">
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
		<details class="min-w-0 rounded-control border border-lb-rule px-3">
			<summary class="min-h-11 cursor-pointer content-center font-semibold">
				Compare contributors ({selected.length} selected)
			</summary>
			<label class="mt-3 grid gap-1">
				Find a contributor<input
					type="search"
					bind:value={search}
					class="min-h-11 min-w-0 rounded-control border border-lb-edge bg-lb-raised px-3"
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
				{copy.activity.cumulative(copy.leaderboard.metrics[metric] ?? metric)} · {start} – {end} UTC
			</p>
			<div class="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2">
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
					class="relative cursor-crosshair"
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
								stroke-dasharray={dash(i)}
							/>{/each}
					</svg>
					<span
						aria-hidden="true"
						class="pointer-events-none absolute inset-y-0 border-l border-dashed border-lb-ink"
						style:left={cursor * 100 + '%'}
					></span>
				</div>
				<div></div>
				<div class="flex justify-between font-mono text-xs text-lb-muted">
					<span>Opening</span><span>{end}</span>
				</div>
			</div>
			<DayPicker
				label={copy.activity.historyDay}
				start={openingDay}
				{end}
				bind:day={() => selectedDay, (next) => (date = next)}
			/>
			{#if selectedDay === openingDay}<p class="text-sm text-lb-muted">
					Opening balance before {start} UTC
				</p>{/if}
			<ol aria-label="Contributor values on selected day" class="grid divide-y divide-lb-rule">
				{#each series as s, i (ids[i])}<li class="flex items-center gap-2 py-2">
						<svg width="32" height="12" aria-hidden="true" class="shrink-0">
							<path
								d="M0 6H32"
								stroke={colors[i % colors.length]}
								stroke-width="3"
								stroke-dasharray={dash(i)}
							/>
						</svg>
						<span>{selected[i]?.displayName}</span>
						<strong class="ml-auto text-right tabular-nums">{exact(s)}</strong>
					</li>{/each}
			</ol>
		{/if}{/if}
</section>

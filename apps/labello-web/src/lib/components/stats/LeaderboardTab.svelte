<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import type { RankingMetric, StatisticsPeriod, StatisticsRanking } from '#lib/api/contract.js';
	import { unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { rolloverInterval, statsKey } from '#lib/stats/queries.js';
	import { acceptanceShare, exactPoints, metrics, periods } from '#lib/stats/ranking.js';
	import { formatCount, stats as copy } from '#lib/strings/en.js';
	import { Field, Select } from '#lib/components/ui/field/index.js';
	import { DataTable, type Column } from '#lib/components/ui/table/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import Notice from '#lib/components/data/Notice.svelte';

	/**
	 * Ranks come from the server's exact values (decision 11): a podium of three
	 * plus "and N tied", then paged rows with exact rank, value and unit.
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
	const limit = 25;

	let pageIndex = $state(0);

	const ranking = createQuery(() => ({
		queryKey: statsKey(account.userId, datasetId, 'rankings', grantKey, metric, period, pageIndex),
		queryFn: async ({ signal }) =>
			unwrap(
				await api.stats.rankings(
					{
						datasetId,
						metric,
						period,
						offset: pageIndex * limit,
						limit
					},
					signal
				)
			),
		enabled: !!account.userId,
		gcTime: 0,
		refetchInterval: rolloverInterval()
	}));

	type Person = NonNullable<StatisticsRanking['data']>['rows'][number];
	const data = $derived(ranking.data?.data ?? null);
	const unsupported = $derived(
		metric === 'score' && ranking.data?.scoringStatus === 'unsupportedScoringVersion'
	);

	function value(person: Person): string {
		switch (metric) {
			case 'score':
				return person.displayedScore != null ? formatCount(person.displayedScore) : '—';
			case 'acceptance':
				return acceptanceShare(person.numerator, person.denominator) ?? copy.leaderboard.unranked;
			default:
				return formatCount(person.numerator);
		}
	}
	function exact(person: Person): string {
		switch (metric) {
			case 'score':
				return `${exactPoints(person.numerator)} ${copy.leaderboard.units.score}`;
			case 'acceptance':
				return `${formatCount(person.numerator)} of ${formatCount(person.denominator)}`;
			default:
				return `${formatCount(person.numerator)} ${copy.leaderboard.units[metric]}`;
		}
	}
	const me = $derived(account.userId);
	const columns = $derived<Column<Person>[]>([
		{
			key: 'rank',
			label: copy.leaderboard.columns.rank,
			value: (row: Person) => (row.rank == null ? copy.leaderboard.unranked : row.rank),
			align: 'end'
		},
		{
			key: 'name',
			label: copy.leaderboard.columns.name,
			value: (row: Person) =>
				row.userId === me ? `${row.displayName} (${copy.leaderboard.you})` : row.displayName
		},
		{ key: 'value', label: copy.leaderboard.metrics[metric] ?? metric, value, align: 'end' },
		{ key: 'exact', label: copy.leaderboard.columns.exact, value: exact, align: 'end', mono: true }
	]);
	const first = $derived(pageIndex * limit + 1);
	const last = $derived(pageIndex * limit + (data?.rows.length ?? 0));
</script>

<div class="flex flex-col gap-6" data-testid="leaderboard-tab">
	<div class="flex flex-wrap items-end gap-4">
		<Field label={copy.leaderboard.metric} class="w-48">
			{#snippet control(attrs)}
				<Select
					{...attrs}
					value={metric}
					onchange={(event: Event) => {
						metric = (event.currentTarget as HTMLSelectElement).value as RankingMetric;
						pageIndex = 0;
					}}
				>
					{#each metrics as option (option)}
						<option value={option}>{copy.leaderboard.metrics[option]}</option>
					{/each}
				</Select>
			{/snippet}
		</Field>
		<Field label={copy.leaderboard.period} class="w-48">
			{#snippet control(attrs)}
				<Select
					{...attrs}
					value={period}
					onchange={(event: Event) => {
						period = (event.currentTarget as HTMLSelectElement).value as StatisticsPeriod;
						pageIndex = 0;
					}}
				>
					{#each periods as option (option)}
						<option value={option}>{copy.leaderboard.periods[option]}</option>
					{/each}
				</Select>
			{/snippet}
		</Field>
	</div>
	<p class="max-w-[60ch] text-sm text-lb-muted">
		{copy.leaderboard.unitNote[metric]}
		{#if ranking.data}· {copy.serverDay(ranking.data.serverDay)} · {copy.sampled(
				ranking.data.sampledAt
			)}{/if}
	</p>

	{#if unsupported}
		<Notice state="warning" level={3} {...copy.leaderboard.unsupported} />
	{:else if ranking.isError}
		<Notice state="danger" level={3} urgent {...copy.failed}>
			{#snippet actions()}
				<Button variant="secondary" onclick={() => ranking.refetch()}>{copy.retry}</Button>
			{/snippet}
		</Notice>
	{:else if data && data.total === 0}
		<Notice state="pending" level={3} {...copy.leaderboard.empty} />
	{:else if data}
		{#if data.podium.length}
			<section aria-labelledby="podium-title" class="flex flex-col gap-3">
				<h3 id="podium-title" class="text-lg font-bold">{copy.leaderboard.podium}</h3>
				<ol class="grid gap-3 sm:grid-cols-3" data-testid="podium">
					{#each data.podium as person (person.userId)}
						<li class="flex flex-col gap-1 rounded-panel border border-lb-rule bg-lb-raised p-4">
							<span class="text-sm text-lb-muted">
								{copy.leaderboard.place(person.rank ?? 0)}{#if person.userId === me}
									· {copy.leaderboard.you}{/if}
							</span>
							<span class="truncate text-lg font-bold">{person.displayName}</span>
							<span class="text-2xl font-bold tabular-nums">{value(person)}</span>
							<details class="text-sm text-lb-muted">
								<summary class="flex h-11 cursor-pointer items-center">
									{copy.leaderboard.exact}
								</summary>
								<span class="font-mono tabular-nums">{exact(person)}</span>
							</details>
						</li>
					{/each}
				</ol>
				{#if data.additionalTied > 0}
					<p
						class="text-sm font-semibold"
						aria-label={copy.leaderboard.tiedLabel(data.additionalTied)}
					>
						{copy.leaderboard.tied(data.additionalTied)}
					</p>
				{/if}
			</section>
		{/if}
		<DataTable
			caption={copy.leaderboard.caption}
			{columns}
			rows={data.rows}
			rowKey={(row: Person) => row.userId}
		/>
		{#if metric === 'acceptance'}
			<p class="text-sm text-lb-muted">{copy.leaderboard.unrankedNote}</p>
		{/if}
		<div class="flex flex-wrap items-center gap-3">
			<p class="text-sm" role="status">{copy.leaderboard.page(first, last, data.total)}</p>
			<Button variant="secondary" disabled={pageIndex === 0} onclick={() => (pageIndex -= 1)}>
				{copy.leaderboard.previous}
			</Button>
			<Button variant="secondary" disabled={last >= data.total} onclick={() => (pageIndex += 1)}>
				{copy.leaderboard.next}
			</Button>
		</div>
	{:else}
		<p class="text-sm text-lb-muted" role="status">{copy.loading}</p>
	{/if}
</div>

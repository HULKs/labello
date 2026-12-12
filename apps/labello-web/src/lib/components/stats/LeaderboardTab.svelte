<script lang="ts">
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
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
	function exact(person: Person) {
		if (metric === 'score') return exactPoints(person.numerator) + ' ' + copy.leaderboard.points;
		return copy.leaderboard.decisions(person.numerator, person.denominator);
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
		{
			key: 'value',
			label: copy.leaderboard.metrics[metric] ?? metric,
			value,
			cell: amount,
			align: 'end'
		},
		...(metric === 'score' || metric === 'acceptance'
			? [
					{
						key: 'exact',
						label: metric === 'score' ? copy.leaderboard.exact : copy.leaderboard.accepted,
						value: exact,
						align: 'end' as const
					}
				]
			: [])
	]);
	const first = $derived(pageIndex * limit + 1);
	const last = $derived(pageIndex * limit + (data?.rows.length ?? 0));
</script>

{#snippet amount(person: Person)}
	{#if metric === 'labeled' || metric === 'reviewed'}
		<strong>{copy.activity.confirmedItems(person.numerator)}</strong>
	{:else if metric === 'streak'}<strong>{copy.leaderboard.streakDays(person.numerator)}</strong>
	{:else}<strong>{value(person)}</strong>{/if}
{/snippet}
<div class="flex flex-col gap-4" data-testid="leaderboard-tab">
	<div
		class="grid grid-cols-2 items-end gap-2 max-[23rem]:grid-cols-1 sm:grid-cols-[12rem_12rem_1fr] sm:gap-4"
	>
		<Field label={copy.leaderboard.metric}>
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
		<Field label={copy.leaderboard.period}>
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
		{#if ranking.data}<p class="col-span-full text-sm text-lb-muted sm:col-span-1 sm:text-right">
				{copy.serverDay(ranking.data.serverDay)}<br />
				{copy.sampled(ranking.data.sampledAt)}
			</p>{/if}
	</div>
	{#if data?.total}<p class="text-sm text-lb-muted">{copy.leaderboard.unitNote[metric]}</p>{/if}
	{#if unsupported}
		<Notice state="warning" level={3} {...copy.leaderboard.unsupported} />
	{:else if ranking.isError || (ranking.isSuccess && !data)}
		<Notice state="danger" level={3} urgent {...copy.failed}>
			{#snippet actions()}
				<Button variant="secondary" onclick={() => ranking.refetch()}>{copy.retry}</Button>
			{/snippet}
		</Notice>
	{:else if data && data.total === 0}
		<Notice state="pending" level={3} {...copy.leaderboard.empty} />
	{:else if data}
		{#if data.podium.length}
			<section aria-labelledby="podium-title" class="grid gap-2">
				<h3 id="podium-title" class="sr-only">{copy.leaderboard.podium}</h3>
				<ol
					class="grid divide-y divide-lb-rule rounded-panel bg-lb-raised sm:auto-cols-fr sm:grid-flow-col sm:divide-x sm:divide-y-0"
					data-testid="podium"
				>
					{#each data.podium as person (person.userId)}
						<li
							class="grid min-w-0 grid-cols-[1fr_auto] items-center gap-x-3 px-4 py-2 sm:flex sm:flex-col sm:items-start sm:py-3"
						>
							<span class="text-sm font-bold text-lb-signal">
								{copy.leaderboard.place(person.rank ?? 0)}{#if person.userId === me}
									· {copy.leaderboard.you}{/if}
							</span>
							<span class="col-start-1 font-semibold sm:text-lg">{person.displayName}</span>
							<span class="col-start-2 row-start-1 row-end-3 text-xl font-bold sm:mt-1 sm:text-2xl">
								{metric === 'streak'
									? copy.leaderboard.streakDays(person.numerator)
									: value(person)}
							</span>
							{#if metric === 'score'}
								<details class="col-span-full text-sm text-lb-muted">
									<summary class="min-h-11 cursor-pointer content-center font-semibold">
										{copy.leaderboard.exact}
									</summary>
									<span>{exact(person)}</span>
								</details>
							{:else if metric === 'acceptance'}
								<span class="col-span-full text-sm text-lb-muted">
									{exact(person)}
									{copy.leaderboard.accepted.toLowerCase()}
								</span>
							{/if}
						</li>
					{/each}
				</ol>
				{#if data.additionalTied > 0}
					<p
						class="text-right text-sm font-semibold"
						aria-label={copy.leaderboard.tiedLabel(data.additionalTied)}
					>
						{copy.leaderboard.tied(data.additionalTied)}
					</p>
				{/if}
			</section>
		{/if}
		<section>
			<div class="flex flex-wrap items-center gap-2">
				<h3 class="mr-auto text-lg font-bold">{copy.leaderboard.caption}</h3>
				<p class="text-sm text-lb-muted" role="status">
					{copy.leaderboard.page(first, last, data.total)}
				</p>
				{#if data.total > limit || pageIndex > 0}
					<Button
						size="icon"
						aria-label={copy.leaderboard.previous}
						disabled={pageIndex === 0}
						onclick={() => (pageIndex -= 1)}
					>
						<ChevronLeft />
					</Button>
					<Button
						size="icon"
						aria-label={copy.leaderboard.next}
						disabled={last >= data.total}
						onclick={() => (pageIndex += 1)}
					>
						<ChevronRight />
					</Button>
				{/if}
			</div>
			<DataTable
				hideCaption
				caption={copy.leaderboard.caption}
				{columns}
				rows={data.rows}
				rowKey={(row: Person) => row.userId}
			/>
			{#if metric === 'acceptance'}
				<p class="text-sm text-lb-muted">{copy.leaderboard.unrankedNote}</p>
			{/if}
		</section>
	{:else}
		<p class="text-sm text-lb-muted" role="status">{copy.loading}</p>
	{/if}
</div>

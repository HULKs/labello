<script lang="ts">
	import type { StatisticsLinks } from '#lib/navigation/overlays.js';
	import type { RankingMetric, StatisticsPeriod } from '#lib/api/contract.js';
	import { Tabs } from 'bits-ui';
	import { useShell } from '#lib/app-context.js';
	import { stats as copy } from '#lib/strings/en.js';
	import ActivityTab from './ActivityTab.svelte';
	import AllProgress from './AllProgress.svelte';
	import LeaderboardTab from './LeaderboardTab.svelte';
	import ProgressTab from './ProgressTab.svelte';

	/**
	 * The Statistics overlay's content: Progress, Leaderboard and Activity for
	 * one dataset or across every accessible dataset. The scope is the overlay's
	 * URL state, so changing it replaces the history entry.
	 */
	let { datasetId, links }: { datasetId: string | null; links: StatisticsLinks } = $props();

	const shell = useShell();
	let metric = $state<RankingMetric>('score');
	const grants = $derived(shell.catalog?.map((d) => d.datasetId).sort());
	const access = $derived(
		shell.catalogState === 'success' &&
			!!grants &&
			(datasetId === null || grants.includes(datasetId))
	);
	const grantKey = $derived(datasetId ?? JSON.stringify(grants));
	let period = $state<StatisticsPeriod>('overall');
	const owner = $derived(
		shell.session?.kind === 'signedIn' ? shell.session.info.account.userId : ''
	);
	let tab = $state<'progress' | 'leaderboard' | 'activity'>('progress');

	const tabClass =
		'inline-flex min-h-11 flex-1 items-center justify-center border-b-2 border-transparent px-1 text-sm focus-inset sm:flex-none sm:px-4 sm:text-base font-semibold text-lb-muted hover:text-lb-ink data-[state=active]:border-lb-signal data-[state=active]:text-lb-ink';
</script>

<div class="min-w-0 wrap-anywhere tabular-nums [&_th]:wrap-normal" data-testid="statistics">
	<Tabs.Root bind:value={tab} class="flex flex-col gap-4">
		<Tabs.List aria-label={copy.views} class="flex border-b border-lb-rule">
			<Tabs.Trigger value="progress" class={tabClass}>{copy.tabs.progress}</Tabs.Trigger>
			<Tabs.Trigger value="leaderboard" class={tabClass}>{copy.tabs.leaderboard}</Tabs.Trigger>
			<Tabs.Trigger value="activity" class={tabClass}>{copy.tabs.activity}</Tabs.Trigger>
		</Tabs.List>
		<Tabs.Content value="progress">
			{#if tab === 'progress' && access}
				{#key JSON.stringify([owner, datasetId, grantKey])}
					{#if datasetId !== null}
						<ProgressTab {datasetId} />
					{:else}
						<AllProgress {links} {grantKey} />
					{/if}
				{/key}
			{:else if tab === 'progress'}
				<p role="status">{shell.catalogState === 'pending' ? copy.loading : copy.unavailable}</p>
			{/if}
		</Tabs.Content>
		<Tabs.Content value="leaderboard">
			{#if tab === 'leaderboard' && access}
				{#key JSON.stringify([owner, datasetId, grantKey])}<LeaderboardTab
						{datasetId}
						{grantKey}
						bind:metric
						bind:period
					/>{/key}
			{:else if tab === 'leaderboard'}<p role="status">
					{shell.catalogState === 'pending' ? copy.loading : copy.unavailable}
				</p>{/if}
		</Tabs.Content>
		<Tabs.Content value="activity">
			{#if tab === 'activity' && access}
				{#key JSON.stringify([owner, datasetId, grantKey])}<ActivityTab
						{datasetId}
						{grantKey}
						bind:metric
						bind:period
					/>{/key}
			{:else if tab === 'activity'}<p role="status">
					{shell.catalogState === 'pending' ? copy.loading : copy.unavailable}
				</p>{/if}
		</Tabs.Content>
	</Tabs.Root>
</div>

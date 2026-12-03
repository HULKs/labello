<script lang="ts">
	import type { RankingMetric, StatisticsPeriod } from '#lib/api/contract.js';
	import { Tabs } from 'bits-ui';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { useShell } from '#lib/app-context.js';
	import { allDatasets, withOverlay } from '#lib/navigation/overlays.js';
	import { stats as copy } from '#lib/strings/en.js';
	import { Field, Select } from '#lib/components/ui/field/index.js';
	import ActivityTab from './ActivityTab.svelte';
	import AllProgress from './AllProgress.svelte';
	import LeaderboardTab from './LeaderboardTab.svelte';
	import ProgressTab from './ProgressTab.svelte';

	/**
	 * The Statistics overlay's content: Progress, Leaderboard and Activity for
	 * one dataset or across every accessible dataset. The scope is the overlay's
	 * URL state, so changing it replaces the history entry.
	 */
	let { scope }: { scope: string } = $props();

	const shell = useShell();
	const datasetId = $derived(scope === allDatasets ? null : scope);
	let metric = $state<RankingMetric>('score');
	const grants = $derived(shell.catalog?.map((d) => d.datasetId).sort());
	const access = $derived(
		shell.catalogState === 'success' && !!grants && (!datasetId || grants.includes(datasetId))
	);
	const grantKey = $derived(datasetId ?? JSON.stringify(grants));
	let period = $state<StatisticsPeriod>('overall');
	const owner = $derived(
		shell.session?.kind === 'signedIn' ? shell.session.info.account.userId : ''
	);
	let tab = $state<'progress' | 'leaderboard' | 'activity'>('progress');

	function scopeHref(next: string): string {
		const url = withOverlay(new URL(page.url.href), { kind: 'stats', scope: next });
		return `${url.pathname}${url.search}`;
	}
	function changeScope(next: string) {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same route, overlay query only
		void goto(scopeHref(next), { replace: true, reset: false });
	}

	const tabClass =
		'inline-flex h-11 items-center border-b-2 border-transparent px-3 text-base font-semibold text-lb-muted hover:text-lb-ink data-[state=active]:border-lb-signal data-[state=active]:text-lb-ink';
</script>

<div class="flex flex-col gap-6" data-testid="statistics">
	<Field label={copy.scope} class="w-full max-w-[22rem]">
		{#snippet control(attrs)}
			<Select
				{...attrs}
				value={scope}
				onchange={(event: Event) => changeScope((event.currentTarget as HTMLSelectElement).value)}
			>
				<option value={allDatasets}>{copy.allDatasets}</option>
				{#each shell.catalog ?? [] as dataset (dataset.datasetId)}
					<option value={dataset.datasetId}>{dataset.name}</option>
				{/each}
				{#if datasetId && !shell.catalog?.some((dataset) => dataset.datasetId === datasetId)}
					<option value={datasetId}>{datasetId}</option>
				{/if}
			</Select>
		{/snippet}
	</Field>
	<Tabs.Root bind:value={tab} class="flex flex-col gap-6">
		<Tabs.List aria-label={copy.views} class="flex gap-1 overflow-x-auto border-b border-lb-rule">
			<Tabs.Trigger value="progress" class={tabClass}>{copy.tabs.progress}</Tabs.Trigger>
			<Tabs.Trigger value="leaderboard" class={tabClass}>{copy.tabs.leaderboard}</Tabs.Trigger>
			<Tabs.Trigger value="activity" class={tabClass}>{copy.tabs.activity}</Tabs.Trigger>
		</Tabs.List>
		<Tabs.Content value="progress">
			{#key datasetId}
				{#if datasetId}
					<ProgressTab {datasetId} />
				{:else}
					<AllProgress {scopeHref} />
				{/if}
			{/key}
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
					{shell.catalogState === 'pending' ? copy.loading : 'Statistics unavailable.'}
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
					{shell.catalogState === 'pending' ? copy.loading : 'Statistics unavailable.'}
				</p>{/if}
		</Tabs.Content>
	</Tabs.Root>
</div>

<script lang="ts">
	import { resolve } from '$app/paths';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import type { DatasetSummary } from '#lib/api/contract.js';
	import { usePreloadWork } from '#lib/navigation/preload.js';
	import { useShell } from '#lib/app-context.js';
	import { homeDestination, openableDestinations } from '#lib/navigation/access.js';
	import { destinationPath } from '#lib/navigation/paths.js';
	import { recentDataset } from '#lib/navigation/recent.js';
	import { catalog as copy, shell as shellCopy } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { StateGlyph } from '#lib/components/ui/state/index.js';
	import OutcomeNotice from '#lib/components/work/OutcomeNotice.svelte';

	/**
	 * The dataset list (UX-09): what the server says this account can open,
	 * with one action per screen the account's roles reach. The last opened
	 * dataset comes first.
	 */
	const shell = useShell();
	const preload = usePreloadWork();
	const info = $derived(shell.session?.kind === 'signedIn' ? shell.session.info : undefined);
	const userId = $derived(info?.account.userId ?? '');
	const status = $derived(shell.catalogState);
	const recent = $derived(userId ? recentDataset(userId) : undefined);

	const datasets = $derived.by((): DatasetSummary[] => {
		const list = [...(shell.catalog ?? [])];
		list.sort((a, b) => a.name.localeCompare(b.name));
		const index = list.findIndex((dataset) => dataset.datasetId === recent);
		if (index > 0) list.unshift(...list.splice(index, 1));
		return list;
	});

	function retry() {
		shell.refreshCatalog();
	}

	function roleWords(dataset: DatasetSummary): string {
		if (dataset.roles.length === 0) return copy.noRoles;
		return dataset.roles.map((role) => copy.roles[role]).join(', ');
	}
</script>

<svelte:head><title>{copy.title} · Labello</title></svelte:head>

<section
	class="mx-auto flex w-full max-w-[64rem] flex-col gap-8 px-4 py-10 sm:px-6"
	aria-labelledby="datasets-title"
>
	<div class="flex flex-wrap items-end justify-between gap-4">
		<div class="flex max-w-[60ch] flex-col gap-2">
			<h1 id="datasets-title" class="text-3xl font-extrabold tracking-[-0.02em]">{copy.title}</h1>
			<p class="text-lb-muted">{copy.body}</p>
		</div>
		{#if info?.canCreateDatasets}
			<Button href={resolve('/datasets/new')}>
				<PlusIcon class="size-5" strokeWidth={1.75} aria-hidden="true" />
				{copy.newDataset}
			</Button>
		{/if}
	</div>

	{#if status === 'error' && shell.catalog}
		<div class="flex flex-wrap items-center gap-3" role="status">
			<StateGlyph state="warning" />
			<span class="text-sm">{copy.stale}</span>
			<Button size="sm" onclick={retry}>{copy.retry}</Button>
		</div>
	{/if}

	{#if !shell.catalog}
		{#if status === 'error'}
			<OutcomeNotice state="danger" title={copy.failed.title} body={copy.failed.body}>
				{#snippet actions()}<Button onclick={retry}>{copy.retry}</Button>{/snippet}
			</OutcomeNotice>
		{/if}
	{:else if datasets.length === 0}
		<OutcomeNotice
			state="pending"
			title={info?.canCreateDatasets ? copy.emptyCreator.title : copy.empty.title}
			body={info?.canCreateDatasets ? copy.emptyCreator.body : copy.empty.body}
		/>
	{:else}
		<ul class="flex flex-col border-t border-lb-rule" aria-label={copy.title}>
			{#each datasets as dataset (dataset.datasetId)}
				{@const reachable = openableDestinations(dataset.roles)}
				{@const home = homeDestination(dataset.roles)}
				<li
					class="grid gap-x-6 gap-y-3 border-b border-lb-rule py-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
					data-dataset={dataset.datasetId}
				>
					<div class="flex min-w-0 flex-col gap-1">
						<div class="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
							<h2 class="min-w-0 truncate text-xl font-bold" title={dataset.name}>
								{#if home}
									<!-- eslint-disable svelte/no-navigation-without-resolve -- destinationPath() resolves it -->
									<a
										class="rounded-control hover:text-lb-signal"
										href={destinationPath(dataset.datasetId, home)}
										onpointerenter={() => preload(dataset.datasetId, home)}
										onfocus={() => preload(dataset.datasetId, home)}
									>
										{dataset.name}
									</a>
									<!-- eslint-enable svelte/no-navigation-without-resolve -->
								{:else}
									{dataset.name}
								{/if}
							</h2>
							{#if dataset.datasetId === recent}
								<span class="text-sm font-semibold text-lb-signal">{copy.lastOpened}</span>
							{/if}
						</div>
						<p class="flex flex-wrap gap-x-4 gap-y-1 text-sm text-lb-muted">
							<span class="font-mono">{dataset.datasetId}</span>
							<span>{copy.images(dataset.totalImages)}</span>
							<span><span class="sr-only">{copy.rolesLabel}: </span>{roleWords(dataset)}</span>
						</p>
					</div>
					{#if reachable.length}
						<nav
							class="flex flex-wrap gap-2 sm:justify-end"
							aria-label={copy.actionsFor(dataset.name)}
						>
							{#each reachable as destination, index (destination)}
								<Button
									size="sm"
									variant={dataset.datasetId === recent && index === 0 ? 'primary' : 'secondary'}
									href={destinationPath(dataset.datasetId, destination)}
									onpointerenter={() => preload(dataset.datasetId, destination)}
									onfocus={() => preload(dataset.datasetId, destination)}
								>
									{shellCopy.destination[destination]}
								</Button>
							{/each}
							<Button
								size="sm"
								variant="quiet"
								class="text-lb-muted"
								aria-label={copy.statisticsFor(dataset.name)}
								onclick={(event: MouseEvent) =>
									shell.openOverlay(
										{ kind: 'stats', scope: dataset.datasetId },
										event.currentTarget as HTMLElement
									)}
							>
								{shellCopy.statistics}
							</Button>
						</nav>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</section>

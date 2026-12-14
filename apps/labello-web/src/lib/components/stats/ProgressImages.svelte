<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { destinationPath } from '#lib/navigation/paths.js';
	import type { DatasetView } from '#lib/data/dataset.svelte.js';
	import { useApi } from '#lib/app-context.js';
	import { statsQuery } from '#lib/stats/queries.js';
	import { failureOf, rejectedWith, unwrap } from '#lib/api/errors.js';
	import type { RevisionQuery } from '#lib/api/resources.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { stats } from '#lib/strings/en.js';
	import { RampSwatch } from '#lib/components/ui/touchline/index.js';
	const copy = stats.progress;
	let { dataset }: { dataset: DatasetView } = $props();
	const api = useApi();
	let restart = $state(0);
	let cursor = $state<RevisionQuery>({});
	const page = createQuery(() => ({
		...statsQuery(dataset.userId, dataset.id, ['images', restart, cursor], async (signal) =>
			unwrap(await api.stats.images(dataset.id, cursor, signal))
		),
		retry: false,
		refetchInterval: (query) =>
			query.state.data === null || query.state.data?.status === 'ready' ? false : 2500
	}));
	$effect(() => {
		if (cursor.after && rejectedWith(failureOf(page.error), 'staleInspectionCursor')) {
			// Page one may still be fresh in the cache from moments before the dataset changed.
			restart += 1;
			cursor = {};
		}
	});
</script>

<section class="flex flex-col gap-2">
	<h3 class="text-lg font-bold">{copy.imageGrid}</h3>
	{#if page.isError}<p role="alert">
			{copy.gridFailed}
			<Button onclick={() => page.refetch()}>Retry</Button>
		</p>
	{:else if page.data?.status === 'ready'}
		<ul class="grid grid-cols-2 gap-1 sm:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))]">
			{#each page.data.items as row (row.imageId)}
				<li>
					<!-- eslint-disable svelte/no-navigation-without-resolve -- destinationPath() supplies the route before the image query. -->
					<a
						class="group flex flex-col rounded-control border border-lb-rule p-2 text-sm hover:border-lb-edge hover:bg-lb-raised focus-visible:bg-lb-raised"
						href={destinationPath(dataset.id, 'inspect') +
							'?image=' +
							encodeURIComponent(row.imageId)}
					>
						<span title={row.imageId} class="truncate text-lb-muted group-focus:whitespace-normal">
							{row.imageId}
						</span>
						<b class="flex items-center gap-1">
							<RampSwatch
								level={row.unknown
									? 'unknown'
									: row.outsideFullCoverage
										? 'out'
										: row.remaining == null
											? 'unknown'
											: row.remaining === 0
												? 'done0'
												: row.remaining === 1
													? 'done1'
													: row.remaining === 2
														? 'done2'
														: 'done3'}
							/>
							{row.unknown
								? 'Unknown'
								: row.outsideFullCoverage
									? 'Outside coverage'
									: row.remaining == null
										? 'No enabled workflows'
										: row.remaining === 0
											? 'Complete'
											: copy.remaining(row.remaining)}
						</b>
						{#if row.needsRepair}Needs repair{:else if row.reviewOnly}Review only{/if}
					</a>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				</li>{/each}
		</ul>
		<div>
			{#if cursor.after}<Button onclick={() => (cursor = {})}>{copy.firstImages}</Button>{/if}
			{#if page.data.nextAfter}{@const next = {
					after: page.data.nextAfter,
					revision: page.data.revision
				}}<Button onclick={() => (cursor = next)}>{copy.nextImages}</Button>{/if}
		</div>
	{:else}<p role="status">
			{page.data?.status === 'unavailable' ? copy.gridFailed : copy.gridLoading}
		</p>{/if}
</section>

<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { resolve } from '$app/paths';
	import { useApi, useShell } from '#lib/app-context.js';
	import { statusOf, unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { admin, formatCount } from '#lib/strings/en.js';

	let { datasetId }: { datasetId: string } = $props();
	const api = useApi();
	const dataset = new DatasetView(useShell(), () => datasetId);
	const copy = admin.queueDiagnostics;
	const allowed = $derived(!!dataset.userId && dataset.isAdmin);
	const read = createQuery(() => ({
		queryKey: dataset.key('queue-diagnostics'),
		queryFn: async ({ signal }) => {
			const result = await api.queueDiagnostics(datasetId, signal);
			// Replace cached numbers on revocation so an offline retry cannot revive them.
			if (!result.ok && [401, 403, 404].includes(statusOf(result.failure) ?? 0)) return null;
			return unwrap(result);
		},
		enabled: allowed,
		staleTime: 0,
		refetchInterval: ({ state }) => {
			if (state.error || state.data === null || state.data?.status === 'unavailable') return 15_000;
			return state.data?.status === 'ready' ? 60_000 : 2_000;
		}
	}));
	const denied = $derived(read.data === null);
	const sample = $derived(read.data?.status === 'ready' ? read.data.sample : read.data?.previous);
</script>

{#snippet metrics(rows: [string, string][])}
	<dl class="grid gap-x-8 gap-y-2 sm:grid-cols-2">
		{#each rows as [label, value] (label)}
			<div class="flex flex-wrap items-baseline justify-between gap-x-3">
				<dt>{label}</dt>
				<dd class="font-bold tabular-nums">{value}</dd>
			</div>
		{/each}
	</dl>
{/snippet}

{#if allowed}
	<section
		class="mt-4 flex max-w-[52rem] flex-col gap-4 border-t border-lb-rule pt-5"
		aria-labelledby="queue-diagnostics-title"
	>
		<div class="flex flex-wrap items-baseline justify-between gap-2">
			<h3 id="queue-diagnostics-title" class="text-xl font-bold">{copy.title}</h3>
			{#if sample && !denied}
				<p class="text-sm text-lb-muted">{copy.updated(sample.sampledAt)}</p>
			{/if}
		</div>
		{#if denied}
			<p role="alert" class="text-lb-danger">{copy.denied}</p>
		{:else}
			{#if read.isError || read.data?.status === 'unavailable'}
				<p role="status" class="text-lb-danger">{copy.failed}</p>
			{:else if !sample || read.data?.status === 'building'}
				<p role="status" class="text-lb-muted">{sample ? copy.refreshing : copy.loading}</p>
			{/if}
			{#if sample}
				{@render metrics([
					[copy.reviewers, formatCount(sample.configuredReviewers)],
					[copy.complete, copy.of(sample.completeImages, sample.indexedImages)],
					[copy.reviewOnly, formatCount(sample.reviewOnlyImages)],
					[copy.awaitingOverview, formatCount(sample.awaitingOverviewImages)],
					[
						copy.reviewCapacity,
						copy.of(sample.reviewCapacityBlockedImages, sample.awaitingReviewImages)
					],
					[copy.remaining, formatCount(sample.oneWorkflowRemaining)],
					[copy.repair, formatCount(sample.repairImages)],
					[copy.independence, copy.of(sample.noIndependentReviewerImages, sample.lastReviewImages)]
				])}
				{#if !sample.enabledWorkflows || !sample.indexedImages}
					<p class="text-lb-muted">{!sample.enabledWorkflows ? copy.noWorkflows : copy.noImages}</p>
				{:else}
					<p class="text-sm text-lb-muted">
						{copy.scope(sample.outsideFullCoverage, sample.unknownImages)}
					</p>
				{/if}
				{#if sample.unassessedReviewImages}
					<p class="text-lb-danger">{copy.unassessed(sample.unassessedReviewImages)}</p>
				{/if}
				{#if sample.approvalWorkflows && (!sample.configuredReviewers || sample.reviewCapacityBlockedImages)}
					<div class="border-l-4 border-lb-signal pl-4">
						<p>{!sample.configuredReviewers ? copy.noGrants : copy.fallback}</p>
						<a
							class="inline-flex min-h-11 items-center font-semibold text-lb-signal underline-offset-4 hover:underline"
							href={resolve('/datasets/[datasetId]/admin/[section=adminSection]', {
								datasetId,
								section: 'people'
							})}
						>
							{copy.people}
						</a>
					</div>
				{/if}
				{#if sample.enabledWorkflows && sample.indexedImages}
					<h4 class="font-bold">{copy.timing}</h4>
					{@render metrics([
						[copy.oldestEligible, copy.elapsed(sample.oldestEligibleSeconds)],
						[copy.median, copy.elapsed(sample.medianAssignmentToCompletionSeconds)],
						[copy.oldestReview, copy.elapsed(sample.oldestReviewSeconds)],
						[copy.oldestOverview, copy.elapsed(sample.oldestOverviewSeconds)],
						[copy.completion, copy.elapsed(sample.meanCompletionSeconds)],
						[copy.today, formatCount(sample.completedTodayUtc)],
						[copy.throughput, copy.rate(sample.observedCompletions, sample.observedActiveMillis)],
						[copy.switches, copy.rate(sample.observedSwitches, sample.observedActiveMillis)],
						[copy.postSwitch, copy.elapsed(sample.meanAfterSwitchSeconds)]
					])}
					<p class="text-sm text-lb-muted">
						{copy.observations(sample.timedCompletions, sample.observedDisplays)}
					</p>
					<h4 class="font-bold">{copy.recent}</h4>
					{@render metrics([
						[
							copy.accepted,
							copy.of(
								sample.suggestionsFollowed,
								sample.suggestionsFollowed + sample.suggestionsDeclined
							)
						],
						[copy.displaced, formatCount(sample.displacedReservations)]
					])}
					<p class="text-sm text-lb-muted">{copy.responses}</p>
				{/if}
			{/if}
		{/if}
	</section>
{/if}

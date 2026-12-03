<script lang="ts">
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import { useApi, useShell } from '#lib/app-context.js';
	import type { JobResource } from '#lib/api/contract.js';
	import { newOperationId, unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { datasetJobs, everyJob, jobState, running } from '#lib/delivery/jobs.js';
	import { snapshotArchiveHref, snapshotManifestHref } from '#lib/delivery/links.js';
	import { useFeedback } from '#lib/feedback/feedback.svelte.js';
	import { queryKeys } from '#lib/query.js';
	import {
		delivery as copy,
		formatBytes,
		formatCount,
		formatUtc,
		humanize
	} from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { StateLabel } from '#lib/components/ui/state/index.js';
	import SnapshotFiles from './SnapshotFiles.svelte';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';

	/**
	 * Snapshots: what a snapshot keeps, the ones this dataset has with their
	 * downloads, and one Create snapshot action whose job reports progress
	 * here until the new snapshot joins the list.
	 */
	let { datasetId }: { datasetId: string } = $props();

	const api = useApi();
	const shell = useShell();
	const feedback = useFeedback();
	const queries = useQueryClient();
	const dataset = new DatasetView(shell, () => datasetId);

	const catalog = createQuery(() => ({
		queryKey: dataset.key('snapshots'),
		queryFn: async () => unwrap(await api.snapshots.catalog(datasetId)),
		enabled: !!dataset.userId
	}));

	const jobsKey = $derived([...queryKeys.jobs(dataset.userId), 'list', 'snapshot']);
	const jobs = createQuery(() => ({
		queryKey: jobsKey,
		queryFn: () => everyJob(api.jobs, 'snapshot'),
		enabled: !!dataset.userId,
		refetchInterval: (query) =>
			datasetJobs(query.state.data, datasetId, 'snapshot').some(running) ? 1500 : false
	}));
	const snapshotJobs = $derived(datasetJobs(jobs.data, datasetId, 'snapshot'));
	const pending = $derived(snapshotJobs.filter(running));

	// A completed snapshot job adds a row: read the catalog again.
	let watched: string[] = [];
	$effect(() => {
		const ids = pending.map((job) => job.id);
		for (const job of snapshotJobs) {
			if (watched.includes(job.id) && !ids.includes(job.id)) ended(job);
		}
		watched = ids;
	});

	function ended(job: JobResource) {
		if (job.outcome === 'completed') {
			void queries.invalidateQueries({ queryKey: dataset.key('snapshots') });
			feedback.toast(copy.created);
		} else createFailed = true;
	}

	// One key per intended snapshot: a retry after a lost answer gets the same job.
	let key = newOperationId();
	let submitting = $state(false);
	let createFailed = $state(false);
	offerAction('createSnapshot', {
		run: () => void create(),
		enabled: () => !submitting && !pending.length,
		disabledReason: () => (pending.length ? copy.creating : undefined)
	});

	async function create() {
		submitting = true;
		createFailed = false;
		const answer = await api.snapshots.create(datasetId, key);
		submitting = false;
		if (!answer.ok) {
			createFailed = true;
			return;
		}
		key = newOperationId();
		// The retry of a lost answer may name a job that is over already.
		if (!running(answer.value)) ended(answer.value);
		queries.setQueryData<JobResource[]>(jobsKey, (list) => [
			answer.value,
			...(list ?? []).filter((entry) => entry.id !== answer.value.id)
		]);
		void queries.invalidateQueries({ queryKey: queryKeys.jobs(dataset.userId) });
	}

	let open = $state<string | null>(null);
	const rows = $derived(catalog.data?.snapshots ?? []);
</script>

<div class="flex flex-col gap-10" data-testid="snapshots-panel">
	<div class="flex flex-col gap-4">
		<p class="max-w-[60ch] text-lb-muted">{copy.snapshotIntro}</p>
		{#if catalog.data}
			<div class="grid max-w-[48rem] gap-6 sm:grid-cols-2">
				<section aria-labelledby="snapshot-included" class="flex flex-col gap-2">
					<h2 id="snapshot-included" class="text-lg font-bold">{copy.included}</h2>
					<ul class="list-disc pl-5 text-sm">
						{#each catalog.data.included as entry (entry)}<li>{humanize(entry)}</li>{/each}
					</ul>
				</section>
				<section aria-labelledby="snapshot-omitted" class="flex flex-col gap-2">
					<h2 id="snapshot-omitted" class="text-lg font-bold">{copy.omitted}</h2>
					<ul class="list-disc pl-5 text-sm text-lb-muted">
						{#each catalog.data.omitted as entry (entry)}<li>{humanize(entry)}</li>{/each}
					</ul>
				</section>
			</div>
		{/if}
		<div class="flex flex-wrap items-center gap-4">
			<ActionButton id="createSnapshot" variant="primary" busy={submitting} showShortcut={false} />
			{#each pending as job (job.id)}
				<span class="flex items-center gap-3 text-sm" role="status">
					<StateLabel state={jobState(job).glyph} label={copy.creating} />
					<span class="tabular-nums">
						{copy.jobProgress(job.progress.processed, job.progress.total)}
					</span>
				</span>
			{/each}
		</div>
		{#if createFailed}
			<p class="text-sm text-lb-danger" role="alert">{copy.createFailed}</p>
		{/if}
	</div>

	<section aria-labelledby="snapshot-list" class="flex flex-col gap-3">
		<h2 id="snapshot-list" class="text-xl font-bold">{copy.snapshots}</h2>
		{#if catalog.isError && !catalog.data}
			<p class="text-sm text-lb-danger" role="alert">{copy.catalogFailed}</p>
			<div><Button onclick={() => catalog.refetch()}>{copy.retry}</Button></div>
		{:else if !catalog.data}
			<p class="text-sm text-lb-muted" role="status">{copy.loading}</p>
		{:else if !rows.length}
			<p class="text-sm text-lb-muted">{copy.noSnapshots}</p>
		{:else}
			<div class="overflow-x-auto">
				<table class="w-full min-w-[30rem] text-sm">
					<caption class="sr-only">{copy.snapshots}</caption>
					<thead class="text-left text-lb-muted">
						<tr class="border-b border-lb-rule">
							<th scope="col" class="py-2 pr-4 font-semibold">{copy.snapshotColumns.created}</th>
							<th scope="col" class="py-2 pr-4 text-right font-semibold">
								{copy.snapshotColumns.files}
							</th>
							<th scope="col" class="py-2 pr-4 text-right font-semibold">
								{copy.snapshotColumns.size}
							</th>
							<th scope="col" class="py-2 font-semibold">{copy.snapshotColumns.downloads}</th>
						</tr>
					</thead>
					<tbody>
						{#each rows as row (row.snapshotId)}
							{@const when = formatUtc(row.createdAt)}
							<tr class="border-b border-lb-rule">
								<td class="py-2 pr-4"><time datetime={row.createdAt}>{when}</time></td>
								<td class="py-2 pr-4 text-right tabular-nums">{formatCount(row.files)}</td>
								<td class="py-2 pr-4 text-right tabular-nums">
									{formatBytes(Number(row.totalBytes))}
								</td>
								<td class="flex flex-wrap gap-2 py-2">
									<Button
										size="sm"
										href={snapshotArchiveHref(datasetId, row.snapshotId)}
										download
										aria-label={copy.archiveFor(when)}
									>
										{copy.archive}
									</Button>
									<Button
										size="sm"
										variant="quiet"
										href={snapshotManifestHref(datasetId, row.snapshotId)}
										download
										aria-label={copy.manifestFor(when)}
									>
										{copy.manifest}
									</Button>
									<Button
										size="sm"
										variant="quiet"
										aria-expanded={open === row.snapshotId}
										aria-label={copy.filesFor(when)}
										onclick={() => (open = open === row.snapshotId ? null : row.snapshotId)}
									>
										{copy.files}
									</Button>
								</td>
							</tr>
							{#if open === row.snapshotId}
								<tr class="border-b border-lb-rule">
									<td colspan="4" class="pb-4">
										<SnapshotFiles {datasetId} snapshotId={row.snapshotId} {when} />
									</td>
								</tr>
							{/if}
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</section>
</div>

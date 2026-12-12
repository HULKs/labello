<script lang="ts">
	import ScopePanel from './ScopePanel.svelte';
	import { onDestroy, untrack } from 'svelte';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import { useApi, useShell } from '#lib/app-context.js';
	import type { PredictionBlocker, PredictionWorkflow } from '#lib/api/contract.js';
	import { unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { datasetJobs, jobsQuery, jobState, rememberJob, running } from '#lib/delivery/jobs.js';
	import { useFeedback } from '#lib/feedback/feedback.svelte.js';
	import {
		blockerCount,
		blockerKey,
		PredictionForm
	} from '#lib/predictions/prediction-form.svelte.js';
	import { queryKeys } from '#lib/query.js';
	import { activity, formatCount, formatUtc, predictions as copy } from '#lib/strings/en.js';
	import { StateLabel } from '#lib/components/ui/state/index.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import Notice from '#lib/components/data/Notice.svelte';

	/**
	 * Predictions: choose workflows, see the live estimate, Generate (decision
	 * U1). The server runs the model; this panel only selects and reports.
	 */
	let { datasetId }: { datasetId: string } = $props();

	const api = useApi();
	const shell = useShell();
	const feedback = useFeedback();
	const queries = useQueryClient();
	const dataset = new DatasetView(shell, () => datasetId);
	const form = untrack(() => new PredictionForm(datasetId, api.predictions));
	onDestroy(() => form.submission.stop());
	const available = $derived(
		shell.session?.kind === 'signedIn' ? shell.session.info.prelabelAvailable : false
	);

	const workflows = createQuery(() => ({
		queryKey: dataset.key('predictions'),
		queryFn: async () => unwrap(await api.predictions.list(datasetId)),
		enabled: !!dataset.userId
	}));

	// Prepared workflows start selected.
	let seeded = false;
	$effect(() => {
		const rows = workflows.data;
		if (seeded || !rows) return;
		seeded = true;
		for (const row of rows)
			if (row.preparation.status === 'prepared') form.toggle(row.workflowId, true);
	});

	$effect(() => {
		const key = form.key;
		if (!seeded || !form.selected.length || form.estimateKey === key) return;
		const timer = setTimeout(() => void form.refresh(), 300);
		return () => clearTimeout(timer);
	});

	const jobs = createQuery(() => jobsQuery(api.jobs, dataset.userId));
	const runs = $derived(datasetJobs(jobs.data, datasetId, 'prelabel').slice(0, 5));

	const blocked = $derived(available ? form.blockedBy : 'unavailable');
	offerAction('generatePredictions', {
		run: () => void generate(),
		enabled: () => !blocked && form.submission.state !== 'submitting',
		disabledReason: () => (blocked ? copy.blocked[blocked] : undefined)
	});

	async function generate() {
		const job = await form.submit();
		if (form.submission.stopped) return;
		if (!job) {
			// Edited meanwhile: the answer isn't about what is on screen.
			if (form.submission.state === 'idle') feedback.toast(copy.notStarted, { tone: 'error' });
			return;
		}
		feedback.toast(copy.started);
		rememberJob(queries, dataset.userId, job);
		void queries.invalidateQueries({ queryKey: queryKeys.jobs(dataset.userId) });
		void form.refresh(true);
	}

	const estimateOf = (workflowId: string) =>
		form.current
			? form.estimate?.workflows.find((entry) => entry.workflowId === workflowId)
			: undefined;
	const blockerText = (blocker: PredictionBlocker) => {
		const reason = copy.blockers[blockerKey(blocker)] ?? blockerKey(blocker);
		const count = blockerCount(blocker);
		return count === undefined ? reason : copy.blockerWithCount(count, reason);
	};
	// The workflow's own record says why it isn't ready, chosen or not.
	const obstacles = (row: PredictionWorkflow) => {
		const { preparation } = row;
		const own =
			preparation.status === 'failed'
				? [blockerText(preparation.reason)]
				: preparation.status === 'paused'
					? [
							copy.pausedScope(
								workflowName(preparation.scope.workflowId),
								preparation.scope.configId
							)
						]
					: [];
		const estimated = (estimateOf(row.workflowId)?.blockers ?? [])
			.filter((blocker) => blocker !== 'paused' || preparation.status !== 'paused')
			.map(blockerText);
		return [...own, ...estimated].filter((text, index, all) => all.indexOf(text) === index);
	};
	const workflowName = (id: string) =>
		workflows.data?.find((row) => row.workflowId === id)?.name ?? id;
	const state = $derived(
		!form.selected.length
			? ''
			: form.estimating || (!form.current && !form.estimateFailure)
				? copy.estimating
				: form.estimateFailure && !form.current
					? copy.estimateFailed
					: copy.estimated
	);
</script>

<div class="grid gap-10 lg:grid-cols-[minmax(0,1fr)_20rem]" data-testid="predictions-panel">
	<div class="flex min-w-0 flex-col gap-6">
		<p class="max-w-[60ch] text-lb-muted">{copy.intro}</p>
		{#if !available}
			<Notice state="warning" level={3} {...copy.unavailable} />
		{/if}
		<section aria-labelledby="prediction-workflows" class="flex flex-col gap-3">
			<h3 id="prediction-workflows" class="text-lg font-bold">{copy.workflows}</h3>
			{#if workflows.isError && !workflows.data}
				<p class="text-sm text-lb-danger" role="alert">{copy.loadFailed}</p>
			{:else if !workflows.data}
				<p class="text-sm text-lb-muted" role="status">{copy.loading}</p>
			{:else if !workflows.data.length}
				<p class="text-sm text-lb-muted">{copy.noWorkflows}</p>
			{:else}
				<ul class="flex flex-col border-t border-lb-rule">
					{#each workflows.data as row (row.workflowId)}
						{@const estimate = estimateOf(row.workflowId)}
						{@const stops = obstacles(row)}
						<li class="flex flex-col gap-1 border-b border-lb-rule py-3">
							<label class="flex min-h-11 items-center gap-3">
								<input
									type="checkbox"
									class="size-5 accent-[var(--lb-signal)]"
									checked={form.selected.includes(row.workflowId)}
									onchange={(event) => form.toggle(row.workflowId, event.currentTarget.checked)}
								/>
								<span class="font-semibold">{row.name}</span>
								<StateLabel
									state={row.preparation.status === 'prepared'
										? 'complete'
										: row.preparation.status === 'pending'
											? 'progress'
											: row.preparation.status === 'failed'
												? 'danger'
												: 'warning'}
									label={copy.preparation[row.preparation.status]}
								/>
							</label>
							<p class="flex flex-wrap gap-x-4 pl-8 text-sm text-lb-muted">
								<span class="font-mono">{copy.model(row.configId)}</span>
								{#if row.updatedAt}<span>{copy.lastRun(formatUtc(row.updatedAt))}</span>{/if}
								{#if estimate}
									<span class="text-lb-ink tabular-nums">
										{copy.estimateFor(row.name, estimate.total, estimate.reusable)}
									</span>
								{/if}
							</p>
							{#if stops.length}
								<ul class="pl-8 text-sm text-lb-danger" aria-label={copy.blocked.blockers}>
									{#each stops as text (text)}
										<li>{text}</li>
									{/each}
								</ul>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	</div>

	<aside
		class="flex flex-col gap-4 self-start border-t-4 border-lb-ink pt-4 lg:sticky lg:top-4"
		aria-labelledby="prediction-estimate"
	>
		<h3 id="prediction-estimate" class="text-xl font-bold">{copy.estimate}</h3>
		<dl class="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm" data-testid="prediction-summary">
			<dt class="text-lb-muted">{copy.estimateRows.total}</dt>
			<dd class="text-right font-semibold tabular-nums">
				{form.current ? formatCount(form.totals.total) : '—'}
			</dd>
			<dt class="text-lb-muted">{copy.estimateRows.reusable}</dt>
			<dd class="text-right font-semibold tabular-nums">
				{form.current ? formatCount(form.totals.reusable) : '—'}
			</dd>
			<dt class="text-lb-muted">{copy.estimateRows.fresh}</dt>
			<dd class="text-right font-semibold tabular-nums">
				{form.current ? formatCount(form.totals.total - form.totals.reusable) : '—'}
			</dd>
		</dl>
		<p class="text-sm text-lb-muted" role="status" data-testid="prediction-state">{state}</p>
		{#if form.submission.state === 'changed'}
			<Notice state="warning" level={3} {...copy.changed} />
		{:else if form.submission.state === 'failed'}
			<p class="text-sm text-lb-danger" role="alert">{copy.submitFailed}</p>
		{/if}
		<ActionButton
			id="generatePredictions"
			variant="primary"
			busy={form.submission.state === 'submitting'}
			showShortcut={false}
		/>
	</aside>
</div>

{#if available}
	{#key JSON.stringify([dataset.userId, datasetId])}
		<ScopePanel
			{datasetId}
			userId={dataset.userId}
			workflows={workflows.data ?? []}
			onchanged={() => void form.refresh(true)}
		/>
	{/key}
{/if}

<section aria-labelledby="prediction-runs" class="mt-12 flex flex-col gap-3">
	<h3 id="prediction-runs" class="text-xl font-bold">{copy.runs}</h3>
	{#if jobs.data && !runs.length}
		<p class="text-sm text-lb-muted">{copy.noRuns}</p>
	{:else if runs.length}
		<ul class="flex flex-col border-t border-lb-rule" aria-label={copy.runs}>
			{#each runs as job (job.id)}
				{@const view = jobState(job)}
				{@const counts = 'prelabel' in job.payload ? job.payload.prelabel : null}
				<li
					class="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-lb-rule py-3 text-sm"
				>
					<StateLabel state={view.glyph} label={activity.kinds.prelabel} />
					<span class="tabular-nums">
						{#if running(job)}
							{activity.progress(job.progress.processed, job.progress.total)}
						{:else if counts}
							{copy.runCounts(counts.generated, counts.empty, counts.skipped, counts.failed)}
						{/if}
					</span>
				</li>
			{/each}
		</ul>
	{/if}
</section>

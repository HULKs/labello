<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import { useApi, useShell } from '#lib/app-context.js';
	import type { ConversionBlocker, ConversionCounts, JobResource } from '#lib/api/contract.js';
	import { unwrap } from '#lib/api/errors.js';
	import { className } from '#lib/api/dataset-schema.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import Notice from '#lib/components/data/Notice.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Field, Input, Select } from '#lib/components/ui/field/index.js';
	import { StateLabel } from '#lib/components/ui/state/index.js';
	import { ConversionForm, newWorkflow } from '#lib/conversion/conversion-form.svelte.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import {
		datasetJobs,
		jobsQuery,
		jobState,
		recentRuns,
		rememberJob,
		running
	} from '#lib/delivery/jobs.js';
	import { useFeedback } from '#lib/feedback/feedback.svelte.js';
	import { queryKeys } from '#lib/query.js';
	import { conversion as copy, formatUtc, formatCount } from '#lib/strings/en.js';

	/**
	 * Convert boxes to poses (MIG-01, decision U1): which boxes, where the
	 * poses go, the live count with anything that blocks it, and one Start.
	 */
	let { datasetId }: { datasetId: string } = $props();

	const api = useApi();
	const shell = useShell();
	const feedback = useFeedback();
	const queries = useQueryClient();
	const dataset = new DatasetView(shell, () => datasetId);

	const schema = createQuery(() => ({
		queryKey: dataset.key('schema'),
		queryFn: async () => unwrap(await api.datasetSchema(datasetId)),
		enabled: !!dataset.userId
	}));
	const capabilities = createQuery(() => ({
		queryKey: ['capabilities'],
		queryFn: async () => unwrap(await api.capabilities()),
		staleTime: Infinity
	}));
	const jobs = createQuery(() => jobsQuery(api.jobs, dataset.userId));
	const form = untrack(
		() =>
			new ConversionForm(
				datasetId,
				api.conversions,
				() => schema.data,
				() => capabilities.data,
				() => datasetJobs(jobs.data, datasetId, 'conversion')
			)
	);

	let closed = false;
	onDestroy(() => {
		closed = true;
		form.stop();
	});

	$effect(() => {
		if (!schema.data || !capabilities.data) return;
		untrack(() => form.autofill());
	});
	$effect(() => {
		const key = form.key;
		if (!key || form.previewKey === key) return;
		const timer = setTimeout(() => void form.refresh(), 300);
		return () => clearTimeout(timer);
	});

	const conversions = $derived(datasetJobs(jobs.data, datasetId, 'conversion'));
	const runs = $derived(recentRuns(conversions));
	const active = $derived(runs.find((job) => running(job) && job.cancelable));

	offerAction('startConversion', {
		run: () => void start(),
		enabled: () => !form.blockedBy && !form.asking && form.submission.state !== 'submitting',
		disabledReason: () => (form.blockedBy ? copy.blocked[form.blockedBy] : undefined)
	});
	offerAction('repeatConversion', {
		run: () => void ask(),
		enabled: () => !!form.unanswered && !form.asking && form.submission.state !== 'submitting'
	});
	offerAction('cancelConversion', {
		run: () => void cancel(),
		enabled: () => !!active && active.phase !== 'cancelPending'
	});

	function remember(job: JobResource) {
		rememberJob(queries, dataset.userId, job);
		void queries.invalidateQueries({ queryKey: queryKeys.jobs(dataset.userId) });
	}

	function began(job: JobResource) {
		feedback.toast(copy.started);
		remember(job);
		void form.refresh(true);
	}

	async function start() {
		const { key } = form;
		const job = await form.submit();
		if (closed) return;
		if (job) began(job);
		// Edited meanwhile: the answer isn't about what is on screen.
		else if (form.submission.state === 'idle' && !form.lost(key))
			feedback.toast(copy.failed, { tone: 'error' });
	}

	async function ask() {
		const asked = JSON.stringify(form.unanswered);
		const job = await form.ask();
		if (closed) return;
		if (job) began(job);
		else if (!form.lost(asked)) feedback.toast(copy.failed, { tone: 'error' });
	}

	async function cancel() {
		if (!active) return;
		const answer = await api.jobs.cancel(active.id);
		if (closed) return;
		if (answer.ok) remember(answer.value);
		else feedback.toast(copy.cancelFailed, { tone: 'error' });
	}

	// A finished or canceled run changes what the next one would do.
	let settled = '';
	$effect(() => {
		const key = runs.map((job) => `${job.id}:${job.outcome ?? ''}`).join('|');
		if (settled && settled !== key) untrack(() => void form.refresh(true));
		settled = key;
	});

	const preview = $derived(form.current ? form.preview : null);
	const boxes = $derived(preview ? preview.pending + preview.annotated + preview.excluded : 0);
	const blocker = (
		entry: ConversionBlocker,
		code?: NonNullable<ConversionCounts['blockerCodes']>[number]
	) =>
		code && code in blockerCopy
			? blockerCopy[code]
			: typeof entry === 'string'
				? copy.configurationChanged
				: copy.ineligible(entry.ineligible);
	const blockerCopy = {
		configurationChanged: copy.configurationChanged,
		upgradeRequired: 'Ask the server operator to upgrade this dataset to v4.',
		sourceMissing: 'Choose an available box workflow.',
		invalidDestination: 'Enter a valid destination workflow ID.',
		copyMissing: 'Choose an available pose workflow to copy.',
		destinationChoice: 'Choose an existing workflow or name a new one and select its template.',
		templateMissing: 'The destination has no pinned pose template.',
		unsupportedKinds: 'These workflow types cannot be converted.',
		unsupportedSelection: 'This conversion does not support the selected guides.',
		incompatibleWorkflows: 'Choose enabled workflows with compatible guide tasks.',
		incompatibleClass: 'Both workflows must use the same single class.',
		differentGuides: 'The destination uses a different guide workflow.',
		destinationUsed:
			'The pose workflow already has work of its own. Choose a new workflow instead.',
		destinationChanged: 'The destination gained work after conversion started.',
		guideLimit: 'One image has too many source boxes.',
		guideMissing: 'A source box is missing.',
		imageReserved: 'Another conversion has reserved this image.',
		guideChanged: 'A source box no longer matches its frozen identity.',
		taskReserved: 'This workflow already belongs to a conversion.'
	} satisfies Record<NonNullable<ConversionCounts['blockerCodes']>[number], string>;
	const sourceClass = $derived.by(() => {
		const id = form.sources.find((task) => task.taskId === form.source)?.classIds[0];
		return (id && className(schema.data, id)) || id || '';
	});
	const taskName = (id: string) =>
		schema.data?.tasks.find((task) => task.taskId === id)?.name ?? id;
	const count = (value: number | undefined) => (value === undefined ? '—' : formatCount(value));
</script>

{#snippet workflows(value: NonNullable<ConversionCounts['workflows']>)}
	<dl class="text-sm break-words">
		{#each [['Source', value.source], ['Destination', value.destination], ['Copied from', value.copied]] as const as [label, workflow] (label)}
			{#if workflow}<dt class="text-lb-muted">{label}</dt>
				<dd>{workflow.name} <code>({workflow.id})</code></dd>{/if}
		{/each}
	</dl>
{/snippet}
<div class="flex flex-col gap-6" data-testid="conversion-panel">
	<p class="max-w-[60ch] text-lb-muted">{copy.intro}</p>
	{#if (schema.isError && !schema.data) || (capabilities.isError && !capabilities.data)}
		<Notice state="danger" level={3} title={copy.loadFailed} urgent>
			{#snippet actions()}
				<Button
					onclick={() => {
						void schema.refetch();
						void capabilities.refetch();
					}}
				>
					{copy.retry}
				</Button>
			{/snippet}
		</Notice>
	{:else if schema.data && capabilities.data && !form.sources.length}
		<Notice state="pending" level={3} {...copy.noSources} />
	{:else if schema.data && capabilities.data}
		<div class="grid gap-10 lg:grid-cols-[minmax(0,1fr)_20rem]">
			<div class="flex min-w-0 flex-col gap-5">
				<Field label={copy.source}>
					{#snippet control(attrs)}
						<Select
							{...attrs}
							value={form.source}
							onchange={(event: Event & { currentTarget: HTMLSelectElement }) =>
								form.chooseSource(event.currentTarget.value)}
						>
							{#each form.sources as task (task.taskId)}
								<option value={task.taskId}>{task.name}</option>
							{/each}
						</Select>
					{/snippet}
				</Field>
				{#if form.templates.length}
					<Field label={copy.destination}>
						{#snippet control(attrs)}
							<Select {...attrs} bind:value={form.destination}>
								{#each form.destinations as task (task.taskId)}
									<option value={task.taskId}>{task.name}</option>
								{/each}
								<option value={newWorkflow}>{copy.newWorkflow}</option>
							</Select>
						{/snippet}
					</Field>
					{#if form.destination === newWorkflow}
						<Field label={copy.copyFrom}>
							{#snippet control(attrs)}
								<Select {...attrs} bind:value={form.copyFrom}>
									{#each form.templates as task (task.taskId)}
										<option value={task.taskId}>{task.name}</option>
									{/each}
								</Select>
							{/snippet}
						</Field>
						<Field
							label={copy.newId}
							help={copy.newIdHelp}
							error={form.idError ? copy.idErrors[form.idError] : undefined}
						>
							{#snippet control(attrs)}
								<Input {...attrs} bind:value={form.newId} spellcheck="false" autocomplete="off" />
							{/snippet}
						</Field>
					{/if}
				{:else}
					<Notice
						state="warning"
						level={3}
						title={copy.noDestinations.title}
						body={copy.noDestinations.body(sourceClass)}
					/>
				{/if}
			</div>

			<aside
				class="flex flex-col gap-4 self-start border-t-4 border-lb-ink pt-4 lg:sticky lg:top-4"
				aria-labelledby="conversion-preview"
			>
				<h3 id="conversion-preview" class="text-xl font-bold">{copy.preview}</h3>
				<dl
					class="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm"
					data-testid="conversion-summary"
				>
					{#each [[copy.rows.images, preview?.images], [copy.rows.boxes, preview ? boxes : undefined], [copy.rows.annotated, preview?.annotated], [copy.rows.excluded, preview?.excluded], [copy.rows.outstanding, preview?.outstanding]] as const as [label, value] (label)}
						<dt class="text-lb-muted">{label}</dt>
						<dd class="text-right font-semibold tabular-nums">{count(value)}</dd>
					{/each}
					{#if preview?.conflicts}
						<dt class="text-lb-muted">{copy.rows.conflicts}</dt>
						<dd class="text-right font-semibold tabular-nums">{count(preview.conflicts)}</dd>
					{/if}
				</dl>
				{#if preview?.workflows}{@render workflows(preview.workflows)}{/if}
				{#if preview?.conflicts}
					<p class="text-sm text-lb-muted">{copy.conflictsHelp}</p>
				{/if}
				{#if preview?.blockers.length}
					<div class="flex flex-col gap-1 text-sm text-lb-danger" data-testid="conversion-blockers">
						<p id="conversion-blocked" class="font-semibold">{copy.cannotStart}</p>
						<ul class="flex flex-col gap-1" aria-labelledby="conversion-blocked">
							{#each preview.blockers as entry, index (index)}
								<li>{blocker(entry, preview.blockerCodes?.[index])}</li>
							{/each}
						</ul>
					</div>
				{/if}
				<p class="text-sm text-lb-muted" role="status" data-testid="conversion-state">
					{#if !form.task}<!-- nothing to count -->{:else if preview}{copy.counted}{:else if form.failure && !form.counting}
						{copy.countFailed}
					{:else}{copy.counting}{/if}
				</p>
				{#if form.failure && !form.counting && !preview}
					<Button onclick={() => void form.refresh(true)}>{copy.retry}</Button>
				{/if}
				{#if form.submission.state === 'changed'}
					<Notice state="warning" level={3} {...copy.changed} />
				{:else if form.submission.state === 'failed' && !form.lost()}
					<p class="text-sm text-lb-danger" role="alert">{copy.failed}</p>
				{/if}
				{#if form.unanswered}
					{@const { sourceTask, destinationTask } = form.unanswered}
					<div class="flex flex-col items-start gap-2 text-sm" data-testid="conversion-unanswered">
						<p class="text-lb-danger" role="alert">
							{copy.unknown(taskName(sourceTask), taskName(destinationTask))}
						</p>
						<ActionButton id="repeatConversion" busy={form.asking} showShortcut={false} />
					</div>
				{/if}
				<ActionButton
					id="startConversion"
					variant="primary"
					busy={form.submission.state === 'submitting'}
					showShortcut={false}
				/>
			</aside>
		</div>
	{/if}

	<section aria-labelledby="conversion-runs" class="flex flex-col gap-3">
		<h3 id="conversion-runs" class="text-lg font-bold">{copy.runs}</h3>
		{#if jobs.isError && !jobs.data}
			<p class="text-sm text-lb-danger" role="alert">{copy.runsFailed}</p>
		{:else if jobs.data && !runs.length}
			<p class="text-sm text-lb-muted">{copy.noRuns}</p>
		{:else if runs.length}
			<ul class="flex flex-col border-t border-lb-rule" aria-label={copy.runs}>
				{#each runs as job, index (job.id)}
					{@const view = jobState(job)}
					{@const counts = 'conversion' in job.payload ? job.payload.conversion : null}
					<li
						class="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-lb-rule py-3 text-sm"
					>
						<StateLabel state={view.glyph} label={copy.states[view.key] ?? view.key} />
						<span class="text-lb-muted tabular-nums">
							{#if running(job)}
								{copy.progress(job.progress.processed, job.progress.total)}
							{:else if counts}
								{copy.runCounts(counts)}
							{/if}
						</span>
						{#if counts?.workflows}{@render workflows(counts.workflows)}{/if}
						{#each counts?.blockers ?? [] as entry, i (i)}<p>
								{blocker(entry, counts?.blockerCodes?.[i])}
							</p>{/each}
						{#if job.createdAtMs != null}<time datetime={new Date(job.createdAtMs).toISOString()}>
								{formatUtc(new Date(job.createdAtMs).toISOString())}
							</time>{/if}
						{#if job.id === active?.id}
							<ActionButton id="cancelConversion" showShortcut={false} class="ml-auto" />
						{:else if index === 0 && view.key === 'cancelled'}
							<span class="basis-full text-lb-muted">{copy.resume}</span>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</div>

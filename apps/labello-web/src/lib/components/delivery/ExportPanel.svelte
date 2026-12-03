<script lang="ts">
	import { untrack } from 'svelte';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import { useApi, useShell } from '#lib/app-context.js';
	import type { ExportSplit, JobResource } from '#lib/api/contract.js';
	import { unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import {
		ExportForm,
		exportSplits,
		type ClassSelection,
		type ExportProfile
	} from '#lib/delivery/export-form.svelte.js';
	import { datasetJobs, jobState, running } from '#lib/delivery/jobs.js';
	import { exportDownloadHref } from '#lib/delivery/links.js';
	import { useFeedback } from '#lib/feedback/feedback.svelte.js';
	import { queryKeys } from '#lib/query.js';
	import { delivery as copy, formatBytes, formatCount, formatUtc } from '#lib/strings/en.js';
	import { Field, Select } from '#lib/components/ui/field/index.js';
	import { Segmented } from '#lib/components/ui/segmented/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { StateLabel } from '#lib/components/ui/state/index.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import Notice from '#lib/components/data/Notice.svelte';
	import ExportDetails from './ExportDetails.svelte';

	/**
	 * Exports: one panel of options with a live preview and a single Export
	 * action (decision U1), then the dataset's recent exports to download.
	 */
	let { datasetId }: { datasetId: string } = $props();

	const api = useApi();
	const shell = useShell();
	const feedback = useFeedback();
	const queries = useQueryClient();
	const dataset = new DatasetView(shell, () => datasetId);
	const form = untrack(() => new ExportForm(datasetId, api.exports));

	const configuration = createQuery(() => ({
		queryKey: dataset.key('configuration'),
		queryFn: async () => unwrap(await api.admin.configuration(datasetId)),
		enabled: !!dataset.userId,
		staleTime: 60_000
	}));

	interface Group {
		taskId: string;
		name: string;
		classes: { selection: ClassSelection; name: string }[];
	}
	function groupsFor(profile: ExportProfile): Group[] {
		const config = configuration.data;
		if (!config) return [];
		const type = profile === 'ultralytics_yolo_pose_v1' ? 'skeleton' : 'bounding_box';
		return config.tasks
			.filter((task) => task.annotationType === type && task.classIds.length)
			.map((task) => ({
				taskId: task.taskId,
				name: task.name,
				classes: task.classIds.map((classId) => ({
					selection: { taskId: task.taskId, classId },
					name: config.labelClasses.find((entry) => entry.classId === classId)?.name ?? classId
				}))
			}));
	}
	const groups = $derived(groupsFor(form.profile));
	const everything = (profile: ExportProfile) =>
		groupsFor(profile).flatMap((group) => group.classes.map((entry) => entry.selection));

	// Every class of the chosen format starts selected.
	let seeded = false;
	$effect(() => {
		if (seeded || !configuration.data) return;
		seeded = true;
		form.setProfile(form.profile, everything(form.profile));
	});

	// Every change previews again shortly after the last one.
	$effect(() => {
		const key = form.key;
		if (!seeded || form.problems.length || form.previewKey === key) return;
		const timer = setTimeout(() => void form.refresh(), 400);
		return () => clearTimeout(timer);
	});

	// --- recent exports -----------------------------------------------------------------
	const jobsKey = $derived([...queryKeys.jobs(dataset.userId), 'list', 'export']);
	const jobs = createQuery(() => ({
		queryKey: jobsKey,
		queryFn: async () => unwrap(await api.jobs.list({ kind: 'export', limit: 50 })),
		enabled: !!dataset.userId,
		refetchInterval: (query) =>
			datasetJobs(query.state.data, datasetId, 'export').some(running) ? 2000 : false
	}));
	const recent = $derived(datasetJobs(jobs.data, datasetId, 'export'));
	const active = $derived(recent.find((job) => running(job) && job.cancelable));
	let open = $state<string | null>(null);

	// --- actions ------------------------------------------------------------------------
	const reason = $derived(form.blockedBy ? copy.blocked[form.blockedBy] : undefined);
	offerAction('exportDataset', {
		run: () => void submit(),
		enabled: () => !form.blockedBy && form.submitState !== 'submitting',
		disabledReason: () => reason
	});
	offerAction('cancelExport', {
		run: () => void cancel(),
		enabled: () => !!active,
		disabledReason: () => undefined
	});

	async function submit() {
		const job = await form.submit();
		if (!job) return;
		feedback.toast(copy.started);
		queries.setQueryData<JobResource[]>(jobsKey, (list) => [
			job,
			...(list ?? []).filter((entry) => entry.id !== job.id)
		]);
		void queries.invalidateQueries({ queryKey: queryKeys.jobs(dataset.userId) });
	}

	async function cancel() {
		if (!active) return;
		const answer = await api.jobs.cancel(active.id);
		if (!answer.ok) {
			feedback.toast(copy.submitFailed, { tone: 'error' });
			return;
		}
		void queries.invalidateQueries({ queryKey: queryKeys.jobs(dataset.userId) });
	}

	const omissions = $derived(
		Object.entries(form.preview?.omissionCounts ?? {}).filter(([, count]) => count > 0)
	);
	const blockers = $derived(form.preview?.blockers ?? []);
	const previewState = $derived(
		form.previewing || (!form.current && !form.previewFailure && !form.problems.length)
			? copy.previewing
			: form.previewFailure && !form.current
				? copy.previewFailed
				: form.current
					? copy.previewed
					: ''
	);
	const splitName = (split: string) => copy.splitNames[split] ?? split;
</script>

<div class="grid gap-10 lg:grid-cols-[minmax(0,1fr)_20rem]" data-testid="export-panel">
	<div class="flex min-w-0 flex-col gap-8">
		<p class="max-w-[60ch] text-lb-muted">{copy.exportIntro}</p>

		<Segmented
			label={copy.format}
			options={[
				{ value: 'ultralytics_yolo_detect_v1', label: copy.profiles.ultralytics_yolo_detect_v1! },
				{ value: 'ultralytics_yolo_pose_v1', label: copy.profiles.ultralytics_yolo_pose_v1! }
			]}
			value={form.profile}
			onValueChange={(value: ExportProfile) => form.setProfile(value, everything(value))}
		/>

		<section aria-labelledby="export-classes" class="flex flex-col gap-3">
			<h2 id="export-classes" class="text-lg font-bold">{copy.classes}</h2>
			{#if configuration.isError}
				<p class="text-sm text-lb-danger" role="alert">{copy.classesUnavailable}</p>
			{:else if !configuration.data}
				<p class="text-sm text-lb-muted" role="status">{copy.classesLoading}</p>
			{:else if !groups.length}
				<p class="text-sm text-lb-muted">{copy.noClassesForProfile}</p>
			{:else}
				{#each groups as group (group.taskId)}
					<fieldset class="flex flex-col gap-1">
						<legend class="mb-1 text-sm font-semibold">{copy.classesFor(group.name)}</legend>
						<div class="flex flex-wrap gap-x-5">
							{#each group.classes as entry (entry.selection.classId)}
								<label class="flex min-h-11 items-center gap-2">
									<input
										type="checkbox"
										class="size-5 accent-[var(--lb-signal)]"
										checked={form.includes(entry.selection)}
										onchange={(event) =>
											form.toggleClass(entry.selection, event.currentTarget.checked)}
									/>
									<span>{entry.name}</span>
								</label>
							{/each}
						</div>
					</fieldset>
				{/each}
				{#if form.problems.includes('noClasses')}
					<p class="text-sm text-lb-danger">{copy.problems.noClasses}</p>
				{/if}
			{/if}
		</section>

		<section aria-labelledby="export-splits" class="flex flex-col gap-3">
			<h2 id="export-splits" class="text-lg font-bold">{copy.splits}</h2>
			<fieldset class="flex flex-wrap gap-x-5">
				<legend class="sr-only">{copy.splits}</legend>
				{#each exportSplits as split (split)}
					<label class="flex min-h-11 items-center gap-2">
						<input
							type="checkbox"
							class="size-5 accent-[var(--lb-signal)]"
							checked={form.splits.includes(split)}
							onchange={(event) => form.toggleSplit(split, event.currentTarget.checked)}
						/>
						<span>{splitName(split)}</span>
					</label>
				{/each}
			</fieldset>
			{#if form.problems.includes('noSplits')}
				<p class="text-sm text-lb-danger">{copy.problems.noSplits}</p>
			{/if}
			<Field label={copy.fallbackSplit} class="w-64">
				{#snippet control(attrs)}
					<Select
						{...attrs}
						value={form.fallbackSplit}
						onchange={(event: Event) =>
							(form.fallbackSplit = (event.currentTarget as HTMLSelectElement)
								.value as ExportSplit)}
					>
						{#each exportSplits as split (split)}
							<option value={split}>{splitName(split)}</option>
						{/each}
					</Select>
				{/snippet}
			</Field>
		</section>

		{#if form.preview && (omissions.length || blockers.length)}
			<section aria-labelledby="export-findings" class="flex flex-col gap-4">
				{#if blockers.length}
					<div class="flex flex-col gap-2" data-testid="export-blockers">
						<h2 id="export-findings" class="text-lg font-bold">{copy.blockers}</h2>
						<ul class="flex flex-col gap-1 text-sm">
							{#each blockers.slice(0, 5) as blocker, index (index)}
								<li class="text-lb-danger">
									{#if blocker.projectedBytes && blocker.limitBytes}
										{copy.quota(
											formatBytes(Number(blocker.projectedBytes)),
											formatBytes(Number(blocker.limitBytes))
										)}
									{:else}
										{copy.blockerRow(blocker.reason, blocker.imageId ?? blocker.target)}
										{#if blocker.memberships.length}{copy.splitConflict(blocker.memberships)}{/if}
									{/if}
								</li>
							{/each}
						</ul>
						{#if blockers.length > 5}
							<p class="text-sm text-lb-muted">{copy.moreBlockers(blockers.length - 5)}</p>
						{/if}
					</div>
				{/if}
				{#if omissions.length}
					<table class="max-w-[32rem] text-sm" data-testid="export-omissions">
						<caption class="mb-2 text-left text-lg font-bold">{copy.omissions}</caption>
						<tbody>
							{#each omissions as [reasonKey, count] (reasonKey)}
								<tr class="border-b border-lb-rule">
									<th scope="row" class="py-1 pr-4 text-left font-normal">
										{copy.omissionReasons[reasonKey] ?? reasonKey}
									</th>
									<td class="py-1 text-right tabular-nums">{formatCount(count)}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				{/if}
			</section>
		{/if}
	</div>

	<aside
		class="flex flex-col gap-4 self-start border-t-4 border-lb-ink pt-4 lg:sticky lg:top-4"
		aria-labelledby="export-preview"
	>
		<h2 id="export-preview" class="text-xl font-bold">{copy.preview}</h2>
		<dl class="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm" data-testid="export-summary">
			{#each Object.entries(copy.previewRows) as [key, label] (key)}
				{@const value = form.preview?.[key as keyof typeof copy.previewRows]}
				<dt class="text-lb-muted">{label}</dt>
				<dd class="text-right font-semibold tabular-nums">
					{value === undefined || !form.preview
						? '—'
						: key === 'sourceBytes'
							? formatBytes(Number(value))
							: formatCount(Number(value))}
				</dd>
			{/each}
		</dl>
		<p class="text-sm text-lb-muted" role="status" data-testid="export-preview-state">
			{previewState}
		</p>
		{#if form.submitState === 'changed'}
			<Notice state="warning" level={3} {...copy.changed} />
		{:else if form.submitState === 'failed'}
			<p class="text-sm text-lb-danger" role="alert">{copy.submitFailed}</p>
		{/if}
		<ActionButton
			id="exportDataset"
			variant="primary"
			busy={form.submitState === 'submitting'}
			showShortcut={false}
		/>
	</aside>
</div>

<section aria-labelledby="export-jobs" class="mt-12 flex flex-col gap-3">
	<h2 id="export-jobs" class="text-xl font-bold">{copy.jobs}</h2>
	{#if jobs.isError && !jobs.data}
		<p class="text-sm text-lb-danger" role="alert">{copy.jobsFailed}</p>
	{:else if jobs.data && !recent.length}
		<p class="text-sm text-lb-muted">{copy.noJobs}</p>
	{:else if recent.length}
		<ul class="flex flex-col border-t border-lb-rule" aria-label={copy.jobs}>
			{#each recent as job (job.id)}
				{@const state = jobState(job)}
				{@const summary = 'export' in job.payload ? job.payload.export : null}
				<li class="flex flex-col border-b border-lb-rule py-3" data-job={job.id}>
					<div class="flex flex-wrap items-center gap-x-6 gap-y-2">
						<StateLabel state={state.glyph} label={copy.jobState[state.key] ?? state.key} />
						<span class="text-sm tabular-nums">
							{#if running(job)}
								{copy.jobProgress(job.progress.processed, job.progress.total)}
							{:else if summary}
								{copy.jobContents(summary.images, summary.objects, summary.omitted)}
							{/if}
						</span>
						{#if summary && state.key === 'completed'}
							<span class="text-sm text-lb-muted">
								{copy.jobColumns.available}
								<time datetime={summary.expiresAt}>{formatUtc(summary.expiresAt)}</time>
							</span>
						{/if}
						<span class="ml-auto flex flex-wrap gap-2">
							{#if state.key === 'completed'}
								<Button
									size="sm"
									variant="primary"
									href={exportDownloadHref(datasetId, job.id)}
									download
									aria-label={copy.downloadExport(
										summary
											? copy.jobContents(summary.images, summary.objects, summary.omitted)
											: job.id
									)}
								>
									{copy.download}
								</Button>
							{/if}
							{#if job === active}
								<ActionButton id="cancelExport" size="sm" showShortcut={false} />
							{/if}
							{#if !running(job)}
								<Button
									size="sm"
									variant="quiet"
									aria-expanded={open === job.id}
									aria-label={copy.detailsFor(job.id)}
									onclick={() => (open = open === job.id ? null : job.id)}
								>
									{copy.details}
								</Button>
							{/if}
						</span>
					</div>
					{#if open === job.id}
						<ExportDetails {datasetId} jobId={job.id} />
					{/if}
				</li>
			{/each}
		</ul>
	{:else}
		<p class="text-sm text-lb-muted" role="status">{copy.loading}</p>
	{/if}
</section>

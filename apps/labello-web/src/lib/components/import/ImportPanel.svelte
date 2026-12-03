<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import { useApi, useShell } from '#lib/app-context.js';
	import type {
		ImportAuthority,
		ImportCompatibilityPolicies,
		ImportProfile
	} from '#lib/api/contract.js';
	import { failureOf, newOperationId, statusOf, unwrap } from '#lib/api/errors.js';
	import { useFeedback } from '#lib/feedback/feedback.svelte.js';
	import { chosenFolder, rememberFolder } from '#lib/import/chosen.js';
	import type { Folder } from '#lib/import/folder.js';
	import { ImportForm, importProfiles, type FormProblem } from '#lib/import/form.svelte.js';
	import { workerHasher } from '#lib/import/hashing.js';
	import { FolderUpload } from '#lib/import/upload.svelte.js';
	import { queryKeys } from '#lib/query.js';
	import {
		formatBytes,
		formatCount,
		humanize,
		importPanel as copy,
		newDataset
	} from '#lib/strings/en.js';
	import { Field, Input, Select } from '#lib/components/ui/field/index.js';
	import { Segmented } from '#lib/components/ui/segmented/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import Notice from '#lib/components/data/Notice.svelte';
	import FolderPicker from './FolderPicker.svelte';

	/**
	 * One import as one panel (decision U1): the upload runs in the background
	 * while the user fills in the settings, every change is checked against the
	 * uploaded files, and Import is the only action. Nothing here is a step.
	 */
	let { jobId }: { jobId: string } = $props();

	const api = useApi();
	const shell = useShell();
	const feedback = useFeedback();
	const queries = useQueryClient();
	const userId = $derived(
		shell.session?.kind === 'signedIn' ? shell.session.info.account.userId : ''
	);

	// --- the job ------------------------------------------------------------------------
	let cancelling = $state(false);
	let cancelFailed = $state(false);
	const job = createQuery(() => ({
		queryKey: [...queryKeys.jobs(userId), jobId],
		queryFn: async () => unwrap(await api.jobs.get(jobId)),
		enabled: !!userId,
		retry: (count: number, error: Error) => statusOf(failureOf(error)) !== 404 && count < 2,
		refetchInterval: () => (cancelling ? 1000 : false)
	}));
	const outcome = $derived(job.data?.outcome ?? null);
	const missing = $derived(job.isError && statusOf(failureOf(job.error)) === 404);
	$effect(() => {
		if (outcome && cancelling) cancelling = false;
	});

	// --- the form and the upload ----------------------------------------------------------
	const form = untrack(() => new ImportForm(jobId, api.imports, chosenFolder(jobId)?.name ?? ''));
	let folder = $state<Folder | undefined>(untrack(() => chosenFolder(jobId)));
	let upload = $state<FolderUpload | null>(null);
	let restored = $state(false);
	let detectFailed = $state(false);

	function begin(chosen: Folder, resume: boolean) {
		upload?.stop();
		folder = chosen;
		rememberFolder(jobId, chosen);
		if (!form.provenance) form.provenance = `Browser folder “${chosen.name}”`;
		const next = new FolderUpload(
			jobId,
			chosen.entries,
			api.imports,
			workerHasher(),
			newOperationId
		);
		upload = next;
		void next.start(resume).then(() => {
			if (next === upload && next.done) void sourceReady();
		});
	}

	async function sourceReady() {
		form.sourceReady = true;
		if (!form.detection) {
			const detection = await api.imports.detection(jobId);
			detectFailed = !detection.ok;
			if (detection.ok) form.detect(detection.value);
		}
		await form.settle();
	}

	// A saved draft means the source was sealed by an earlier check: no folder needed.
	void (async () => {
		const saved = await api.imports.draft(jobId);
		if (saved.ok) {
			form.adopt(saved.value);
			upload?.stop();
			upload = null;
			await sourceReady();
		} else if (folder && !upload) {
			begin(folder, false);
		}
		restored = true;
	})();
	onDestroy(() => upload?.stop());

	// Every change is checked shortly after the user stops typing.
	$effect(() => {
		const key = form.key;
		if (!form.checkable || form.checkedKey === key) return;
		const timer = setTimeout(() => {
			void form.check().then(() => form.settle());
		}, 400);
		return () => clearTimeout(timer);
	});

	$effect(() => {
		const published = form.published;
		if (!published) return;
		untrack(() => {
			shell.refreshCatalog();
			void queries.invalidateQueries({ queryKey: queryKeys.jobs(userId) });
			feedback.toast(copy.published(form.name.trim()));
			void goto(resolve('/datasets/[datasetId]', { datasetId: published.datasetId }));
		});
	});

	// --- actions ------------------------------------------------------------------------
	const open = $derived(!outcome && !missing && !cancelling && form.commitState !== 'published');
	const busy = $derived(form.commitState === 'waiting' || form.commitState === 'committing');
	const reason = $derived.by(() => {
		if (!open) return undefined;
		const blocked = form.blockedBy;
		// Import may be chosen while the upload or the check runs: it waits for them.
		if (!blocked || blocked === 'upload' || blocked === 'checking') return undefined;
		return copy.blocked[blocked];
	});
	offerAction('importDataset', {
		run: () => void form.submit(),
		enabled: () => open && !busy && !reason && !!form.detection,
		disabledReason: () => reason
	});
	offerAction('cancelImport', {
		run: () => void cancel(),
		enabled: () => open && !busy && !!job.data?.cancelable,
		disabledReason: () => undefined
	});

	async function cancel() {
		cancelFailed = false;
		upload?.stop();
		const answer = await api.jobs.cancel(jobId);
		if (!answer.ok) {
			cancelFailed = true;
			return;
		}
		cancelling = !answer.value.outcome;
		queries.setQueryData([...queryKeys.jobs(userId), jobId], answer.value);
	}

	// --- view helpers ---------------------------------------------------------------------
	const problems = $derived(new Set(form.problems));
	const shown = (problem: FormProblem) =>
		problems.has(problem) && (form.commitState !== 'idle' || touched)
			? newDataset.problems[problem]
			: undefined;
	let touched = $state(false);
	const available = $derived(
		importProfiles.filter((profile) =>
			form.detection?.descriptors.some((entry) => entry.profile === profile)
		)
	);
	const yolo = $derived(form.profile.startsWith('ultralytics_yolo'));
	const mappings = $derived(
		form.draft && form.draft.profile === form.profile ? form.draft.mappings.categoryMappings : []
	);
	const diagnostics = $derived(form.draft?.diagnostics ?? []);
	const summary = $derived(form.current ? form.draft?.summary : undefined);
	const progressText = $derived.by(() => {
		if (!upload) return undefined;
		if (upload.phase === 'hashing')
			return copy.upload.hashing(formatBytes(upload.hashedBytes), formatBytes(upload.totalBytes));
		if (upload.phase === 'registering') return copy.upload.registering;
		if (upload.phase === 'uploading')
			return copy.upload.uploading(
				formatBytes(upload.uploadedBytes),
				formatBytes(upload.totalBytes)
			);
		if (upload.phase === 'done') return copy.upload.done;
		return undefined;
	});
	const fraction = $derived(
		!upload || !upload.totalBytes
			? 0
			: upload.phase === 'hashing'
				? upload.hashedBytes / upload.totalBytes / 2
				: 0.5 + upload.uploadedBytes / upload.totalBytes / 2
	);
	const checkText = $derived(
		form.checking || (form.checkable && form.checkedKey !== form.key)
			? copy.checking
			: form.checkFailure
				? copy.checkFailed
				: form.current
					? copy.checked
					: copy.unchecked
	);
	const choose = (field: keyof ImportCompatibilityPolicies, value: string) =>
		form.choose(field, value);
</script>

<svelte:head><title>{copy.title} · Labello</title></svelte:head>

<section
	class="mx-auto flex w-full max-w-[72rem] flex-col gap-8 px-4 py-10 sm:px-6"
	aria-labelledby="import-title"
	data-testid="import-panel"
>
	<div class="flex flex-col gap-2">
		<a href={resolve('/datasets/new')} class="w-fit text-sm text-lb-muted hover:text-lb-signal">
			← {newDataset.title}
		</a>
		<h1 id="import-title" class="text-3xl font-extrabold tracking-[-0.02em]">{copy.title}</h1>
	</div>

	{#if missing}
		<Notice state="danger" {...copy.missing}>
			{#snippet actions()}<Button href={resolve('/datasets/new')}>
					{copy.cancel.startAgain}
				</Button>{/snippet}
		</Notice>
	{:else if outcome === 'cancelled'}
		<Notice state="pending" {...copy.cancel.done}>
			{#snippet actions()}<Button href={resolve('/datasets/new')}>
					{copy.cancel.startAgain}
				</Button>{/snippet}
		</Notice>
	{:else if outcome === 'completed' && form.commitState !== 'published'}
		<Notice state="complete" {...copy.finished}>
			{#snippet actions()}
				{#if job.data?.dataset}
					<Button
						variant="primary"
						href={resolve('/datasets/[datasetId]', { datasetId: job.data.dataset })}
					>
						{copy.openDataset}
					</Button>
				{/if}
				<Button href={resolve('/datasets/new')}>{copy.cancel.startAgain}</Button>
			{/snippet}
		</Notice>
	{:else if outcome}
		<Notice state="danger" {...copy.failedJob}>
			{#snippet actions()}<Button href={resolve('/datasets/new')}>
					{copy.cancel.startAgain}
				</Button>{/snippet}
		</Notice>
	{:else}
		<div class="grid gap-10 lg:grid-cols-[minmax(0,1fr)_20rem]">
			<div class="flex min-w-0 flex-col gap-10">
				<!-- The folder and its upload -->
				<section aria-labelledby="import-folder" class="flex flex-col gap-3">
					<h2 id="import-folder" class="text-xl font-bold">{newDataset.folder.location}</h2>
					{#if folder}
						<p>
							<b class="font-mono">{folder.name}</b> · {copy.folderSummary(
								folder.images,
								folder.labelFiles,
								folder.descriptors
							)}
						</p>
						{#if folder.skippedHidden}
							<p class="text-sm text-lb-muted">{copy.hidden(folder.skippedHidden)}</p>
						{/if}
					{/if}
					{#if upload && upload.phase !== 'idle'}
						<div class="flex max-w-[40rem] flex-col gap-2" data-testid="upload">
							<div
								class="h-2 overflow-hidden rounded-pill bg-lb-sunken"
								role="progressbar"
								aria-label={copy.upload.registering}
								aria-valuemin={0}
								aria-valuemax={100}
								aria-valuenow={Math.round(fraction * 100)}
								aria-valuetext={progressText}
							>
								<div
									class="h-full bg-lb-done-2 transition-[width]"
									class:bg-lb-done-3={upload.done}
									style:width="{upload.done ? 100 : fraction * 100}%"
								></div>
							</div>
							<p class="text-sm" role="status">{progressText ?? ''}</p>
						</div>
					{/if}
					{#if upload?.phase === 'failed' && upload.problem}
						<p class="text-sm text-lb-danger" role="alert">
							{copy.upload.problems[upload.problem]}
						</p>
						<div class="flex flex-wrap gap-2">
							{#if upload.problem === 'unreachable'}
								<Button onclick={() => void upload?.start(true)}>{copy.upload.retry}</Button>
							{/if}
							<FolderPicker
								label={newDataset.folder.chooseAgain}
								onfolder={(chosen: Folder) => begin(chosen, true)}
							/>
						</div>
					{/if}
					{#if restored && !upload && !form.sourceReady}
						<Notice state="warning" level={3} {...copy.upload.reselect}>
							{#snippet actions()}
								<FolderPicker
									variant="primary"
									onfolder={(chosen: Folder) => begin(chosen, true)}
								/>
							{/snippet}
						</Notice>
					{/if}
				</section>

				<!-- What the dataset is called and what the folder holds -->
				<section aria-labelledby="import-dataset" class="flex flex-col gap-5">
					<h2 id="import-dataset" class="text-xl font-bold">{copy.dataset}</h2>
					<div class="grid max-w-[40rem] gap-4 sm:grid-cols-2">
						<Field label={newDataset.name} error={shown('nameMissing')}>
							{#snippet control(attrs)}
								<Input
									{...attrs}
									value={form.name}
									oninput={(event: Event) =>
										form.setName((event.currentTarget as HTMLInputElement).value)}
								/>
							{/snippet}
						</Field>
						<Field
							label={newDataset.id}
							help={newDataset.idHelp}
							error={(form.idTaken ? newDataset.problems.idTaken : undefined) ??
								shown('idMissing') ??
								shown('idUnsafe') ??
								shown('idTooLong')}
						>
							{#snippet control(attrs)}
								<Input
									{...attrs}
									class="font-mono"
									value={form.datasetId}
									oninput={(event: Event) =>
										form.setDatasetId((event.currentTarget as HTMLInputElement).value)}
								/>
							{/snippet}
						</Field>
					</div>
					{#if form.detection}
						{#if available.length}
							<div class="flex flex-wrap items-end gap-6">
								{#if available.length > 1}
									<Field label={copy.format} class="w-64">
										{#snippet control(attrs)}
											<Select
												{...attrs}
												value={form.profile}
												onchange={(event: Event) =>
													form.setProfile(
														(event.currentTarget as HTMLSelectElement).value as ImportProfile
													)}
											>
												{#each available as profile (profile)}
													<option value={profile}>{copy.profiles[profile]}</option>
												{/each}
											</Select>
										{/snippet}
									</Field>
								{:else}
									<p data-testid="detected">
										{copy.found(
											copy.profiles[form.profile] ?? form.profile,
											yolo ? [] : form.splits
										)}
									</p>
								{/if}
								{#if yolo && form.splits.length}
									<fieldset class="flex flex-col gap-2">
										<legend class="mb-2 text-sm font-semibold">{copy.splits}</legend>
										<div class="flex flex-wrap gap-x-5">
											{#each form.splits as split (split)}
												<label class="flex min-h-11 items-center gap-2">
													<input
														type="checkbox"
														class="size-5 accent-[var(--lb-signal)]"
														checked={form.selectedSplits.includes(split)}
														onchange={(event) => {
															const on = event.currentTarget.checked;
															form.selectedSplits = on
																? [...form.selectedSplits, split]
																: form.selectedSplits.filter((entry) => entry !== split);
														}}
													/>
													<span class="font-mono">{split}</span>
												</label>
											{/each}
										</div>
										{#if shown('noSplit')}
											<p class="text-sm text-lb-danger">{shown('noSplit')}</p>
										{/if}
									</fieldset>
								{/if}
							</div>
						{:else}
							<Notice state="danger" level={3} {...copy.noDescriptor}>
								{#snippet actions()}
									<FolderPicker
										label={newDataset.folder.chooseAgain}
										onfolder={(chosen: Folder) => begin(chosen, true)}
									/>
								{/snippet}
							</Notice>
						{/if}
					{:else if form.sourceReady && detectFailed}
						<p class="text-sm text-lb-danger" role="alert">{copy.checkFailed}</p>
					{:else if form.sourceReady}
						<p class="text-sm text-lb-muted" role="status">{copy.detecting}</p>
					{/if}
				</section>

				<!-- How much to trust the labels -->
				<section aria-labelledby="import-labels" class="flex flex-col gap-4">
					<h2 id="import-labels" class="text-xl font-bold">{copy.labels}</h2>
					<Segmented
						label={copy.labels}
						hideLabel
						options={[
							{ value: 'needsReview', label: copy.authority.needsReview },
							{ value: 'final', label: copy.authority.final }
						]}
						value={form.authority}
						onValueChange={(value: ImportAuthority) => (form.authority = value)}
					/>
					<p class="-mt-2 max-w-[60ch] text-sm text-lb-muted">
						{form.authority === 'final' ? copy.authority.finalHelp : copy.authority.needsReviewHelp}
					</p>
					<label class="flex max-w-[60ch] items-start gap-3">
						<input
							type="checkbox"
							class="mt-0.5 size-5 shrink-0 accent-[var(--lb-signal)]"
							checked={form.groundTruth}
							onchange={(event) => (form.groundTruth = event.currentTarget.checked)}
						/>
						<span>{copy.groundTruth}</span>
					</label>
					{#if shown('notGroundTruth')}
						<p class="-mt-2 text-sm text-lb-danger">{shown('notGroundTruth')}</p>
					{/if}
					<label class="flex max-w-[60ch] items-start gap-3">
						<input
							type="checkbox"
							class="mt-0.5 size-5 shrink-0 accent-[var(--lb-signal)]"
							checked={form.exhaustive}
							onchange={(event) => (form.exhaustive = event.currentTarget.checked)}
						/>
						<span>{copy.exhaustive}</span>
					</label>
					{#if shown('finalNeedsExhaustive')}
						<p class="-mt-2 text-sm text-lb-danger">{shown('finalNeedsExhaustive')}</p>
					{/if}
					<Field
						label={copy.provenance}
						help={copy.provenanceHelp}
						error={shown('provenanceMissing')}
						class="max-w-[40rem]"
					>
						{#snippet control(attrs)}
							<Input
								{...attrs}
								value={form.provenance}
								oninput={(event: Event) =>
									(form.provenance = (event.currentTarget as HTMLInputElement).value)}
							/>
						{/snippet}
					</Field>
				</section>

				<!-- Classes -->
				<section aria-labelledby="import-classes" class="flex flex-col gap-3">
					<h2 id="import-classes" class="text-xl font-bold">{copy.classes}</h2>
					<p class="max-w-[60ch] text-sm text-lb-muted">{copy.classesHelp}</p>
					{#if mappings.length}
						<div class="overflow-x-auto">
							<table class="w-full min-w-[28rem] text-sm">
								<caption class="sr-only">{copy.classesCaption}</caption>
								<thead class="text-left text-lb-muted">
									<tr class="border-b border-lb-rule">
										<th scope="col" class="py-2 pr-3 font-semibold">{copy.columns.include}</th>
										<th scope="col" class="py-2 pr-3 font-semibold">{copy.columns.source}</th>
										<th scope="col" class="py-2 pr-3 font-semibold">{copy.columns.name}</th>
										<th scope="col" class="py-2 font-semibold">{copy.columns.color}</th>
									</tr>
								</thead>
								<tbody>
									{#each mappings as row (row.sourceCategoryKey)}
										{@const edit = form.categoryEdits[row.sourceCategoryKey] ?? {}}
										{@const name = edit.className ?? row.className}
										<tr class="border-b border-lb-rule">
											<td class="py-1 pr-3">
												<input
													type="checkbox"
													class="size-5 accent-[var(--lb-signal)]"
													aria-label={copy.includeClass(row.sourceCategoryKey)}
													checked={edit.selected ?? row.selected}
													onchange={(event) =>
														form.editCategory(row.sourceCategoryKey, {
															selected: event.currentTarget.checked
														})}
												/>
											</td>
											<td class="py-1 pr-3 font-mono">{row.sourceCategoryKey}</td>
											<td class="py-1 pr-3">
												<input
													class="h-9 w-full min-w-32 rounded-control border border-lb-rule bg-lb-surface px-2"
													aria-label={copy.className(row.sourceCategoryKey)}
													value={name}
													onchange={(event) =>
														form.editCategory(row.sourceCategoryKey, {
															className: event.currentTarget.value
														})}
												/>
											</td>
											<td class="py-1">
												<input
													type="color"
													class="h-9 w-12 rounded-control border border-lb-rule bg-lb-surface"
													aria-label={copy.classColor(name)}
													value={edit.color ?? row.color}
													onchange={(event) =>
														form.editCategory(row.sourceCategoryKey, {
															color: event.currentTarget.value
														})}
												/>
											</td>
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					{:else}
						<p class="text-sm text-lb-muted">{copy.classesPending}</p>
					{/if}
				</section>

				<!-- Findings -->
				<section aria-labelledby="import-findings" class="flex flex-col gap-3">
					<h2 id="import-findings" class="text-xl font-bold">{copy.findings}</h2>
					{#if !diagnostics.length}
						<p class="text-sm text-lb-muted">{form.draft ? copy.noFindings : copy.unchecked}</p>
					{:else}
						<ul class="flex flex-col border-t border-lb-rule" data-testid="findings">
							{#each diagnostics as finding (finding.id)}
								<li class="flex flex-col gap-3 border-b border-lb-rule py-4">
									<p class="flex items-baseline gap-2">
										<span
											class={finding.blocking ? 'font-semibold text-lb-danger' : 'font-semibold'}
										>
											{copy.findingCount(finding.count, finding.consequence)}
										</span>
										<span class="font-mono text-xs text-lb-muted">{finding.id}</span>
									</p>
									{#if finding.option}
										{@const option = finding.option}
										<Field label={copy.choice(option.field)} class="max-w-[24rem]">
											{#snippet control(attrs)}
												<Select
													{...attrs}
													value={form.compatibility[option.field] ??
														form.draft?.mappings.compatibility?.[option.field] ??
														''}
													onchange={(event: Event) =>
														choose(option.field, (event.currentTarget as HTMLSelectElement).value)}
												>
													<option value="" disabled>—</option>
													{#each option.choices as choice (choice)}
														<option value={choice}>{humanize(choice)}</option>
													{/each}
												</Select>
											{/snippet}
										</Field>
									{/if}
									{#if finding.requiresAcknowledgement}
										<label class="flex items-start gap-3">
											<input
												type="checkbox"
												class="mt-0.5 size-5 shrink-0 accent-[var(--lb-signal)]"
												checked={!!form.acknowledged[finding.id]}
												onchange={(event) =>
													form.acknowledge(finding.id, event.currentTarget.checked)}
											/>
											<span>{copy.acknowledge}</span>
										</label>
									{/if}
								</li>
							{/each}
						</ul>
					{/if}
				</section>
			</div>

			<!-- The summary and the one action -->
			<aside
				class="flex flex-col gap-4 self-start border-t-4 border-lb-ink pt-4 lg:sticky lg:top-4"
				aria-labelledby="import-summary"
			>
				<h2 id="import-summary" class="text-xl font-bold">{copy.summary}</h2>
				<dl class="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm" data-testid="summary">
					{#each Object.entries(copy.summaryRows) as [key, label] (key)}
						<dt class="text-lb-muted">{label}</dt>
						<dd class="text-right font-semibold tabular-nums">
							{summary ? formatCount(summary[key as keyof typeof summary]) : '—'}
						</dd>
					{/each}
				</dl>
				<p class="text-sm text-lb-muted" role="status" data-testid="check-state">{checkText}</p>
				{#if form.commitState === 'changed'}
					<Notice state="warning" level={3} {...copy.changed} />
				{/if}
				{#if form.commitState === 'failed'}
					<p class="text-sm text-lb-danger" role="alert">{copy.commitFailed}</p>
				{/if}
				<div class="flex flex-col gap-2">
					<ActionButton
						id="importDataset"
						variant="primary"
						{busy}
						showShortcut={false}
						data-testid="import-action"
					/>
					{#if form.commitState === 'waiting'}
						<p class="text-sm" role="status">{copy.waiting}</p>
					{:else if form.commitState === 'committing'}
						<p class="text-sm" role="status">{copy.committing}</p>
					{:else if form.blockedBy === 'upload' || form.blockedBy === 'checking'}
						<p class="text-sm text-lb-muted">{copy.blocked[form.blockedBy]}</p>
					{/if}
				</div>
				<div class="flex flex-col gap-2 border-t border-lb-rule pt-4">
					<ActionButton id="cancelImport" variant="quiet" showShortcut={false} />
					{#if cancelling}
						<p class="text-sm" role="status">{copy.cancel.pending}</p>
					{/if}
					{#if cancelFailed}
						<p class="text-sm text-lb-danger" role="alert">{copy.cancel.failed}</p>
					{/if}
				</div>
			</aside>
		</div>
	{/if}
</section>

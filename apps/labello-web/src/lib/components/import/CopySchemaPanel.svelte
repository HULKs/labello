<script lang="ts">
	import { onDestroy } from 'svelte';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import { useApi, useShell } from '#lib/app-context.js';
	import type { ApiFailure } from '#lib/api/client.js';
	import type { SchemaPreview } from '#lib/api/contract.js';
	import { staleRevision, unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { useFeedback } from '#lib/feedback/feedback.svelte.js';
	import { datasetIdProblem, slugify } from '#lib/import/folder.js';
	import { newDataset as copy } from '#lib/strings/en.js';
	import { Field, Input, Select } from '#lib/components/ui/field/index.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import Notice from '#lib/components/data/Notice.svelte';

	/**
	 * Copy schema: classes and workflows of a dataset the user administers,
	 * pinned to the previewed revision. A source that changed before creation
	 * is previewed again silently and only a different schema asks again.
	 */
	let { empty = false, busy = $bindable(false) }: { empty?: boolean; busy?: boolean } = $props();
	let closed = false;
	onDestroy(() => (closed = true));
	const api = useApi();
	const shell = useShell();
	const feedback = useFeedback();
	const queries = useQueryClient();
	const account = new DatasetView(shell, () => '');

	const sources = $derived(
		(shell.catalog ?? []).filter((entry) => entry.roles.includes('data_admin'))
	);
	let source = $state('');
	let name = $state('');
	let datasetId = $state('');
	let idEdited = $state(false);

	let failure = $state<ApiFailure | null>(null);
	let idTaken = $state(false);
	let changed = $state(false);

	const preview = createQuery(() => ({
		queryKey: [...new DatasetView(shell, () => source).key('schema-preview')],
		queryFn: async () => unwrap(await api.schemas.schemaPreview(source)),
		enabled: !!account.userId && !!source,
		staleTime: 0
	}));

	const idProblem = $derived(datasetIdProblem(datasetId.trim()));
	const nameError = $derived(name.trim() ? undefined : copy.problems.nameMissing);
	const idError = $derived(
		idTaken
			? copy.problems.idTaken
			: idProblem === 'empty'
				? copy.problems.idMissing
				: idProblem === 'unsafe'
					? copy.problems.idUnsafe
					: idProblem === 'tooLong'
						? copy.problems.idTooLong
						: undefined
	);
	let touched = $state(false);

	const schemaOf = (value: SchemaPreview | undefined) =>
		JSON.stringify([value?.labelClasses ?? [], value?.tasks ?? []]);

	async function create() {
		touched = true;
		if (busy || (!empty && !preview.data) || nameError || idError) return;
		busy = true;
		failure = null;
		changed = false;
		const owner = account.userId;
		try {
			let pinned = preview.data;
			// Edits made while this runs belong to the next attempt.
			const request = {
				datasetId: datasetId.trim(),
				name: name.trim(),
				adminUserId: owner,
				sourceDatasetId: source
			};
			for (let attempt = 0; attempt < 2; attempt += 1) {
				if (closed || account.userId !== request.adminUserId) return;
				const answer = empty
					? await api.schemas.create({
							name: request.name,
							datasetId: request.datasetId,
							adminUserId: request.adminUserId
						})
					: await api.schemas.copySchema({
							...request,
							sourceRevision: pinned!.sourceRevision
						});
				if (closed || account.userId !== request.adminUserId) return;
				if (answer.ok) {
					shell.refreshCatalog();
					feedback.toast(copy.copy.created(request.name));
					await goto(
						resolve('/datasets/[datasetId]', {
							datasetId: typeof answer.value === 'string' ? answer.value : answer.value.datasetId
						})
					);
					return;
				}
				if (!empty && staleRevision(answer.failure)) {
					const reread = await api.schemas.schemaPreview(request.sourceDatasetId);
					if (closed || account.userId !== request.adminUserId) return;
					if (!reread.ok) {
						failure = reread.failure;
						return;
					}
					const latest = reread.value;
					if (schemaOf(latest) !== schemaOf(pinned)) {
						changed = true;
						void preview.refetch();
						return;
					}
					pinned = latest;
					continue;
				}
				if (
					answer.failure.kind === 'rejected' &&
					(answer.failure.envelope.fieldErrors.some((field) => field.path === 'datasetId') ||
						(empty && answer.failure.status === 409))
				) {
					idTaken = true;
					return;
				}
				failure = answer.failure;
				return;
			}
			changed = true;
		} finally {
			busy = false;
			if (!closed && account.userId === owner)
				void queries.invalidateQueries({ queryKey: [...account.key()].slice(0, 3) });
		}
	}

	offerAction('createDataset', {
		run: () => void create(),
		enabled: () => (empty || !!preview.data) && !busy && !nameError && !idError,
		disabledReason: () =>
			!empty && !source
				? copy.copy.chooseSource
				: !empty && !preview.data
					? undefined
					: (nameError ?? idError ?? undefined)
	});
</script>

<div class="flex flex-col gap-6" data-testid="copy-schema">
	{#if !empty && !sources.length}
		<p class="text-sm text-lb-muted">{copy.copy.noSources}</p>
	{:else}
		{#if !empty}<Field label={copy.copy.source} class="max-w-[28rem]">
				{#snippet control(attrs)}
					<Select
						{...attrs}
						disabled={busy}
						value={source}
						onchange={(event: Event) => {
							source = (event.currentTarget as HTMLSelectElement).value;
							changed = false;
						}}
					>
						<option value="" disabled>{copy.copy.chooseSource}</option>
						{#each sources as entry (entry.datasetId)}
							<option value={entry.datasetId}>{entry.name}</option>
						{/each}
					</Select>
				{/snippet}
			</Field>
		{/if}{#if preview.data}
			<section aria-labelledby="copy-preview" class="flex flex-col gap-2">
				<h2 id="copy-preview" class="text-lg font-bold">{copy.copy.preview}</h2>
				<p class="text-sm">
					{copy.copy.classes(preview.data.labelClasses.length)} · {copy.copy.workflows(
						preview.data.tasks.length
					)}
				</p>
				<ul class="flex flex-wrap gap-2" aria-label={copy.copy.preview}>
					{#each preview.data.labelClasses as entry (entry.classId)}
						<li
							class="flex items-center gap-2 rounded-pill border border-lb-rule px-3 py-1 text-sm"
						>
							<span class="size-3 rounded-full" style:background={entry.color} aria-hidden="true"
							></span>{entry.name}
						</li>
					{/each}
				</ul>
				<ul class="text-sm text-lb-muted">
					{#each preview.data.tasks as task (task.taskId)}
						<li>{task.name}</li>
					{/each}
				</ul>
				<p class="text-sm text-lb-muted">{copy.copy.images}</p>
			</section>
		{:else if preview.isError}
			<p class="text-sm text-lb-danger" role="alert">{copy.copy.previewFailed}</p>
		{/if}
		{#if changed}
			<Notice state="warning" level={3} {...copy.copy.changed} />
		{/if}
		<div class="grid max-w-[40rem] gap-4 sm:grid-cols-2">
			<Field label={copy.name} error={touched ? nameError : undefined}>
				{#snippet control(attrs)}
					<Input
						{...attrs}
						disabled={busy}
						value={name}
						oninput={(event: Event) => {
							name = (event.currentTarget as HTMLInputElement).value;
							if (!idEdited) datasetId = slugify(name);
							idTaken = false;
						}}
					/>
				{/snippet}
			</Field>
			<Field label={copy.id} help={copy.idHelp} error={touched || idTaken ? idError : undefined}>
				{#snippet control(attrs)}
					<Input
						{...attrs}
						class="font-mono"
						disabled={busy}
						value={datasetId}
						oninput={(event: Event) => {
							datasetId = (event.currentTarget as HTMLInputElement).value;
							idEdited = true;
							idTaken = false;
						}}
					/>
				{/snippet}
			</Field>
		</div>
		{#if failure}
			<p class="text-sm text-lb-danger" role="alert">{copy.copy.failed}</p>
		{/if}
		<div>
			<ActionButton id="createDataset" variant="primary" {busy} showShortcut={false} />
		</div>
	{/if}
</div>

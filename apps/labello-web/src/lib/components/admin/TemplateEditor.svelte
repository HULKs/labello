<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { useQueryClient } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { useConfiguration } from '#lib/admin/configuration-editor.svelte.js';
	import { same, suits } from '#lib/admin/configuration.js';
	import { editableLayout, templateChange, type TemplateLayout } from '#lib/admin/template.js';
	import type { PoseTemplateRead } from '#lib/api/contract.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox, Input } from '#lib/components/ui/field/index.js';
	import PointsEditor from './PointsEditor.svelte';
	let { datasetId, taskId, path }: { datasetId: string; taskId: string; path: string } = $props();
	const api = useApi(),
		shell = useShell(),
		queries = useQueryClient(),
		dataset = new DatasetView(shell, () => datasetId),
		configuration = useConfiguration();
	const lifetime = new AbortController();
	let read = $state.raw<PoseTemplateRead>(),
		draft = $state<TemplateLayout>(),
		busy = $state(false),
		message = $state(''),
		needsReload = $state(false),
		checkedConfiguration = $state<string>();
	let assessment = $derived(read && draft ? templateChange(read, draft) : {}),
		change = $derived(assessment.change);
	let accepted = $state('');
	const identity = $derived(JSON.stringify([read?.expectedRevision, read?.currentPin, change]));
	$effect(() => {
		if (accepted && accepted !== identity) accepted = '';
	});
	const incompatible = $derived.by(() => {
		const config = configuration().baseline;
		const task = config?.tasks.find((t) => t.taskId === taskId);
		if (!task || !config || change?.kind !== 'revision') return false;
		const edited = { ...task, skeleton: change.layout };
		return config.prelabelConfigs.some(
			(m) => task.prelabelConfigIds.includes(m.configId) && !suits(m, edited)
		);
	});
	const available = $derived(
		!incompatible &&
			dataset.isAdmin &&
			!configuration().dirty &&
			!configuration().saving &&
			configuration().baseline?.expectedRevision === checkedConfiguration &&
			!busy &&
			!needsReload &&
			!!change &&
			(change.kind === 'presentation' || accepted === identity)
	);
	function install(value: PoseTemplateRead) {
		checkedConfiguration = configuration().baseline?.expectedRevision;
		read = value;
		draft = editableLayout(value);
		accepted = '';
		needsReload = !draft;
	}
	async function load() {
		if (busy || !dataset.isAdmin) return;
		busy = true;
		message = '';
		const result = await api.templates.read(datasetId, taskId, lifetime.signal);
		if (lifetime.signal.aborted) return;
		busy = false;
		if (result.ok) {
			install(result.value);
			if (!draft) message = 'Current layout unavailable.';
		} else {
			needsReload = true;
			message = 'Template unavailable. Reload to try again.';
		}
	}
	$effect(() => {
		const revision = configuration().baseline?.expectedRevision;
		if (
			read &&
			revision &&
			revision !== checkedConfiguration &&
			!configuration().dirty &&
			!configuration().saving &&
			!busy &&
			!needsReload &&
			dataset.isAdmin
		) {
			if (revision === read.expectedRevision) {
				// The template receipt already verified this configuration revision.
				checkedConfiguration = revision;
			} else {
				void refreshRevision(revision);
			}
		}
	});
	async function refreshRevision(revision: string) {
		const previous = read;
		checkedConfiguration = revision;
		busy = true;
		accepted = '';
		const result = await api.templates.read(datasetId, taskId, lifetime.signal);
		if (lifetime.signal.aborted) return;
		busy = false;
		if (
			result.ok &&
			previous &&
			same(result.value.currentPin, previous.currentPin) &&
			same(result.value.history, previous.history)
		) {
			// Only the surrounding configuration changed. Keep the staged template.
			read = result.value;
			message =
				'Configuration updated. Your template edits are preserved. Review them before saving.';
		} else {
			needsReload = true;
			message = result.ok
				? 'The template changed. Reload the current template before editing again.'
				: 'Current template could not be verified. Reload to try again.';
		}
	}
	async function save() {
		if (!available || !read || !change) return;
		busy = true;
		message = '';
		const result = await api.templates.save(
			datasetId,
			taskId,
			{ expectedRevision: read.expectedRevision, expectedPin: read.currentPin, change },
			lifetime.signal
		);
		if (lifetime.signal.aborted) return;
		busy = false;
		accepted = '';
		if (result.ok) {
			install(result.value);
			message = 'Template saved.';
			void queries.invalidateQueries({ queryKey: dataset.key() });
			return;
		}
		if (result.failure.kind === 'rejected' && result.failure.envelope.code === 'validation') {
			message = result.failure.envelope.fieldErrors.some((e) => e.code === 'incompatibleModel')
				? 'A bound model is incompatible with this layout. Update the binding before saving.'
				: 'The server refused this layout or mapping. Check the points and connections.';
			return;
		}
		needsReload = true;
		message =
			result.failure.kind === 'rejected' && result.failure.status === 409
				? 'The configuration or template changed. Reload the current template before editing again.'
				: 'Save could not be confirmed. Reload to see the current template.';
		if (result.failure.kind === 'rejected' && [401, 403].includes(result.failure.status))
			shell.refreshCatalog();
	}
	onMount(() => {
		void load();
	});
	onDestroy(() => lifetime.abort());
</script>

<section class="min-w-0 space-y-4 lg:col-span-2" aria-label="Pose template">
	<h3 class="font-bold">Pose template</h3>
	{#if message && (message !== 'Template saved.' || (!change && !assessment.problem))}<p
			role="status"
		>
			{message}
		</p>{/if}
	{#if needsReload}<Button onclick={load} disabled={busy}>Reload current template</Button>{/if}
	{#if draft && read}
		<p class="text-sm text-lb-muted">
			Revision {read.history.revisions.length}. Existing poses and drafts keep their recorded
			layout.
		</p>
		<fieldset disabled={busy || needsReload} class="min-w-0 space-y-4">
			<PointsEditor layout={draft} {path} pinned={false} />
			<details>
				<summary class="cursor-pointer py-3 font-semibold">Point presentation</summary>
				{#each draft.keypoints as point, i (i)}
					<fieldset class="mt-3 grid min-w-0 gap-2 sm:grid-cols-3">
						<legend class="font-semibold">{point.name}</legend>
						<label>Display label<Input placeholder={point.name} bind:value={point.label} /></label>
						<label>Description<Input bind:value={point.description} /></label>
						<label>Color<Input placeholder="#RRGGBB" bind:value={point.color} /></label>
						{#if point.label !== undefined || point.description || point.color}<Button
								onclick={() => {
									delete point.label;
									delete point.description;
									delete point.color;
								}}
							>
								Clear presentation for {point.name}
							</Button>{/if}
					</fieldset>{/each}
			</details>
			{#if change?.kind === 'revision'}
				<section aria-label="Slot mapping">
					<h4 class="font-semibold">Slot mapping</h4>
					<ul class="text-sm wrap-anywhere">
						{#each Object.entries(change.previous) as [old, dest] (old)}<li>
								{old} → {dest.kind === 'keep' ? dest.slot : 'Drop'}
							</li>{/each}
						{#each change.added as name (name)}<li>Add {name}</li>{/each}
					</ul>
					<Checkbox
						label="Use this mapping for the new revision"
						bind:checked={
							() => accepted === identity, (checked) => (accepted = checked ? identity : '')
						}
					/>
				</section>{/if}
			{#if incompatible}<p role="alert">
					The ordered point IDs must match the bound model, including on disabled workflows. Change
					the model binding or restore the matching points.
				</p>{/if}
			{#if assessment.problem}<p role="alert">{assessment.problem}</p>{/if}
			{#if configuration().dirty}<p>Save or discard the other configuration changes first.</p>{/if}
			<Button variant="primary" disabled={!available} onclick={save}>Save template</Button>
		</fieldset>
	{:else if busy}<p role="status">Loading template…</p>{/if}
</section>

<script lang="ts">
	import { onDestroy } from 'svelte';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { useApi } from '#lib/app-context.js';
	import { unwrap, statusOf } from '#lib/api/errors.js';
	import type { ScopeRequest, PredictionWorkflow } from '#lib/api/contract.js';
	import { queryKeys } from '#lib/query.js';
	import { formatUtc } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import { Field, Select } from '#lib/components/ui/field/index.js';
	let {
		userId,
		datasetId,
		workflows,
		onchanged
	}: { userId: string; datasetId: string; workflows: PredictionWorkflow[]; onchanged: () => void } =
		$props();
	const api = useApi(),
		queries = useQueryClient();
	let kind = $state<ScopeRequest['scope']['kind']>('workflow'),
		action = $state<ScopeRequest['action']>('reset');
	let workflow = $state(''),
		model = $state(''),
		consent = $state<string | null>(null),
		busy = $state(false),
		notice = $state('');
	let closed = false;
	onDestroy(() => {
		closed = true;
	});
	// A change to a dataset job can change the number of whole runs a reset would cancel.
	const prefix = $derived([...queryKeys.dataset(userId, datasetId), 'jobs', 'predictionScopes']);
	const catalogBody: ScopeRequest = { action: 'reset', scope: { kind: 'dataset' } };
	const all = createQuery(() => ({
		queryKey: [...prefix, catalogBody],
		enabled: !!userId,
		queryFn: async ({ signal }) =>
			unwrap(await api.predictions.scope(datasetId, catalogBody, signal))
	}));
	const pairs = $derived(all.data?.scopes ?? []);
	const workflowIds = $derived([...new Set(pairs.map((p) => p.workflowId))]);
	const wid = $derived(workflowIds.includes(workflow) ? workflow : (workflowIds[0] ?? ''));
	const models = $derived([
		...new Set(
			pairs.filter((p) => kind !== 'intersection' || p.workflowId === wid).map((p) => p.configId)
		)
	]);
	const cid = $derived(models.includes(model) ? model : (models[0] ?? ''));
	const scope = $derived.by((): ScopeRequest['scope'] | null => {
		switch (kind) {
			case 'dataset':
				return { kind };
			case 'workflow':
				return wid ? { kind, workflowId: wid } : null;
			case 'model':
				return cid ? { kind, configId: cid } : null;
			case 'intersection':
				return wid && cid ? { kind, workflowId: wid, configId: cid } : null;
		}
	});
	const body = $derived(scope && { action, scope });
	const preview = createQuery(() => {
		const requested = body;
		const id = datasetId;
		return {
			queryKey: [...prefix, requested],
			enabled: !!userId && !!requested,
			queryFn: async ({ signal }) => unwrap(await api.predictions.scope(id, requested!, signal))
		};
	});
	const checked = $derived(!all.isError && !preview.isError && body ? preview.data : undefined);
	const token = $derived(checked ? JSON.stringify([userId, datasetId, body, checked]) : null);
	const shown = $derived(!all.isFetching && !preview.isFetching ? checked : undefined);
	const applicable = $derived(
		shown &&
			(action === 'resume'
				? shown.scopes.some((p) => p.paused)
				: shown.retainedResults > 0 ||
					shown.affectedRuns > 0 ||
					shown.scopes.some((p) => !p.paused))
	);
	const name = (id: string) => workflows.find((w) => w.workflowId === id)?.name ?? id;
	$effect(() => {
		if (consent !== token) consent = null;
	});
	function edited() {
		consent = null;
		notice = '';
	}
	const canApply = $derived(
		!busy && !!shown && !!applicable && !!token && (action !== 'reset' || consent === token)
	);
	offerAction('applyPredictionScope', {
		run: () => void apply(),
		enabled: () => canApply
	});
	async function apply() {
		if (closed || !canApply || !shown || !body) return;
		const captured = { ...body, revision: shown.revision };
		busy = true;
		consent = null;
		notice = '';
		try {
			const result = await api.predictions.changeScope(datasetId, captured);
			if (closed) return;
			notice = result.ok
				? captured.action === 'reset'
					? 'Predictions reset and paused.'
					: 'Prediction preparation resumed.'
				: statusOf(result.failure) === 409
					? 'The scope changed. Review the current counts.'
					: 'The server could not confirm the change. Check the refreshed scope.';
			onchanged();
			await Promise.all([
				queries.invalidateQueries({ queryKey: prefix }),
				queries.invalidateQueries({
					queryKey: [...queryKeys.dataset(userId, datasetId), 'predictions']
				}),
				queries.invalidateQueries({ queryKey: queryKeys.jobs(userId) })
			]);
		} finally {
			busy = false;
		}
	}
</script>

<section aria-labelledby="prediction-scope-heading" class="mt-10 flex max-w-[48rem] flex-col gap-3">
	<h3 id="prediction-scope-heading" class="text-xl font-bold">Prediction preparation</h3>
	{#if all.isError}<p role="alert">Couldn’t load prediction scopes.</p>
		<Button class="self-start" onclick={() => void all.refetch()}>
			Retry scopes
		</Button>{:else if !all.data}<p role="status">Loading prediction scopes…</p>
	{:else if !pairs.length}<p>No workflow and model pairs are available.</p>{:else}
		{@const paused = pairs.filter((p) => p.paused)}
		{#if paused.length}
			<h4 class="font-semibold">Paused scopes</h4>
			<ul>
				{#each paused as p (JSON.stringify([p.workflowId, p.configId]))}<li
						class="border-b border-lb-rule py-2"
					>
						{name(p.workflowId)} · {p.configId}{#if p.runId}
							· Run {p.runId}{/if}{#if p.updatedAt}
							· {formatUtc(p.updatedAt)}{/if}
					</li>{/each}
			</ul>
		{/if}
		<div class="grid gap-3 sm:grid-cols-2">
			<Field label="Action">
				{#snippet control(attrs)}<Select
						{...attrs}
						value={action}
						disabled={busy}
						onchange={(e: Event) => {
							edited();
							action = (e.currentTarget as HTMLSelectElement).value as typeof action;
						}}
					>
						<option value="reset">Reset and pause</option><option value="resume">
							Resume preparation
						</option>
					</Select>{/snippet}
			</Field>
			<Field label="Applies to">
				{#snippet control(attrs)}<Select
						{...attrs}
						value={kind}
						disabled={busy}
						onchange={(e: Event) => {
							edited();
							kind = (e.currentTarget as HTMLSelectElement).value as typeof kind;
						}}
					>
						<option value="dataset">Entire dataset</option><option value="workflow">
							Workflow
						</option><option value="model">Model</option><option value="intersection">
							Workflow and model
						</option>
					</Select>{/snippet}
			</Field>
			{#if kind === 'workflow' || kind === 'intersection'}<Field label="Scope workflow">
					{#snippet control(attrs)}<Select
							{...attrs}
							value={wid}
							disabled={busy}
							onchange={(e: Event) => {
								edited();
								workflow = (e.currentTarget as HTMLSelectElement).value;
							}}
						>
							{#each workflowIds as id (id)}<option value={id}>{name(id)} ({id})</option>{/each}
						</Select>{/snippet}
				</Field>{/if}
			{#if kind === 'model' || kind === 'intersection'}<Field label="Scope model">
					{#snippet control(attrs)}<Select
							{...attrs}
							value={cid}
							disabled={busy}
							onchange={(e: Event) => {
								edited();
								model = (e.currentTarget as HTMLSelectElement).value;
							}}
						>
							{#each models as id (id)}<option value={id}>{id}</option>{/each}
						</Select>{/snippet}
				</Field>{/if}
		</div>
		{#if preview.isError}<p role="alert">Couldn’t check this scope.</p>
			<Button class="self-start" onclick={() => void preview.refetch()}>
				Retry scope check
			</Button>{:else if !shown}<p role="status">Checking scope…</p>{:else if action === 'reset'}
			<p>
				Remove {shown.retainedResults} unused prediction {shown.retainedResults === 1
					? 'result'
					: 'results'}. Cancel {shown.affectedRuns} whole matching {shown.affectedRuns === 1
					? 'run'
					: 'runs'}, including work in other scopes within those runs. Pause preparation for {shown
					.scopes.length} workflow/model {shown.scopes.length === 1 ? 'pair' : 'pairs'}. Displayed
				predictions, saved annotations and their provenance stay available.
			</p>
			{#if applicable}<label class="flex min-h-11 items-center gap-2">
					<input
						type="checkbox"
						disabled={busy}
						checked={!!token && consent === token}
						onchange={(e) => (consent = e.currentTarget.checked ? token : null)}
					/>I confirm this reset and pause.
				</label>{/if}
		{:else}<p>
				Resume preparation for {shown.scopes.filter((p) => p.paused).length} paused workflow/model pairs.
				Removed hints are not recovered.
			</p>{/if}
		<ActionButton
			id="applyPredictionScope"
			label={action === 'reset' ? 'Reset and pause' : 'Resume preparation'}
			variant={action === 'reset' ? 'danger' : 'secondary'}
			{busy}
			class="self-start"
			showShortcut={false}
		/>
	{/if}
	{#if notice}<p role="status">{notice}</p>{/if}
</section>

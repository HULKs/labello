<script lang="ts">
	import { onDestroy } from 'svelte';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { useApi } from '#lib/app-context.js';
	import { unwrap, statusOf } from '#lib/api/errors.js';
	import type { ScopeRequest, PredictionWorkflow } from '#lib/api/contract.js';
	import { queryKeys } from '#lib/query.js';
	import { formatUtc, predictionScope as copy } from '#lib/strings/en.js';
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
	let requestedKind = $state<ScopeRequest['scope']['kind']>('workflow'),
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
	const kind = $derived(pairs.length ? requestedKind : 'dataset');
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
	const body = $derived(all.data && scope && { action, scope });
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
	const blocked = $derived.by(() => {
		if (busy) return copy.applying;
		if (!shown || !token) return copy.waitForScope;
		if (!applicable) {
			if (action === 'resume') return copy.nonePaused;
			return shown.scopes.length ? copy.alreadyPaused : copy.nothingToReset;
		}
		if (action === 'reset' && consent !== token) return copy.confirmFirst;
		return undefined;
	});
	offerAction('applyPredictionScope', {
		run: () => void apply(),
		enabled: () => !blocked,
		disabledReason: () => blocked
	});
	async function apply() {
		if (closed || blocked || !shown || !body) return;
		const captured = { ...body, revision: shown.revision };
		const checkedPairs = shown.scopes.length;
		busy = true;
		consent = null;
		notice = '';
		try {
			const result = await api.predictions.changeScope(datasetId, captured);
			if (closed) return;
			notice = result.ok
				? captured.action === 'reset'
					? checkedPairs
						? copy.didReset
						: copy.didResetUnused
					: copy.didResume
				: statusOf(result.failure) === 409
					? copy.stale
					: copy.failed;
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
	<h3 id="prediction-scope-heading" class="text-xl font-bold">{copy.title}</h3>
	{#if all.isError}<p role="alert">{copy.loadFailed}</p>
		<Button class="self-start" onclick={() => void all.refetch()}>
			{copy.retry}
		</Button>{:else if !all.data}<p role="status">{copy.loading}</p>
	{:else}
		{@const paused = pairs.filter((p) => p.paused)}
		{#if paused.length}
			<h4 class="font-semibold">{copy.paused}</h4>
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
			<Field label={copy.action}>
				{#snippet control(attrs)}<Select
						{...attrs}
						value={action}
						disabled={busy}
						onchange={(e: Event) => {
							edited();
							action = (e.currentTarget as HTMLSelectElement).value as typeof action;
						}}
					>
						<option value="reset">{copy.reset}</option><option value="resume">
							{copy.resume}
						</option>
					</Select>{/snippet}
			</Field>
			<Field label={copy.target}>
				{#snippet control(attrs)}<Select
						{...attrs}
						value={kind}
						disabled={busy}
						onchange={(e: Event) => {
							edited();
							requestedKind = (e.currentTarget as HTMLSelectElement).value as typeof requestedKind;
						}}
					>
						<option value="dataset">{copy.dataset}</option><option
							value="workflow"
							disabled={!pairs.length}
						>
							{copy.workflow}
						</option><option value="model" disabled={!pairs.length}>{copy.model}</option><option
							value="intersection"
							disabled={!pairs.length}
						>
							{copy.intersection}
						</option>
					</Select>{/snippet}
			</Field>
			{#if kind === 'workflow' || kind === 'intersection'}<Field label={copy.scopeWorkflow}>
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
			{#if kind === 'model' || kind === 'intersection'}<Field label={copy.scopeModel}>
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
		{#if preview.isError}<p role="alert">{copy.previewFailed}</p>
			<Button class="self-start" onclick={() => void preview.refetch()}>
				{copy.retryCheck}
			</Button>{:else if !shown}<p role="status">{copy.checking}</p>{:else if action === 'reset'}
			<p>
				{copy.resetConsequences(shown.retainedResults, shown.affectedRuns, shown.scopes.length)}
			</p>
			{#if applicable}<label class="flex min-h-11 items-center gap-2">
					<input
						type="checkbox"
						disabled={busy}
						checked={!!token && consent === token}
						onchange={(e) => (consent = e.currentTarget.checked ? token : null)}
					/>{copy.confirm}
				</label>{/if}
		{:else}<p>{copy.resumeConsequences(shown.scopes.filter((p) => p.paused).length)}</p>{/if}
		<ActionButton
			id="applyPredictionScope"
			label={action === 'reset' ? copy.reset : copy.resume}
			variant={action === 'reset' ? 'danger' : 'secondary'}
			{busy}
			class="self-start"
			showShortcut={false}
		/>
	{/if}
	{#if notice}<p role="status">{notice}</p>{/if}
</section>

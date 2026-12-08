<script lang="ts">
	import type { InspectionAnnotations } from '#lib/api/contract.js';
	import type { RendererPalette } from '#lib/design/palette.js';
	import type { ImageFetch } from '#lib/canvas/image-source.svelte.js';
	import { inspect } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Drawer } from '#lib/components/ui/drawer/index.js';
	import ObjectImage from '#lib/components/work/ObjectImage.svelte';
	let {
		sample,
		palette,
		workflowName,
		datasetId,
		imageId,
		compact,
		fetch
	}: {
		sample?: InspectionAnnotations;
		palette: RendererPalette;
		workflowName: (id: string) => string;
		datasetId: string;
		imageId: string;
		compact: boolean;
		fetch?: ImageFetch;
	} = $props();
	let hiddenKinds = $state<string[]>([]),
		hiddenStatuses = $state<string[]>([]),
		hiddenWorkflows = $state<string[]>([]);
	let expanded = $state(false),
		trigger = $state<HTMLButtonElement | null>(null);
	const copy = inspect.overlays;
	const marks = $derived(sample?.items ?? []);
	const byWorkflow = $derived(Map.groupBy(marks, (mark) => mark.workflowId));
	const workflows = $derived([
		...new Set([...Object.keys(sample?.workflowStatus ?? {}), ...byWorkflow.keys()])
	]);
	const status = (id: string) => sample?.workflowStatus?.[id] ?? 'unknown';
	const statuses = $derived([...new Set(workflows.map(status))]);
	const kinds = $derived([...new Set(marks.map((m) => String(m.geometry.type)))]);
	function kindLabel(kind: string) {
		if (kind === 'bounding_box') return copy.boxes;
		if (kind === 'skeleton') return copy.skeletons;
		return copy.unsupported(kind);
	}
	function describe(mark: InspectionAnnotations['items'][number]) {
		return [
			kindLabel(mark.geometry.type),
			workflowName(mark.workflowId),
			inspect.statusName(status(mark.workflowId)),
			mark.annotationId,
			mark.objectGroupId
		]
			.filter(Boolean)
			.join(' · ');
	}
	function toggle(values: string[], value: string) {
		return values.includes(value) ? values.filter((v) => v !== value) : [...values, value];
	}
	const selected = $derived(
		marks.filter(
			(m) =>
				(m.geometry.type === 'bounding_box' || m.geometry.type === 'skeleton') &&
				!hiddenKinds.includes(m.geometry.type) &&
				!hiddenStatuses.includes(status(m.workflowId)) &&
				!hiddenWorkflows.includes(m.workflowId)
		)
	);
</script>

{#snippet controls()}
	<p role="status" class="text-sm text-lb-muted">
		{copy.count(selected.length, marks.length)}
	</p>
	{#if marks.length}
		<fieldset>
			<legend class="font-semibold">{copy.geometry}</legend>
			<div class="flex flex-wrap gap-x-4">
				{#each kinds as k (k)}{#if k === 'skeleton' || k === 'bounding_box'}<label
							class="flex min-h-11 items-center gap-2"
						>
							<input
								type="checkbox"
								checked={!hiddenKinds.includes(k)}
								onchange={() => (hiddenKinds = toggle(hiddenKinds, k))}
							/>{kindLabel(k)}
						</label>{:else}<span class="min-h-11 content-center">{kindLabel(k)}</span>{/if}{/each}
			</div>
		</fieldset>
	{/if}
	{#if statuses.length}<fieldset>
			<legend class="font-semibold">{inspect.detail.workflowStatus}</legend>
			<div class="flex flex-wrap gap-x-4">
				{#each statuses as s (s)}<label class="flex min-h-11 items-center gap-2">
						<input
							type="checkbox"
							checked={!hiddenStatuses.includes(s)}
							onchange={() => (hiddenStatuses = toggle(hiddenStatuses, s))}
						/>{inspect.statusName(s)}
					</label>{/each}
			</div>
		</fieldset>{/if}
	{#if workflows.length}<fieldset>
			<legend class="font-semibold">
				{inspect.columns.workflows}
			</legend>{#each workflows as w (w)}<label
					class="flex min-h-11 items-center gap-2 border-b border-lb-rule"
				>
					<input
						type="checkbox"
						checked={!hiddenWorkflows.includes(w)}
						onchange={() => (hiddenWorkflows = toggle(hiddenWorkflows, w))}
					/><span class="min-w-0 flex-1 break-words">{workflowName(w)}</span><span
						class="text-sm text-lb-muted"
					>
						{inspect.statusName(status(w))} · {byWorkflow.get(w)?.length ?? 0}
					</span>
				</label>{/each}
		</fieldset>{/if}
	{#each marks.filter((m) => m.geometry.type !== 'bounding_box' && m.geometry.type !== 'skeleton') as m (m.annotationId)}<p
			class="text-sm break-words"
		>
			{m.annotationId} · {palette.byId.get(m.classId)?.name ?? m.classId} · {workflowName(
				m.workflowId
			)} · {kindLabel(m.geometry.type)}
		</p>{/each}
{/snippet}
<!-- The image fills the detail column, leaving the Overlays control in view. -->
<div class="layers grid min-w-0 shrink-0 gap-3" class:beside={!compact && expanded}>
	<ObjectImage
		marks={selected}
		{describe}
		{datasetId}
		{imageId}
		{palette}
		{fetch}
		class="h-(--inspect-image-height) shrink-0"
	/>
	{#if sample}
		{#if compact}<Button
				variant="secondary"
				bind:ref={trigger}
				aria-haspopup="dialog"
				aria-expanded={expanded}
				onclick={() => (expanded = true)}
			>
				{copy.title}
			</Button>
			<Drawer bind:open={expanded} side="right" title={copy.title} returnFocus={() => trigger}>
				<div class="grid gap-3 px-4 pb-4">{@render controls()}</div>
			</Drawer>
		{:else}<details class="min-w-0 rounded-panel border border-lb-rule px-3" bind:open={expanded}>
				<summary class="min-h-11 cursor-pointer content-center font-semibold">{copy.title}</summary>
				{#if expanded}<div class="grid gap-3 pb-3">{@render controls()}</div>{/if}
			</details>{/if}
	{/if}
</div>

<style>
	.layers {
		/* Never smaller than the former fixed preview; otherwise fill the column. */
		--inspect-image-height: max(min(52vh, 30rem), calc(100cqh - 2.75rem));
	}
	.beside {
		grid-template-columns: minmax(0, 1fr) minmax(10rem, min(36%, 18rem));
		align-items: start;
	}
	.beside details {
		max-height: var(--inspect-image-height);
		overflow-y: auto;
	}
</style>

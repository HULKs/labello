<script lang="ts">
	import type { InspectionAnnotations } from '#lib/api/contract.js';
	import type { RendererPalette } from '#lib/design/palette.js';
	import type { Snippet } from 'svelte';
	import { Layers, Info, History, X } from '@lucide/svelte';
	import type { ImageFetch, ImageSource } from '#lib/canvas/image-source.svelte.js';
	import { inspect, ui } from '#lib/strings/en.js';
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
		source,
		placeholder,
		details,
		history,
		panel = $bindable(),
		fetch
	}: {
		sample?: InspectionAnnotations;
		palette: RendererPalette;
		workflowName: (id: string) => string;
		datasetId: string;
		imageId: string;
		compact: boolean;
		fetch?: ImageFetch;
		source?: ImageSource;
		placeholder?: string;
		details?: Snippet;
		history?: Snippet;
		panel?: 'layers' | 'details' | 'history';
	} = $props();
	let hiddenKinds = $state<string[]>([]),
		hiddenStatuses = $state<string[]>([]),
		hiddenWorkflows = $state<string[]>([]);
	let trigger = $state<HTMLButtonElement | null>(null);
	const title = $derived(
		panel === 'details'
			? inspect.details
			: panel === 'history'
				? inspect.history.title
				: inspect.overlays.title
	);
	function togglePanel(event: MouseEvent, which: typeof panel) {
		trigger = event.currentTarget as HTMLButtonElement;
		panel = which === panel ? undefined : which;
	}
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

{#snippet content()}
	<div class="grid min-w-0 grid-cols-1 gap-4 px-4 pb-4 text-sm [overflow-wrap:anywhere]">
		{#if panel === 'details'}{@render details?.()}
		{:else if panel === 'history'}{@render history?.()}
		{:else if sample}{@render controls()}{/if}
	</div>
{/snippet}
<div class="flex min-h-0 flex-1">
	<div class="flex min-h-0 min-w-0 flex-1 flex-col">
		<ObjectImage
			marks={selected}
			{describe}
			{datasetId}
			{imageId}
			{palette}
			{fetch}
			{source}
			{placeholder}
			class="min-h-0 flex-1"
			{tools}
		/>
	</div>
	{#if compact}
		<Drawer
			bind:open={
				() => !!panel,
				(open) => {
					if (!open) panel = undefined;
				}
			}
			side="right"
			{title}
			returnFocus={() => trigger}
		>
			{@render content()}
		</Drawer>
	{:else if panel}
		<aside
			aria-label={title}
			class="w-[min(34%,21rem)] min-w-52 overflow-y-auto border-l border-lb-rule bg-lb-surface"
		>
			<div class="sticky top-0 z-10 mb-3 flex items-center justify-between bg-lb-surface pl-4">
				<h3 class="font-bold">{title}</h3>
				<Button
					variant="quiet"
					size="icon"
					aria-label={ui.close}
					onclick={() => {
						panel = undefined;
						trigger?.focus();
					}}
				>
					<X />
				</Button>
			</div>
			{@render content()}
		</aside>
	{/if}
</div>
{#snippet tools()}
	<div class="flex shrink-0 items-center justify-center gap-1 bg-lb-surface px-1">
		<Button
			variant="quiet"
			aria-label={copy.title}
			aria-expanded={panel === 'layers'}
			class="gap-1 px-2 text-sm aria-expanded:bg-lb-raised aria-expanded:text-lb-signal"
			onclick={(e: MouseEvent) => togglePanel(e, 'layers')}
		>
			<Layers /><span>{copy.title}</span>
			{#if sample}<span aria-hidden="true" class="ml-1 text-lb-muted tabular-nums">
					{selected.length === marks.length ? marks.length : selected.length + '/' + marks.length}
				</span>{/if}
		</Button>
		{#if history}
			<Button
				variant="quiet"
				aria-label={inspect.history.title}
				aria-expanded={panel === 'history'}
				class="min-w-11 px-2 text-sm aria-expanded:bg-lb-raised aria-expanded:text-lb-signal"
				onclick={(e: MouseEvent) => togglePanel(e, 'history')}
			>
				<History /><span class="@max-[665px]:sr-only">{inspect.history.title}</span>
			</Button>
		{/if}
		{#if details}
			<Button
				variant="quiet"
				aria-label={inspect.details}
				aria-expanded={panel === 'details'}
				class="min-w-11 px-2 text-sm aria-expanded:bg-lb-raised aria-expanded:text-lb-signal"
				onclick={(e: MouseEvent) => togglePanel(e, 'details')}
			>
				<Info /><span class="@max-[665px]:sr-only">{inspect.details}</span>
			</Button>
		{/if}
	</div>
{/snippet}

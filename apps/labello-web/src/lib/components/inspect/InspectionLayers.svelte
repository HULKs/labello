<script lang="ts">
	import type { InspectionAnnotations } from '#lib/api/contract.js';
	import type { RendererPalette } from '#lib/design/palette.js';
	import type { Snippet } from 'svelte';
	import { Tabs } from 'bits-ui';
	import { ClassGlyph } from '#lib/components/ui/class-chip/index.js';
	import type { ImageFetch, ImageSource } from '#lib/canvas/image-source.svelte.js';
	import { inspect, workspace } from '#lib/strings/en.js';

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
		inspectorToggle,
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
		inspectorToggle?: HTMLButtonElement | null;
		panel?: 'layers' | 'details' | 'history';
	} = $props();
	let hiddenKinds = $state<string[]>([]),
		hiddenStatuses = $state<string[]>([]),
		hiddenWorkflows = $state<string[]>([]);
	let hiddenClasses = $state<string[]>([]);
	const tabClass =
		'min-h-11 min-w-11 flex-1 border-b-2 border-transparent px-1 text-sm font-semibold text-lb-muted hover:text-lb-ink data-[state=active]:border-lb-signal data-[state=active]:text-lb-ink focus-inset';
	const copy = inspect.overlays;
	const marks = $derived(sample?.items ?? []);
	const drawable = $derived(
		marks.filter(
			(mark) => mark.geometry.type === 'bounding_box' || mark.geometry.type === 'skeleton'
		)
	);
	const byWorkflow = $derived(Map.groupBy(drawable, (mark) => mark.workflowId));
	const workflows = $derived([...byWorkflow.keys()]);
	const byClass = $derived(Map.groupBy(drawable, (mark) => mark.classId));
	const status = (id: string) => sample?.workflowStatus?.[id] ?? 'unknown';
	const statuses = $derived([...new Set(workflows.map(status))]);
	const kinds = $derived([...new Set(drawable.map((m) => String(m.geometry.type)))]);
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
		drawable.filter(
			(m) =>
				!hiddenClasses.includes(m.classId) &&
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
	{#if drawable.length}
		<fieldset>
			<legend class="font-semibold">{copy.classes}</legend>
			{#each byClass as [id, items] (id)}
				{@const entry = palette.byId.get(id)}
				<label class="flex min-h-11 items-center gap-2">
					<input
						type="checkbox"
						checked={!hiddenClasses.includes(id)}
						onchange={() => (hiddenClasses = toggle(hiddenClasses, id))}
					/>
					{#if entry}<ClassGlyph shape={entry.glyph} color={entry.color} />{/if}
					<span class="min-w-0 flex-1">{entry?.name ?? id}</span>
					<span class="text-lb-muted tabular-nums">{items.length}</span>
				</label>
			{/each}
		</fieldset>
		<fieldset>
			<legend class="font-semibold">{copy.geometry}</legend>
			<div class="flex flex-wrap gap-x-4">
				{#each kinds as k (k)}<label class="flex min-h-11 items-center gap-2">
						<input
							type="checkbox"
							checked={!hiddenKinds.includes(k)}
							onchange={() => (hiddenKinds = toggle(hiddenKinds, k))}
						/>{kindLabel(k)}
					</label>{/each}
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
	<Tabs.Root
		value={panel ?? 'layers'}
		onValueChange={(value) => {
			if (value === 'layers' || value === 'history' || value === 'details') panel = value;
		}}
		class="flex h-full min-w-0 flex-col text-sm [overflow-wrap:anywhere]"
	>
		<Tabs.List aria-label={workspace.inspector} class="flex shrink-0 border-b border-lb-rule px-2">
			<Tabs.Trigger value="layers" class={tabClass}>{copy.title}</Tabs.Trigger>
			{#if history}<Tabs.Trigger value="history" class={tabClass}>
					{inspect.history.title}
				</Tabs.Trigger>{/if}
			{#if details}<Tabs.Trigger value="details" aria-label={inspect.details} class={tabClass}>
					{inspect.detailsTab}
				</Tabs.Trigger>{/if}
		</Tabs.List>
		<Tabs.Content value="layers" class="min-h-0 overflow-y-auto p-4">
			<div
				class="grid min-w-0 grid-cols-1 gap-4 [&_input]:size-4 [&_input]:accent-lb-signal [&_label]:cursor-pointer"
			>
				{#if sample}{@render controls()}{/if}
			</div>
		</Tabs.Content>
		<Tabs.Content value="details" class="min-h-0 overflow-y-auto p-4">
			<div class="grid min-w-0 grid-cols-1 gap-4">{@render details?.()}</div>
		</Tabs.Content>
		<Tabs.Content value="history" class="min-h-0 overflow-y-auto p-4">
			{@render history?.()}
		</Tabs.Content>
	</Tabs.Root>
{/snippet}
<ObjectImage
	marks={selected}
	{describe}
	{datasetId}
	{imageId}
	{palette}
	{fetch}
	{source}
	{placeholder}
	class="min-h-0 min-w-0 flex-1"
>
	{#snippet sidebar()}
		{#if !compact && panel}
			<aside
				aria-label={workspace.inspector}
				class="w-[clamp(16rem,32%,20rem)] shrink-0 border-l border-lb-rule bg-lb-surface"
			>
				{@render content()}
			</aside>
		{/if}
	{/snippet}
</ObjectImage>
{#if compact}
	<Drawer
		bind:open={
			() => !!panel,
			(open) => {
				if (!open) panel = undefined;
			}
		}
		side="right"
		title={workspace.inspector}
		returnFocus={() => inspectorToggle}
	>
		{@render content()}
	</Drawer>
{/if}

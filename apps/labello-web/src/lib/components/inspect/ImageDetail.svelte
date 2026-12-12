<script lang="ts">
	import { createInfiniteQuery, createQuery, useQueryClient } from '@tanstack/svelte-query';
	import ChevronLeftIcon from '@lucide/svelte/icons/chevron-left';
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import RotateCcwIcon from '@lucide/svelte/icons/rotate-ccw';
	import { PanelRightOpen, PanelRightClose } from '@lucide/svelte';
	import XIcon from '@lucide/svelte/icons/x';
	import { useApi } from '#lib/app-context.js';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import type { InspectionAnnotations, TimelinePage } from '#lib/api/contract.js';
	import { failureOf, statusOf, unwrap } from '#lib/api/errors.js';
	import { decimal } from '#lib/api/shape.js';
	import type { DatasetView } from '#lib/data/dataset.svelte.js';
	import { useFeedback } from '#lib/feedback/feedback.svelte.js';
	import type { RendererPalette } from '#lib/design/palette.js';
	import type { Snippet } from 'svelte';
	import type { ImageSource } from '#lib/canvas/image-source.svelte.js';

	import { ReturnFlow } from '#lib/inspect/return.svelte.js';
	import { formatBytes, formatSize, inspect, ui } from '#lib/strings/en.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { StateLabel } from '#lib/components/ui/state/index.js';
	import Notice from '#lib/components/data/Notice.svelte';
	import { readAnnotations } from '#lib/inspect/annotations.js';
	import InspectionLayers from './InspectionLayers.svelte';
	import ReturnDialog from './ReturnDialog.svelte';
	import Timeline from './Timeline.svelte';
	import { statusGlyph } from './status.js';

	const copy = inspect.detail;

	/**
	 * One image: the preview with the shared view tools, its metadata for data
	 * admins, the event history for every member, and Return to review.
	 * Reading appends nothing (decision 12).
	 */
	let {
		dataset,
		imageId,
		compact,
		fileName,
		outside,
		workflowName,
		palette,
		onclose,
		source,
		placeholder,
		browse,
		position,
		onchanged,
		panel = $bindable(),
		headingRef = $bindable(null)
	}: {
		dataset: DatasetView;
		imageId: string;
		compact: boolean;
		fileName: string | undefined;
		/** Selected by link but outside the current results. */
		outside: boolean;
		workflowName: (id: string) => string;
		palette: RendererPalette;
		onclose: () => void;
		/** How the image's preview is fetched, so the screen can put it first. */
		source?: ImageSource;
		placeholder?: string;
		browse: Snippet;
		position?: string;
		onchanged: () => void;
		panel?: 'layers' | 'details' | 'history';
		headingRef?: HTMLElement | null;
	} = $props();

	const api = useApi();
	const queryClient = useQueryClient();
	const feedback = useFeedback();
	const id = $props.id();

	let inspectorToggle = $state<HTMLButtonElement | null>(null);
	const toggleLabel = $derived(panel ? inspect.hideInspector : inspect.showInspector);
	const annotationKey = $derived(dataset.key('inspect', 'annotations', imageId));
	const annotations = createQuery(() => ({
		queryKey: annotationKey,
		gcTime: 0,
		staleTime: 0,
		queryFn: ({ signal }) => {
			const datasetId = dataset.id,
				image = imageId;
			return readAnnotations(
				(query) => api.inspect.annotations(datasetId, image, query, signal),
				signal
			);
		},
		enabled: !!dataset.userId
	}));
	const timelineKey = $derived(dataset.key('inspect', 'timeline', imageId));
	const metadataKey = $derived(dataset.key('inspect', 'metadata', imageId));

	type TimelineParam = { before: string | null; pinned: string | null };
	const timeline = createInfiniteQuery(() => ({
		queryKey: timelineKey,
		gcTime: 0,
		queryFn: async ({ pageParam }: { pageParam: TimelineParam }): Promise<TimelinePage> =>
			unwrap(
				await api.inspect.timeline(dataset.id, imageId, {
					before: pageParam.before,
					pinnedSequence: pageParam.pinned,
					limit: 25
				})
			),
		initialPageParam: { before: null, pinned: null },
		getNextPageParam: (last: TimelinePage): TimelineParam | undefined =>
			last.nextBefore ? { before: last.nextBefore, pinned: last.pinnedSequence } : undefined,
		enabled: !!dataset.userId && panel === 'history'
	}));
	const metadata = createQuery(() => ({
		queryKey: metadataKey,
		queryFn: async () => unwrap(await api.inspect.metadata(dataset.id, imageId)),
		gcTime: 0,
		enabled: !!dataset.userId && dataset.isAdmin && (panel === 'details' || outside)
	}));

	const rows = $derived(timeline.data?.pages.flatMap((page) => page.items) ?? []);
	const annotationFailure = $derived(failureOf(annotations.error));
	// Only a successful read of the resource that denied access can restore it.
	// Keep each denial across retries, even if a different tab refreshes successfully.
	function accessNotice(read: { isSuccess: boolean; error: unknown }) {
		let notice = $state.raw<typeof copy.forbidden | typeof copy.absent>();
		$effect.pre(() => {
			const status = statusOf(failureOf(read.error));
			if (read.isSuccess) notice = undefined;
			else if (status === 401 || status === 403) notice = copy.forbidden;
			else if (status === 404) notice = copy.absent;
		});
		return () => notice;
	}
	const annotationNotice = accessNotice(annotations);
	const historyNotice = accessNotice(timeline);
	const metadataNotice = accessNotice(metadata);
	const unavailable = $derived(annotationNotice() ?? historyNotice() ?? metadataNotice());
	const sample = $derived(!unavailable && annotations.isSuccess ? annotations.data : undefined);
	const sequence = $derived(sample?.sequence);
	// The component is keyed by account, dataset and image. Only the drawing
	// can reuse an earlier revision. Never offer its sequence for a new return.
	let lastComplete = $state.raw<InspectionAnnotations>();
	const transient = $derived.by(() => {
		const status = statusOf(annotationFailure);
		return (
			annotationFailure?.kind === 'unreachable' ||
			status === 408 ||
			status === 429 ||
			(status !== undefined && status >= 500)
		);
	});
	$effect(() => {
		if (unavailable || !transient) lastComplete = sample;
	});
	const displayed = $derived(transient && !unavailable ? lastComplete : sample);
	const meta = $derived(metadata.data);
	const name = $derived(fileName ?? meta?.canonicalPath.split('/').at(-1) ?? imageId);
	const statuses = $derived(Object.entries(sample?.workflowStatus ?? {}));

	// --- return to review --------------------------------------------------------

	let returnOpen = $state(false);
	let returnButton = $state<HTMLButtonElement | null>(null);
	const owner = $derived(dataset.userId);
	const flow = $derived(
		new ReturnFlow({ userId: owner, datasetId: dataset.id, imageId }, (body) =>
			api.inspect.returnToReview(dataset.id, imageId, body)
		)
	);
	const unanswered = $derived(flow.phase.kind === 'unknown');
	const candidates = $derived(
		sample
			? statuses.map(([workflow, status]) => ({
					id: workflow,
					name: workflowName(workflow),
					status
				}))
			: undefined
	);
	let opened = $state<Record<string, string>>({});
	const changes = $derived.by(() => {
		return statuses
			.filter(([workflow, status]) => opened[workflow] !== undefined && opened[workflow] !== status)
			.map(([workflow, status]) =>
				inspect.returnDialog.changed(
					workflowName(workflow),
					inspect.statusName(opened[workflow] ?? ''),
					inspect.statusName(status)
				)
			);
	});
	const returnReason = $derived.by(() => {
		if (!dataset.canReturn) return inspect.returnDialog.unavailable;
		// A return without an answer can be repeated whatever the image looks like now.
		if (unanswered) return undefined;
		if (!sequence) return annotations.isError ? copy.overlaysFailed : copy.overlaysLoading;

		if (!candidates?.some((candidate) => candidate.status === 'completed'))
			return inspect.returnDialog.noCompleted;
		return undefined;
	});

	offerAction('returnToReview', {
		run: () => {
			opened = { ...(sample?.workflowStatus ?? {}) };
			returnOpen = true;
		},
		enabled: () => !returnReason,
		disabledReason: () => returnReason
	});

	async function refresh(): Promise<void> {
		await Promise.all([
			queryClient.resetQueries({ queryKey: timelineKey }),
			queryClient.refetchQueries({ queryKey: annotationKey })
		]);
	}

	function returned() {
		onchanged();
		feedback.toast(inspect.returnDialog.done);
		void queryClient.invalidateQueries({ queryKey: timelineKey });
		void queryClient.invalidateQueries({ queryKey: metadataKey });
		void queryClient.invalidateQueries({ queryKey: annotationKey });
	}
</script>

<section
	aria-labelledby="{id}-title"
	class="flex min-h-0 flex-1 flex-col"
	data-testid="inspect-detail"
	data-image-id={imageId}
>
	<header class="relative flex min-h-12 shrink-0 items-center gap-1 border-b border-lb-rule px-1">
		{@render browse()}
		<div class="flex min-w-0 flex-1 flex-col gap-0.5">
			<h2
				id="{id}-title"
				bind:this={headingRef}
				tabindex="-1"
				class="truncate px-1 text-base font-semibold text-lb-ink outline-none max-sm:text-sm"
				title={name}
			>
				{name}
			</h2>
		</div>
		<div class="flex shrink-0 items-center gap-0.5">
			<ActionButton id="previousImage" variant="quiet" iconOnly>
				{#snippet icon()}<ChevronLeftIcon class="size-5" aria-hidden="true" />{/snippet}
			</ActionButton>
			{#if position}<span
					class="min-w-16 text-center text-sm text-lb-muted tabular-nums max-sm:hidden"
				>
					{position}
				</span>{/if}
			<ActionButton id="nextImage" variant="quiet" iconOnly>
				{#snippet icon()}<ChevronRightIcon class="size-5" aria-hidden="true" />{/snippet}
			</ActionButton>
			<ActionButton id="returnToReview" variant="quiet" iconOnly bind:ref={returnButton}>
				{#snippet icon()}<RotateCcwIcon class="size-5" aria-hidden="true" />{/snippet}
			</ActionButton>
			{#if !unavailable}
				<Button
					variant="quiet"
					size="icon"
					bind:ref={inspectorToggle}
					aria-label={toggleLabel}
					title={toggleLabel}
					aria-expanded={!!panel}
					aria-haspopup={compact ? 'dialog' : undefined}
					onclick={() => (panel = panel ? undefined : 'layers')}
				>
					{#if panel}<PanelRightClose />{:else}<PanelRightOpen />{/if}
				</Button>
			{/if}
			<Button variant="quiet" size="icon" aria-label={copy.close} onclick={onclose}>
				<XIcon class="size-5" aria-hidden="true" />
			</Button>
		</div>
	</header>
	<div class="relative flex min-h-0 flex-1 flex-col">
		{#if outside}
			<p
				class="flex items-start gap-2 rounded-control border border-lb-edge bg-lb-sunken px-3 py-2 text-sm"
				role="status"
				data-testid="outside-results"
			>
				<StateLabel state="warning" label={copy.outsideResults} />
				<span class="text-lb-muted">{copy.outsideResultsBody}</span>
			</p>
		{/if}
		{#if unanswered && !returnOpen}
			<Notice state="danger" level={3} {...inspect.returnDialog.unknown}>
				{#snippet actions()}
					<Button onclick={() => (returnOpen = true)}>{inspect.returnDialog.retry}</Button>
				{/snippet}
			</Notice>
		{/if}
		{#if unavailable}
			<Notice state="warning" title={unavailable.title} body={unavailable.body} level={3} />
		{:else}
			<InspectionLayers
				sample={displayed}
				{compact}
				{palette}
				{workflowName}
				{source}
				{placeholder}
				datasetId={dataset.id}
				{imageId}
				bind:panel
				{inspectorToggle}
			>
				{#snippet details()}
					<div>
						<p class="text-lb-muted">{copy.imageId}</p>
						<p class="font-mono text-xs break-all">{imageId}</p>
					</div>
					{#if dataset.isAdmin}
						{#if meta}
							<dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
								<dt class="text-lb-muted">{copy.size}</dt>
								<dd class="font-mono tabular-nums">
									{formatSize(meta.width, meta.height)}
									{ui.pixels}
								</dd>
								<dt class="text-lb-muted">{copy.bytes}</dt>
								<dd class="font-mono tabular-nums">{formatBytes(decimal(meta.bytes))}</dd>
								<dt class="text-lb-muted">{copy.path}</dt>
								<dd class="min-w-0 font-mono text-xs break-all">{meta.canonicalPath}</dd>
							</dl>
							{#if meta.knownPaths.length > 1 || meta.duplicatePaths.length}
								<details class="text-sm">
									<summary class="min-h-11 cursor-pointer content-center font-semibold">
										{copy.knownPaths(meta.knownPaths.length + meta.duplicatePaths.length)}
									</summary>
									<ul class="flex flex-col gap-1 font-mono text-xs break-all text-lb-muted">
										{#each meta.knownPaths as path (path)}<li>{path}</li>{/each}
										{#each meta.duplicatePaths as path (path)}
											<li>{path} <span class="font-sans">({copy.duplicatePaths})</span></li>
										{/each}
									</ul>
								</details>
							{/if}
						{:else if metadata.isError}
							<p class="text-sm text-lb-danger" role="alert">{copy.failed.title}</p>
						{/if}
					{/if}
					{#if sample}
						<section aria-labelledby="{id}-status" class="flex flex-col gap-2">
							<h3 id="{id}-status" class="text-base font-bold">{copy.workflowStatus}</h3>
							{#if statuses.length}
								<ul class="flex flex-col gap-1.5">
									{#each statuses as [workflow, status] (workflow)}
										<li class="flex items-center justify-between gap-3 text-sm">
											<span class="min-w-0 truncate">{workflowName(workflow)}</span>
											<StateLabel state={statusGlyph(status)} label={inspect.statusName(status)} />
										</li>
									{/each}
								</ul>
							{:else}
								<p class="text-sm text-lb-muted">{copy.noWorkflows}</p>
							{/if}
						</section>
					{/if}
				{/snippet}
				{#snippet history()}<Timeline
						{rows}
						{workflowName}
						loading={timeline.isFetching}
						failed={timeline.isError && !unavailable}
						hasEarlier={!!timeline.hasNextPage}
						onearlier={() => void timeline.fetchNextPage()}
					/>{/snippet}
			</InspectionLayers>
			{#if annotations.isError}<p
					class="absolute top-2 left-2 flex max-w-[calc(100%-1rem)] items-center gap-2 rounded-control bg-lb-surface px-3 text-sm"
					role="alert"
				>
					{displayed ? copy.overlaysStale : copy.overlaysFailed}<Button
						onclick={() => annotations.refetch()}
					>
						{inspect.retry}
					</Button>
				</p>
			{:else if annotations.isPending}<p
					class="absolute top-2 left-2 rounded-control bg-lb-surface px-2 py-1 text-sm text-lb-muted"
					role="status"
				>
					{copy.overlaysLoading}
				</p>{/if}
		{/if}
	</div>
</section>

{#key flow}
	<ReturnDialog
		bind:open={returnOpen}
		{flow}
		{candidates}
		{sequence}
		{changes}
		onrefresh={refresh}
		ondone={returned}
		returnFocus={() => returnButton}
	/>
{/key}

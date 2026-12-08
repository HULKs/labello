<script lang="ts">
	import { createInfiniteQuery, createQuery, useQueryClient } from '@tanstack/svelte-query';
	import ChevronLeftIcon from '@lucide/svelte/icons/chevron-left';
	import ChevronRightIcon from '@lucide/svelte/icons/chevron-right';
	import RotateCcwIcon from '@lucide/svelte/icons/rotate-ccw';
	import XIcon from '@lucide/svelte/icons/x';
	import { useApi } from '#lib/app-context.js';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import type { TimelinePage } from '#lib/api/contract.js';
	import { failureOf, statusOf, unwrap } from '#lib/api/errors.js';
	import { decimal } from '#lib/api/shape.js';
	import type { DatasetView } from '#lib/data/dataset.svelte.js';
	import { useFeedback } from '#lib/feedback/feedback.svelte.js';
	import type { RendererPalette } from '#lib/design/palette.js';
	import type { ImageFetch } from '#lib/canvas/image-source.svelte.js';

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
		fetch,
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
		fetch?: ImageFetch;
		headingRef?: HTMLElement | null;
	} = $props();

	const api = useApi();
	const queryClient = useQueryClient();
	const feedback = useFeedback();
	const id = $props.id();

	const annotationKey = $derived(dataset.key('inspect', 'annotations', imageId));
	const annotations = createQuery(() => ({
		queryKey: annotationKey,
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
		enabled: !!dataset.userId
	}));
	const metadata = createQuery(() => ({
		queryKey: metadataKey,
		queryFn: async () => unwrap(await api.inspect.metadata(dataset.id, imageId)),
		enabled: !!dataset.userId && dataset.isAdmin
	}));

	const rows = $derived(timeline.data?.pages.flatMap((page) => page.items) ?? []);
	const sample = $derived(annotations.isSuccess ? annotations.data : undefined);
	const sequence = $derived(sample?.sequence);
	const failure = $derived(failureOf(timeline.error));
	const unavailable = $derived.by(() => {
		const status = statusOf(failure);
		if (status === 404) return copy.absent;
		if (status === 403) return copy.forbidden;
		return undefined;
	});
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
	<header class="flex items-start gap-2 border-b border-lb-rule px-4 py-3">
		<div class="flex min-w-0 flex-1 flex-col gap-0.5">
			<h2
				id="{id}-title"
				bind:this={headingRef}
				tabindex="-1"
				class="truncate text-lg font-bold text-lb-ink outline-none"
			>
				{name}
			</h2>
			<p class="truncate font-mono text-xs text-lb-muted">
				<span class="sr-only">{copy.imageId}:</span>{imageId}
			</p>
		</div>
		<div class="flex shrink-0 items-center gap-0.5">
			<ActionButton id="previousImage" variant="quiet" iconOnly>
				{#snippet icon()}<ChevronLeftIcon class="size-5" aria-hidden="true" />{/snippet}
			</ActionButton>
			<ActionButton id="nextImage" variant="quiet" iconOnly>
				{#snippet icon()}<ChevronRightIcon class="size-5" aria-hidden="true" />{/snippet}
			</ActionButton>
			<ActionButton id="returnToReview" variant="quiet" iconOnly bind:ref={returnButton}>
				{#snippet icon()}<RotateCcwIcon class="size-5" aria-hidden="true" />{/snippet}
			</ActionButton>
			<Button variant="quiet" size="icon" aria-label={copy.close} onclick={onclose}>
				<XIcon class="size-5" aria-hidden="true" />
			</Button>
		</div>
	</header>
	<!-- A size container: the image fills its height, details follow below. -->
	<div
		style:container-type="size"
		class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4"
	>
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
				{sample}
				{compact}
				{palette}
				{workflowName}
				{fetch}
				datasetId={dataset.id}
				{imageId}
			/>
			{#if annotations.isError}<p role="alert">
					{copy.overlaysFailed}
					<Button onclick={() => annotations.refetch()}>Retry</Button>
				</p>{:else if annotations.isPending}<p role="status">{copy.overlaysLoading}</p>{/if}
			{#if dataset.isAdmin}
				{#if meta}
					<dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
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
				{:else if metadata.isError}
					<p class="text-sm text-lb-danger" role="alert">{copy.failed.title}</p>
				{/if}
			{/if}
			<Timeline
				{rows}
				{workflowName}
				loading={timeline.isFetching}
				failed={timeline.isError && !unavailable}
				hasEarlier={!!timeline.hasNextPage}
				onearlier={() => void timeline.fetchNextPage()}
			/>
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

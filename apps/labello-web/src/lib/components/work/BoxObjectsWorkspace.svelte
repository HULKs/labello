<script lang="ts">
	import type { Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import type { ApiFailure } from '#lib/api/client.js';
	import { work as copy, start } from '#lib/strings/en.js';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import OfferedActionButton from '#lib/components/actions/OfferedActionButton.svelte';
	import type {
		BoxObjectsWork,
		ItemIdentity,
		WorkflowSelection
	} from '#lib/work/box-objects.svelte.js';
	import type { ImageFetch } from '#lib/canvas/image-source.svelte.js';
	import ObjectImage from './ObjectImage.svelte';
	import OutcomeNotice from './OutcomeNotice.svelte';

	let {
		work,
		selection,
		imageFetch,
		chooser
	}: {
		work: BoxObjectsWork;
		selection: WorkflowSelection | undefined;
		/** How the claimed image is fetched; the same-origin API by default. */
		imageFetch?: ImageFetch;
		/** Shown in the canvas well while the route names no workflow. */
		chooser?: Snippet;
	} = $props();

	const taskId = $derived(selection?.taskId ?? '');
	// The coordinator decides whether this route's workflow is the one it holds;
	// anything else renders as idle, so no decision reaches an object not on screen.
	const view = $derived(work.viewFor(selection));
	const started = $derived(work.isActive(selection));
	const claimed = $derived(view.kind === 'claimed' ? view : undefined);
	const target = $derived<ItemIdentity | undefined>(
		claimed && selection
			? {
					selection,
					imageId: claimed.item.imageId,
					assignmentId: claimed.item.assignmentId
				}
			: undefined
	);
	const confirmation = $derived(claimed?.confirmation);
	const canConfirm = $derived(
		!!claimed?.displayed && confirmation?.kind !== 'sending' && confirmation?.kind !== 'conflict'
	);
	const sending = $derived(confirmation?.kind === 'sending');

	function failureNotice(failure: ApiFailure) {
		if (failure.kind === 'rejected') {
			return {
				...copy.rejected[failure.envelope.code],
				reference: copy.reference(failure.envelope.requestId)
			};
		}
		if (failure.kind === 'unreachable') return { ...copy.unreachable, reference: undefined };
		return {
			title: copy.rejected.internalError.title,
			body: copy.unexpected,
			reference: undefined
		};
	}

	function shortenId(id: string): string {
		return id.length > 24 ? `${id.slice(0, 12)}…${id.slice(-8)}` : id;
	}

	// The catalogue's Confirm & next: Space by default, once per fresh press, and
	// never while typing, in a menu or dialog, or when Space activates a focused control.
	offerAction('confirmAndNext', {
		run: () => work.confirm(target),
		enabled: () => canConfirm
	});
</script>

<div class="flex min-h-0 flex-1 flex-col" data-testid="box-objects-workspace" data-view={view.kind}>
	<!-- Context bar: pass and workflow -->
	<div class="flex h-14 shrink-0 items-center gap-3 border-b border-lb-rule bg-lb-surface px-4">
		<h1 class="text-lg font-semibold text-lb-ink">{copy.pass}</h1>
		{#if taskId}
			<span class="truncate font-mono text-sm text-lb-muted" title={taskId}>
				{copy.workflowLabel(taskId)}
			</span>
		{/if}
	</div>

	<!-- Canvas well. The claimed image shows in the shared viewport; the editor arrives with package 32. -->
	<div
		class={['flex min-h-0 flex-1 flex-col bg-lb-ground', !claimed && 'px-6 py-8 sm:px-10 sm:py-12']}
	>
		{#if !selection}
			{#if chooser}
				{@render chooser()}
			{:else}
				<OutcomeNotice state="pending" title={start.title} body={start.body}>
					{#snippet actions()}
						<Button href={resolve('/datasets')}>{start.choose}</Button>
					{/snippet}
				</OutcomeNotice>
			{/if}
		{:else if !started}
			<OutcomeNotice state="pending" title={copy.notStarted.title} body={copy.notStarted.body}>
				{#snippet actions()}
					<OfferedActionButton id="startWork" run={() => work.start(selection)} />
				{/snippet}
			</OutcomeNotice>
		{:else if view.kind === 'idle' || view.kind === 'acquiring'}
			<p role="status" class="text-lb-muted">{copy.acquiring}</p>
		{:else if claimed}
			<section aria-labelledby="item-title" class="flex min-h-0 flex-1 flex-col">
				{#if claimed.displayed && selection}
					<ObjectImage
						datasetId={selection.datasetId}
						imageId={claimed.item.imageId}
						fetch={imageFetch}
						class="min-h-0 flex-1"
					/>
				{/if}
				<div
					class="flex shrink-0 flex-col gap-3 border-t border-lb-rule bg-lb-surface px-4 py-3 sm:flex-row sm:items-baseline sm:gap-6"
				>
					<h2 id="item-title" class="text-lg font-bold">{copy.source(claimed.item.source)}</h2>
					<dl class="grid min-w-0 grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
						<dt class="text-lb-muted">{copy.imageLabel}</dt>
						<dd class="truncate font-mono text-lb-ink" title={claimed.item.imageId}>
							{shortenId(claimed.item.imageId)}
						</dd>
						<dt class="text-lb-muted">{copy.objectLabel}</dt>
						<dd class="truncate font-mono text-lb-ink">{copy.sourceId(claimed.item.source)}</dd>
					</dl>
					{#if !claimed.displayed}
						<p role="status" class="text-lb-muted">{copy.opening}</p>
					{/if}
				</div>
			</section>
		{:else if view.kind === 'empty'}
			<OutcomeNotice state="complete" title={copy.empty.title} body={copy.empty.body}>
				{#snippet actions()}
					<OfferedActionButton id="checkForWork" run={() => work.checkAgain(selection)} />
				{/snippet}
			</OutcomeNotice>
		{:else if view.kind === 'blocked'}
			{@const notice = copy.blocked[view.reason]}
			<OutcomeNotice state="warning" title={notice.title} body={notice.body}>
				{#snippet actions()}
					<OfferedActionButton id="checkForWork" run={() => work.checkAgain(selection)} />
				{/snippet}
			</OutcomeNotice>
		{:else if view.kind === 'retryLater'}
			<OutcomeNotice state="progress" title={copy.retryLater.title} body={copy.retryLater.body}>
				{#snippet actions()}
					<OfferedActionButton
						id="checkForWork"
						label={copy.checkNow}
						run={() => work.checkAgain(selection)}
					/>
				{/snippet}
			</OutcomeNotice>
		{:else if view.kind === 'failed'}
			{@const notice = failureNotice(view.failure)}
			<OutcomeNotice
				state="danger"
				urgent
				title={notice.title}
				body={notice.body}
				reference={notice.reference}
			>
				{#snippet actions()}
					<OfferedActionButton
						id="checkForWork"
						label={copy.retry}
						run={() => work.checkAgain(selection)}
					/>
				{/snippet}
			</OutcomeNotice>
		{/if}
	</div>

	<!-- Decision bar: one primary decision, always bottom right -->
	<div
		class="flex min-h-16 shrink-0 flex-wrap items-center justify-end gap-3 border-t border-lb-rule bg-lb-surface px-4 py-2"
	>
		<div class="mr-auto min-w-0 flex-1 basis-64" aria-live="assertive">
			{#if confirmation?.kind === 'conflict'}
				<div class="flex flex-wrap items-center gap-3" role="alert">
					<p class="text-sm text-lb-ink">{copy.conflict}</p>
					<OfferedActionButton
						id="reloadObject"
						size="sm"
						run={() => target && work.reload(target)}
					/>
				</div>
			{:else if confirmation?.kind === 'unreachable'}
				<div class="flex flex-wrap items-center gap-3" role="alert">
					<p class="text-sm text-lb-ink">{copy.confirmUnreachable}</p>
					<OfferedActionButton
						id="retryConfirmation"
						size="sm"
						label={copy.retry}
						run={() => work.confirm(target)}
					/>
				</div>
			{:else if confirmation?.kind === 'failed'}
				{@const notice = failureNotice(confirmation.failure)}
				<p class="text-sm text-lb-ink" role="alert">
					{notice.body}
					{#if notice.reference}<span class="font-mono text-xs text-lb-muted">
							{notice.reference}
						</span>{/if}
				</p>
			{:else if !claimed && selection}
				<p class="text-sm text-lb-faint" id="confirm-unavailable">
					{started ? copy.unavailableReason : copy.notStartedReason}
				</p>
			{/if}
		</div>
		<!-- Announce only for the workflow this route shows and the coordinator holds. -->
		<p class="sr-only" role="status" data-testid="work-status">{started ? work.status : ''}</p>
		<ActionButton
			id="confirmAndNext"
			variant="primary"
			size="decision"
			busy={sending}
			describedBy={!claimed && selection ? 'confirm-unavailable' : undefined}
		/>
	</div>
</div>

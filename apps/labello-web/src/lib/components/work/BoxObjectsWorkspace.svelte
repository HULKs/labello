<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import type { ApiFailure } from '#lib/api/client.js';
	import type { BoxGeometry, WorkspaceItem } from '#lib/api/contract.js';
	import { work as copy, start } from '#lib/strings/en.js';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import { findFeedback } from '#lib/feedback/feedback.svelte.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import OfferedActionButton from '#lib/components/actions/OfferedActionButton.svelte';
	import type {
		ItemIdentity,
		WorkCoordinator,
		WorkflowSelection
	} from '#lib/work/coordinator.svelte.js';
	import type { ImageFetch } from '#lib/canvas/image-source.svelte.js';
	import BoxFields from './BoxFields.svelte';
	import DraftDecisions from './DraftDecisions.svelte';
	import ObjectImage from './ObjectImage.svelte';
	import OutcomeNotice from './OutcomeNotice.svelte';
	import SaveStatus from './SaveStatus.svelte';
	import StrandedChanges from './StrandedChanges.svelte';
	import WorkGuard from './WorkGuard.svelte';

	let {
		work,
		selection,
		imageFetch,
		chooser
	}: {
		work: WorkCoordinator;
		selection: WorkflowSelection | undefined;
		/** How the claimed image is fetched; the same-origin API by default. */
		imageFetch?: ImageFetch;
		/** Shown in the canvas well while the route names no workflow. */
		chooser?: Snippet;
	} = $props();

	const feedback = findFeedback();
	const taskId = $derived(selection?.taskId ?? '');
	// The coordinator decides whether this route's workflow is the one it holds;
	// anything else renders as idle, so no decision reaches an object not on screen.
	const view = $derived(work.viewFor(selection));
	const draft = $derived(work.draftFor(selection));
	const started = $derived(work.isActive(selection));
	const claimed = $derived(view.kind === 'claimed' ? view : undefined);
	const readOnly = $derived(view.kind === 'readOnly' ? view : undefined);
	const shown = $derived<WorkspaceItem | undefined>(claimed?.item ?? readOnly?.item);
	const target = $derived<ItemIdentity | undefined>(
		shown && selection
			? { selection, imageId: shown.imageId, assignmentId: shown.assignmentId }
			: undefined
	);
	const confirmation = $derived(claimed?.confirmation);
	const editable = $derived(work.editable(target));
	const protecting = $derived(
		draft?.protection === 'reading' ||
			draft?.protection === 'readFailed' ||
			!!draft?.conflict ||
			draft?.recovery === 'scanning' ||
			draft?.recovery === 'failed'
	);
	const canConfirm = $derived(
		!!claimed?.displayed &&
			!protecting &&
			confirmation?.kind !== 'sending' &&
			confirmation?.kind !== 'conflict'
	);
	const sending = $derived(confirmation?.kind === 'sending');
	const unprotected = $derived(draft?.protection === 'declined');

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

	const serverProblem = $derived.by(() => {
		if (!draft || draft.sequence <= draft.serverSequence) return undefined;
		const failure = draft.serverFailure;
		if (draft.serverStatus === 'unreachable') {
			return unprotected ? copy.save.serverUnreachableUnprotected : copy.save.serverUnreachable;
		}
		if (draft.serverStatus !== 'failed') return undefined;
		if (failure?.kind === 'blocked' && failure.reason === 'requiresUpgradedDataset') {
			return copy.save.upgradeRequired;
		}
		return unprotected ? copy.save.serverFailedUnprotected : copy.save.serverFailed;
	});

	// "Restored unsaved changes" with Discard, as an undoable toast (8 s).
	let announcedRestore = 0;
	$effect(() => {
		const restored = draft?.restored ?? 0;
		if (restored <= announcedRestore) return;
		announcedRestore = restored;
		untrack(() => {
			const restoredTarget = target;
			feedback?.toast(copy.restored, {
				action: {
					label: copy.discard,
					run: () => work.discardRestored(restoredTarget)
				}
			});
		});
	});

	// The catalogue's Confirm & next: Space by default, once per fresh press, and
	// never while typing, in a menu or dialog, or when Space activates a focused control.
	offerAction('confirmAndNext', {
		run: () => work.confirm(target),
		enabled: () => canConfirm
	});
</script>

<div class="flex min-h-0 flex-1 flex-col" data-testid="box-objects-workspace" data-view={view.kind}>
	<!-- Context bar: pass, workflow and save state -->
	<div class="flex h-14 shrink-0 items-center gap-3 border-b border-lb-rule bg-lb-surface px-4">
		<h1 class="text-lg font-semibold text-lb-ink">{copy.pass}</h1>
		{#if taskId}
			<span class="min-w-0 flex-1 truncate font-mono text-sm text-lb-muted" title={taskId}>
				{copy.workflowLabel(taskId)}
			</span>
		{/if}
		<!-- The save state never truncates; the workflow ID gives way first. -->
		<span class="ml-auto shrink-0"><SaveStatus {draft} /></span>
	</div>

	<!-- Canvas well: the object's image in the shared viewport, then its details and the interim box fields. -->
	<div
		class={[
			'flex min-h-0 flex-1 flex-col bg-lb-ground',
			!shown && 'gap-8 px-6 py-8 sm:px-10 sm:py-12'
		]}
	>
		{#if !shown}<StrandedChanges {work} {selection} />{/if}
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
		{:else if shown}
			<section aria-labelledby="item-title" class="flex min-h-0 flex-1 flex-col">
				{#if selection && (readOnly || claimed?.displayed)}
					<ObjectImage
						datasetId={selection.datasetId}
						imageId={shown.imageId}
						fetch={imageFetch}
						class="min-h-0 flex-1"
					/>
				{/if}
				<div
					class="flex max-h-[60%] shrink-0 flex-col gap-4 overflow-y-auto border-t border-lb-rule bg-lb-surface px-4 py-3"
				>
					<StrandedChanges {work} {selection} />
					<div class="flex flex-col gap-3 sm:flex-row sm:items-baseline sm:gap-6">
						{#if shown.source}
							<h2 id="item-title" class="text-lg font-bold">{copy.source(shown.source)}</h2>
						{/if}
						<dl class="grid min-w-0 grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
							<dt class="text-lb-muted">{copy.imageLabel}</dt>
							<dd class="truncate font-mono text-lb-ink" title={shown.imageId}>
								{shortenId(shown.imageId)}
							</dd>
							{#if shown.source}
								<dt class="text-lb-muted">{copy.objectLabel}</dt>
								<dd class="truncate font-mono text-lb-ink">{copy.sourceId(shown.source)}</dd>
							{/if}
						</dl>
					</div>
					{#if readOnly}
						<OutcomeNotice
							state="pending"
							title={copy.takeover.title}
							body={readOnly.takeover.kind === 'lost' ? copy.takeover.lost : copy.takeover.body}
						>
							{#snippet actions()}
								<OfferedActionButton
									id="takeOver"
									variant="primary"
									busy={readOnly.takeover.kind === 'sending'}
									run={() => target && work.takeOver(target)}
								/>
								<OfferedActionButton id="checkForWork" run={() => work.checkAgain(selection)} />
							{/snippet}
						</OutcomeNotice>
					{:else if claimed && !claimed.displayed}
						<p role="status" class="text-lb-muted">{copy.opening}</p>
					{:else if draft?.protection === 'reading'}
						<p role="status" class="text-lb-muted">{copy.protection.reading}</p>
					{/if}
					{#if draft && !readOnly}
						<BoxFields
							geometry={draft.local}
							disabled={!editable}
							onchange={(geometry: BoxGeometry) => work.edit(target, geometry)}
						/>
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
		<div class="mr-auto flex min-w-0 flex-1 basis-64 flex-col gap-2" aria-live="assertive">
			<WorkGuard {work} {selection} />
			<DraftDecisions {work} {draft} {target} />
			{#if draft?.device === 'failed' && draft.sequence > draft.deviceSequence}
				<div class="flex flex-wrap items-center gap-3" role="alert">
					<p class="text-sm text-lb-ink">{copy.device.failed}</p>
					<OfferedActionButton
						id="retryDeviceSave"
						size="sm"
						run={() => work.retryDeviceSave(target)}
					/>
				</div>
			{/if}
			{#if serverProblem}
				<div class="flex flex-wrap items-center gap-3" role="alert">
					<p class="text-sm text-lb-ink">{serverProblem}</p>
					<OfferedActionButton id="retrySave" size="sm" run={() => work.retrySave(target)} />
				</div>
			{/if}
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
			{:else if confirmation?.kind === 'blocked'}
				<p class="text-sm text-lb-ink" role="alert">{copy.commandBlocked[confirmation.reason]}</p>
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
					{readOnly
						? copy.readOnlyReason
						: started
							? copy.unavailableReason
							: copy.notStartedReason}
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

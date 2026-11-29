<script lang="ts">
	import type { ApiFailure } from '#lib/api/client.js';
	import { work as copy, start } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import type {
		BoxObjectsWork,
		ItemIdentity,
		WorkflowSelection
	} from '#lib/work/box-objects.svelte.js';
	import OutcomeNotice from './OutcomeNotice.svelte';

	let { work, selection }: { work: BoxObjectsWork; selection: WorkflowSelection | undefined } =
		$props();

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

	function isTyping(target: EventTarget | null): boolean {
		return (
			target instanceof HTMLElement &&
			(target.isContentEditable ||
				!!target.closest('input, textarea, select, button, a, [role="button"]'))
		);
	}

	function onKeydown(event: KeyboardEvent) {
		if (event.key !== ' ' || event.repeat || event.defaultPrevented) return;
		if (event.altKey || event.ctrlKey || event.metaKey || isTyping(event.target)) return;
		event.preventDefault();
		if (canConfirm) work.confirm(target);
	}
</script>

<svelte:window onkeydown={onKeydown} />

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

	<!-- Canvas well. The image renderer arrives with the canvas package. -->
	<div class="flex min-h-0 flex-1 flex-col bg-lb-ground px-6 py-8 sm:px-10 sm:py-12">
		{#if !selection}
			<OutcomeNotice state="pending" title={start.title} body={start.body}>
				{#snippet actions()}
					<Button href="/">{start.choose}</Button>
				{/snippet}
			</OutcomeNotice>
		{:else if !started}
			<OutcomeNotice state="pending" title={copy.notStarted.title} body={copy.notStarted.body}>
				{#snippet actions()}
					<Button onclick={() => work.start(selection)}>{start.open}</Button>
				{/snippet}
			</OutcomeNotice>
		{:else if view.kind === 'idle' || view.kind === 'acquiring'}
			<p role="status" class="text-lb-muted">{copy.acquiring}</p>
		{:else if claimed}
			<section aria-labelledby="item-title" class="flex max-w-[60ch] flex-col gap-5">
				<h2 id="item-title" class="text-xl font-bold">{copy.source(claimed.item.source)}</h2>
				<dl class="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-2 text-sm">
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
			</section>
		{:else if view.kind === 'empty'}
			<OutcomeNotice state="complete" title={copy.empty.title} body={copy.empty.body}>
				{#snippet actions()}
					<Button onclick={() => work.checkAgain(selection)}>{copy.checkAgain}</Button>
				{/snippet}
			</OutcomeNotice>
		{:else if view.kind === 'blocked'}
			{@const notice = copy.blocked[view.reason]}
			<OutcomeNotice state="warning" title={notice.title} body={notice.body}>
				{#snippet actions()}
					<Button onclick={() => work.checkAgain(selection)}>{copy.checkAgain}</Button>
				{/snippet}
			</OutcomeNotice>
		{:else if view.kind === 'retryLater'}
			<OutcomeNotice state="progress" title={copy.retryLater.title} body={copy.retryLater.body}>
				{#snippet actions()}
					<Button onclick={() => work.checkAgain(selection)}>{copy.checkNow}</Button>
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
					<Button onclick={() => work.checkAgain(selection)}>{copy.retry}</Button>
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
					<Button size="sm" onclick={() => target && work.reload(target)}>{copy.reload}</Button>
				</div>
			{:else if confirmation?.kind === 'unreachable'}
				<div class="flex flex-wrap items-center gap-3" role="alert">
					<p class="text-sm text-lb-ink">{copy.confirmUnreachable}</p>
					<Button size="sm" onclick={() => work.confirm(target)}>{copy.retry}</Button>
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
		<span class="sr-only" id="confirm-shortcut">{copy.confirmShortcutHint}</span>
		<Button
			variant="primary"
			size="decision"
			class="relative overflow-hidden"
			aria-disabled={!canConfirm}
			aria-keyshortcuts={copy.confirmShortcut}
			aria-describedby={!claimed && selection
				? 'confirm-unavailable confirm-shortcut'
				: 'confirm-shortcut'}
			onclick={() => {
				if (canConfirm) work.confirm(target);
			}}
		>
			{copy.confirm}
			<kbd
				aria-hidden="true"
				class="rounded-mark border border-current px-1.5 text-xs font-semibold opacity-75"
			>
				␣
			</kbd>
			{#if sending}
				<span class="absolute inset-x-0 bottom-0 h-0.5 bg-lb-signal-ink" aria-hidden="true"></span>
			{/if}
		</Button>
	</div>
</div>

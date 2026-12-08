<script lang="ts">
	import OfferedActionButton from '#lib/components/actions/OfferedActionButton.svelte';
	import { work as copy } from '#lib/strings/en.js';
	import { failureNotice } from '#lib/work/failure.js';
	import type {
		Confirmation,
		DraftState,
		ItemIdentity,
		WorkCoordinator,
		WorkflowSelection
	} from '#lib/work/coordinator.svelte.js';
	import DraftDecisions from './DraftDecisions.svelte';
	import WorkGuard from './WorkGuard.svelte';

	/**
	 * What the decision bar says next to its decisions: pending navigation,
	 * draft decisions, failed saves and the last decision's answer. Every
	 * retry is a catalogue action, so it passes the activation gate.
	 */
	let {
		work,
		selection,
		draft,
		target,
		confirmation,
		unavailable,
		unavailableId,
		quiet = false
	}: {
		work: WorkCoordinator;
		selection: WorkflowSelection | undefined;
		draft: DraftState | undefined;
		target: ItemIdentity | undefined;
		confirmation: Confirmation | undefined;
		/** Why the primary decision is unavailable, when it is. */
		unavailable: string | undefined;
		unavailableId: string;
		/** Keep the reason for assistive technology only: the canvas shows the same state. */
		quiet?: boolean;
	} = $props();

	const unprotected = $derived(draft?.protection === 'declined');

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
</script>

<div
	class="order-first flex min-w-0 basis-full flex-col gap-2 lg:order-none lg:mr-auto lg:flex-1 lg:basis-64"
	aria-live="assertive"
>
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
			<OfferedActionButton id="reloadObject" size="sm" run={() => target && work.reload(target)} />
		</div>
	{:else if confirmation?.kind === 'unreachable'}
		<div class="flex flex-wrap items-center gap-3" role="alert">
			<p class="text-sm text-lb-ink">{copy.unknownOutcome(copy.decided[confirmation.decided])}</p>
			<OfferedActionButton
				id="retryConfirmation"
				size="sm"
				label={copy.retryNamed(copy.decided[confirmation.decided])}
				run={() => work.retryDecision(target)}
			/>
		</div>
	{:else if confirmation?.kind === 'refreshDiscovery'}
		<p role="alert">
			{copy.discovery.refresh}
		</p>
		<OfferedActionButton
			id="refreshDiscovery"
			size="sm"
			run={() => work.refreshDiscovery(target)}
		/>
	{:else if confirmation?.kind === 'unsaved'}
		<p class="text-sm text-lb-ink" role="alert">
			{unprotected || draft?.device === 'failed' ? copy.stayedUnprotected : copy.stayed}
		</p>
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
	{:else if unavailable}
		<p class={quiet ? 'sr-only' : 'text-sm text-lb-faint'} id={unavailableId}>{unavailable}</p>
	{/if}
</div>

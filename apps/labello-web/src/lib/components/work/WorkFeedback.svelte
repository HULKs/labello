<script lang="ts">
	import { CloudUpload, HardDrive } from '@lucide/svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import OfferedActionButton from '#lib/components/actions/OfferedActionButton.svelte';
	import { work as copy } from '#lib/strings/en.js';
	import { failureNotice } from '#lib/work/failure.js';
	import {
		saveState,
		type Confirmation,
		type DraftState,
		type ItemIdentity,
		type WorkCoordinator,
		type WorkflowSelection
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
		/** Keep the opening reason in the accessible description without moving the canvas. */
		quiet?: boolean;
	} = $props();

	const short = new MediaQuery('(height < 480px)');
	const saved = $derived(saveState(draft));
	const onDevice = $derived(saved === 'device');

	const serverProblem = $derived.by(() => {
		if (!draft || draft.sequence <= draft.serverSequence) return undefined;
		const failure = draft.serverFailure;
		if (draft.serverStatus === 'unreachable') {
			return onDevice ? copy.save.serverUnreachable : copy.save.serverUnreachableUnprotected;
		}
		if (draft.serverStatus !== 'failed') return undefined;
		if (failure?.kind === 'blocked' && failure.reason === 'requiresUpgradedDataset') {
			return onDevice ? copy.save.upgradeRequired : copy.save.upgradeRequiredUnprotected;
		}
		return onDevice ? copy.save.serverFailed : copy.save.serverFailedUnprotected;
	});
</script>

<div class="flex min-w-0 grow basis-40 flex-col gap-2 empty:basis-0" aria-live="assertive">
	<WorkGuard {work} {selection} />
	<DraftDecisions {work} {draft} {target} />
	{#if saved === 'deviceFailed'}
		<div class="save-failure flex flex-wrap items-center gap-3" role="alert">
			<p class="text-sm text-lb-ink">{copy.device.failed}</p>
			<OfferedActionButton
				id="retryDeviceSave"
				size="sm"
				class="min-h-11"
				iconOnly={short.current}
				run={() => work.retryDeviceSave(target)}
			>
				{#snippet icon()}{#if short.current}<HardDrive aria-hidden="true" />{/if}{/snippet}
			</OfferedActionButton>
		</div>
	{/if}
	{#if serverProblem}
		<div class="save-failure flex flex-wrap items-center gap-3" role="alert">
			<p class="text-sm text-lb-ink">{serverProblem}</p>
			<OfferedActionButton
				id="retrySave"
				size="sm"
				class="min-h-11"
				iconOnly={short.current}
				run={() => work.retrySave(target)}
			>
				{#snippet icon()}{#if short.current}<CloudUpload aria-hidden="true" />{/if}{/snippet}
			</OfferedActionButton>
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
	{:else if confirmation?.kind === 'discoveryNotSent'}
		<p class="text-sm text-lb-ink" role="alert">{copy.discovery.notSent}</p>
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
			{onDevice ? copy.stayed : copy.stayedUnprotected}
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

<style>
	@media (height < 480px) {
		.save-failure {
			flex-wrap: nowrap;
			gap: 0.25rem;
			align-items: start;
		}
		.save-failure p {
			flex: 1;
			min-width: 0;
			overflow-wrap: anywhere;
		}
	}
</style>

<script lang="ts">
	import { work as copy } from '#lib/strings/en.js';
	import { Dialog } from '#lib/components/ui/dialog/index.js';
	import OfferedActionButton from '#lib/components/actions/OfferedActionButton.svelte';
	import type { DraftState, ItemIdentity, WorkCoordinator } from '#lib/work/coordinator.svelte.js';

	/**
	 * The two blocking draft decisions (design-system.md, Dialogs):
	 * - a failed device read (D12): Retry, or continue without local
	 *   protection. Never decided silently; editing waits for the choice.
	 * - a device draft that no longer matches the server content: keep it or
	 *   use the current version.
	 * - a failed scan for this object's earlier-session records: check again,
	 *   or continue without them. Inline: only confirming waits for it.
	 * Escape closes a dialog without choosing; the same choice stays in the
	 * decision bar, so nothing is decided by dismissing.
	 */
	let {
		work,
		draft,
		target
	}: { work: WorkCoordinator; draft: DraftState | undefined; target: ItemIdentity | undefined } =
		$props();

	const decision = $derived(
		draft?.protection === 'readFailed' ? 'protection' : draft?.conflict ? 'conflict' : undefined
	);

	// Opens for each new decision; dismissing leaves the inline copy below.
	let dismissed = $state<string | undefined>();
	const key = $derived(decision && target ? `${decision}:${target.assignmentId}` : undefined);
	let open = $derived(!!key && dismissed !== key);

	let retry = $state<HTMLButtonElement | null>(null);
	let keep = $state<HTMLButtonElement | null>(null);
</script>

{#snippet protectionActions(inDialog: boolean)}
	<OfferedActionButton
		id="continueUnprotected"
		size={inDialog ? 'default' : 'sm'}
		run={() => work.continueWithoutProtection(target)}
	/>
	{#if inDialog}
		<OfferedActionButton
			id="retryDraftRead"
			variant="primary"
			label={copy.retry}
			bind:ref={retry}
			run={() => work.retryProtection(target)}
		/>
	{:else}
		<OfferedActionButton
			id="retryDraftRead"
			size="sm"
			label={copy.retry}
			run={() => work.retryProtection(target)}
		/>
	{/if}
{/snippet}

{#snippet conflictActions(inDialog: boolean)}
	<OfferedActionButton
		id="useCurrentVersion"
		size={inDialog ? 'default' : 'sm'}
		run={() => work.resolveConflict(target, 'useCurrent')}
	/>
	{#if inDialog}
		<OfferedActionButton
			id="keepMyChanges"
			variant="primary"
			bind:ref={keep}
			run={() => work.resolveConflict(target, 'keepMine')}
		/>
	{:else}
		<OfferedActionButton
			id="keepMyChanges"
			size="sm"
			run={() => work.resolveConflict(target, 'keepMine')}
		/>
	{/if}
{/snippet}

{#if decision === 'protection'}
	<div class="flex flex-wrap items-center gap-3" role="alert">
		<p class="text-sm text-lb-ink">{copy.protection.title}.</p>
		{#if !open}{@render protectionActions(false)}{/if}
	</div>
{:else if decision === 'conflict'}
	<div class="flex flex-wrap items-center gap-3" role="alert">
		<p class="text-sm text-lb-ink">{copy.conflictDraft.title}</p>
		{#if !open}{@render conflictActions(false)}{/if}
	</div>
{/if}

{#if draft?.recovery === 'failed'}
	<!-- Not a dialog: editing continues; only confirming waits (fail closed). -->
	<div class="flex max-w-[60ch] flex-col gap-2" role="alert" data-testid="recovery-failed">
		<p class="text-sm font-semibold text-lb-ink">{copy.recoveryFailed.title}</p>
		<p class="text-sm text-lb-muted">{copy.recoveryFailed.body}</p>
		<div class="flex flex-wrap gap-3">
			<OfferedActionButton
				id="retryRecoveryScan"
				size="sm"
				variant="primary"
				run={() => work.retryRecovery(target)}
			/>
			<OfferedActionButton
				id="continueWithoutRecovery"
				size="sm"
				run={() => work.continueWithoutRecovery(target)}
			/>
		</div>
	</div>
{/if}

{#if decision === 'protection'}
	<Dialog
		bind:open={() => open, (next) => !next && (dismissed = key)}
		title={copy.protection.title}
		description={copy.protection.body}
		initialFocus={() => retry}
	>
		<p class="text-sm text-lb-muted">{copy.protection.consequence}</p>
		{#snippet footer()}{@render protectionActions(true)}{/snippet}
	</Dialog>
{:else if decision === 'conflict'}
	<Dialog
		bind:open={() => open, (next) => !next && (dismissed = key)}
		title={copy.conflictDraft.title}
		description={copy.conflictDraft.body}
		initialFocus={() => keep}
	>
		{#snippet footer()}{@render conflictActions(true)}{/snippet}
	</Dialog>
{/if}

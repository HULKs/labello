<script lang="ts">
	import { work as copy } from '#lib/strings/en.js';
	import { findFeedback } from '#lib/feedback/feedback.svelte.js';
	import { StateGlyph } from '#lib/components/ui/state/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Dialog } from '#lib/components/ui/dialog/index.js';
	import OfferedActionButton from '#lib/components/actions/OfferedActionButton.svelte';
	import {
		sameSelection,
		type DisplayedItem,
		type StrandedInput,
		type WorkCoordinator,
		type WorkflowSelection
	} from '#lib/work/coordinator.svelte.js';

	/**
	 * Input the user still has to settle, oldest first (F6): edits another
	 * tab's takeover left saved nowhere, and device records of this object
	 * from an earlier session, which are never applied on their own. Every
	 * entry stays here, read-only, until the user copies or discards it, and
	 * leaving the workflow asks first meanwhile.
	 *
	 * Discard, from this button or command search, asks first: the dialog
	 * lists the entries as they were when it opened, and confirming discards
	 * exactly those. Entries arriving meanwhile are named and kept. Copy
	 * copies, and lets go of, the entries listed when it runs.
	 */
	let {
		work,
		selection,
		seen
	}: { work: WorkCoordinator; selection: WorkflowSelection | undefined; seen?: DisplayedItem } =
		$props();

	const feedback = findFeedback();
	const entries = $derived(
		work.stranded.filter((entry) => sameSelection(entry.selection, selection))
	);
	let choice = $state('');
	const selected = $derived.by(() => {
		for (const entry of entries) {
			if (!entry.discoveryAttempt || entry.geometry.kind !== 'overview') continue;
			for (const change of entry.geometry.changes) {
				const localId = change.annotationId;
				if (
					choice === JSON.stringify([entry.id, localId]) &&
					work.recoverablePlacement(seen, entry, localId)
				) {
					return { entry, localId, next: entry.discoveryAttempt.next === localId };
				}
			}
		}
	});
	const discoveries = $derived(entries.some((entry) => !!entry.discoveryAttempt));
	const origins = $derived({
		takeover: entries.some((entry) => entry.origin === 'takeover'),
		earlier: entries.some((entry) => entry.origin === 'earlierSession')
	});

	/** What the open discard dialog covers: fixed when it opened. */
	let discarding = $state.raw<StrandedInput[]>([]);
	let asking = $state(false);
	const covered = $derived(new Set(discarding.map((entry) => entry.id)));
	const arrived = $derived(entries.filter((entry) => !covered.has(entry.id)).length);
	let keep = $state<HTMLElement | null>(null);

	function askToDiscard() {
		if (entries.length === 0) return;
		discarding = [...entries];
		asking = true;
	}

	async function writeClipboard(text: string): Promise<void> {
		return navigator.clipboard.writeText(text);
	}

	function copyResult(message: string) {
		return (ok: boolean) => {
			if (ok) feedback?.toast(message);
			else feedback?.toast(copy.stranded.copyFailed, { tone: 'error' });
		};
	}
</script>

{#if entries.length > 0}
	<!-- Before a visit starts, the page can scroll. Keep recovery from
	     collapsing to zero height beside the start prompt on short screens. -->
	<section
		class="flex max-h-[50dvh] max-w-[60ch] flex-col gap-4 overflow-y-auto border-l-4 border-lb-warning pl-4 wrap-anywhere"
		class:shrink-0={!work.isActive(selection)}
		role="alert"
		aria-labelledby="stranded-title"
		aria-describedby="stranded-body"
		data-testid="stranded-changes"
	>
		<div class="flex items-start gap-3">
			<span class="mt-1"><StateGlyph state="warning" /></span>
			<div class="flex min-w-0 flex-col gap-2">
				<h2 id="stranded-title" class="text-xl font-bold text-lb-ink">
					{discoveries
						? copy.discovery.retainedTitle
						: copy.stranded.title(entries.length, origins)}
				</h2>
				<p id="stranded-body" class="text-base text-lb-muted">
					{discoveries ? copy.discovery.retainedBody : copy.stranded.body(origins)}
				</p>
				<!-- Selectable, so each entry's values survive even if the clipboard is refused. -->
				<ul class="flex flex-col divide-y divide-lb-rule">
					{#each entries as entry (entry.id)}
						<li class="flex min-w-0 flex-col py-2" data-testid="stranded-entry">
							<span class="text-sm text-lb-muted">
								{entry.discoveryAttempt
									? copy.discovery.entry(entry.imageId)
									: copy.stranded.entry(entry.imageId, entry.origin)}
							</span>
							{#if entry.discoveryAttempt && entry.geometry.kind === 'overview'}
								<p>
									{entry.discoveryAttempt.operationId
										? copy.discovery.unresolved
										: copy.discovery.pendingNext}
								</p>
								{#each entry.geometry.changes as change (change.annotationId)}
									{#if change.kind !== 'remove'}
										<p>
											{copy.discovery.name(change.annotationId === entry.discoveryAttempt.next)} · {copy.stranded.values(
												change.geometry
											)}
										</p>
										{#if work.recoverablePlacement(seen, entry, change.annotationId)}
											<label class="flex min-h-11 items-center gap-2">
												<input
													type="radio"
													name="recover-placement"
													value={JSON.stringify([entry.id, change.annotationId])}
													bind:group={choice}
												/>
												{copy.discovery.select(change.annotationId === entry.discoveryAttempt.next)}
											</label>
										{/if}
									{:else}
										<p>{copy.discovery.deleted(change.annotationId, change.expectedVersion)}</p>
									{/if}
								{/each}
							{:else}
								<span
									class="font-mono text-sm whitespace-pre-wrap text-lb-ink select-all"
									data-testid="stranded-values"
								>
									{copy.stranded.values(entry.geometry)}
								</span>
							{/if}
						</li>
					{/each}
				</ul>
			</div>
		</div>
		<div class="flex flex-wrap gap-3 pl-8">
			{#if selected}
				<OfferedActionButton
					id="restoreDiscovery"
					label={copy.discovery.restore(selected.next)}
					run={() => selected && work.restoreDiscovery(seen, selected.entry.id, selected.localId)}
				/>
			{/if}
			<OfferedActionButton
				id="copyMyChanges"
				variant="primary"
				run={() =>
					work.copyStranded(
						entries.map((entry) => entry.id),
						writeClipboard,
						copyResult(discoveries ? copy.discovery.copied : copy.stranded.copied)
					)}
			/>
			<OfferedActionButton id="discardMyChanges" run={askToDiscard} />
		</div>
	</section>
{/if}

<Dialog
	bind:open={asking}
	title={copy.stranded.discard.title(discarding.length)}
	description={discarding.some((entry) => !!entry.discoveryAttempt)
		? copy.discovery.discard
		: copy.stranded.discard.body}
	initialFocus={() => keep}
>
	<ul class="flex flex-col divide-y divide-lb-rule wrap-anywhere" data-testid="discard-list">
		{#each discarding as entry (entry.id)}
			<li class="flex min-w-0 flex-col py-2">
				<span class="text-sm text-lb-muted">
					{entry.discoveryAttempt
						? copy.discovery.entry(entry.imageId)
						: copy.stranded.entry(entry.imageId, entry.origin)}
				</span>
				<span class="font-mono text-sm whitespace-pre-wrap text-lb-ink">
					{copy.stranded.values(entry.geometry)}
				</span>
			</li>
		{/each}
	</ul>
	{#if arrived > 0}
		<p class="text-sm text-lb-ink" role="status" data-testid="discard-arrived">
			{copy.stranded.discard.arrived(arrived)}
		</p>
	{/if}
	{#snippet footer()}
		<Button bind:ref={keep} onclick={() => (asking = false)}>{copy.stranded.discard.cancel}</Button>
		{#if asking}
			<OfferedActionButton
				id="confirmDiscard"
				variant="dangerFilled"
				run={() => {
					work.discardStranded(discarding.map((entry) => entry.id));
					asking = false;
				}}
			/>
		{/if}
	{/snippet}
</Dialog>

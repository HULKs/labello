<script lang="ts">
	import type { DispositionProposal, OriginalDisposition } from '#lib/api/contract.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { comparison, guide, workspace } from '#lib/strings/en.js';

	/**
	 * What every source box of this submission became, and the reviewer's
	 * correction of it (REV-14, MIG-27). A pose is corrected on the canvas;
	 * an exclusion or its reason is corrected here.
	 */
	let {
		dispositions,
		guideNumbers,
		proposals,
		editable,
		onexclude,
		onkeep
	}: {
		dispositions: readonly OriginalDisposition[];
		guideNumbers?: ReadonlyMap<string, number>;
		/** The local draft's replacement for a box, by its object group. */
		proposals: ReadonlyMap<string, DispositionProposal>;
		editable: boolean;
		onexclude: (disposition: OriginalDisposition) => void;
		onkeep: (disposition: OriginalDisposition) => void;
	} = $props();

	const copy = workspace.review.conversion;
	const tally = (kind: OriginalDisposition['status']['kind']) =>
		dispositions.filter((entry) => entry.status.kind === kind).length;

	function words(entry: OriginalDisposition['status'] | DispositionProposal): string {
		switch (entry.kind) {
			case 'pending':
				return comparison.disposition.pending;
			case 'annotated':
				return comparison.disposition.annotated;
			case 'skeleton':
				return comparison.disposition.skeleton;
			default:
				return comparison.disposition.exclude(comparison.disposition.reasons[entry.reason]);
		}
	}
	const noteOf = (entry: OriginalDisposition['status'] | DispositionProposal) =>
		'note' in entry ? entry.note : undefined;
</script>

<section class="flex flex-col gap-2" data-testid="disposition-list">
	<h3 class="text-sm font-semibold text-lb-ink">{copy.heading}</h3>
	{#if dispositions.length > 1}
		<p class="text-sm text-lb-muted tabular-nums">
			{copy.counts(tally('annotated'), tally('excluded'), tally('pending'))}
		</p>
	{/if}
	<ul class="flex flex-col">
		{#each dispositions as entry, index (entry.objectGroupId)}
			{@const proposal = proposals.get(entry.objectGroupId)}
			{@const shown = proposal ?? entry.status}
			{@const change =
				shown.kind === 'excluded' || shown.kind === 'exclude'
					? copy.changeReason
					: guide.exclude.confirm}
			{@const name = comparison.disposition.guide(
				guideNumbers?.get(entry.objectGroupId) ?? index + 1
			)}
			<li class="flex flex-col gap-1 border-t border-lb-rule py-2 text-sm first:border-t-0">
				<span class="font-semibold text-lb-ink">{name}</span>
				<span class="text-lb-muted">
					{words(shown)}{#if proposal}<span> ({copy.proposed.toLowerCase()})</span>{/if}
				</span>
				{#if noteOf(shown)}
					<span class="whitespace-pre-wrap text-lb-muted">{noteOf(shown)}</span>
				{/if}
				{#if editable}
					<span class="flex flex-wrap gap-2">
						<Button aria-label="{name}: {change}" onclick={() => onexclude(entry)}>{change}</Button>
						{#if proposal}
							<Button
								variant="quiet"
								aria-label="{name}: {copy.keep}"
								onclick={() => onkeep(entry)}
							>
								{copy.keep}
							</Button>
						{/if}
					</span>
				{/if}
			</li>
		{/each}
	</ul>
</section>

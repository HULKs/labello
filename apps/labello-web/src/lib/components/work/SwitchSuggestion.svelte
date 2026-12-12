<script lang="ts">
	import type { WorkflowOpportunity, WorkKind } from '#lib/api/contract.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { workspace as copy } from '#lib/strings/en.js';

	/**
	 * The workflow-switch suggestion (A1, package 23): a strip above the
	 * decision bar at an item boundary. It never takes focus or blocks the
	 * next decision; the region announces politely. Stay here tells the
	 * server, which stops suggesting for this workflow.
	 */
	let {
		opportunity,
		kind,
		review,
		onswitch,
		onstay
	}: {
		opportunity: WorkflowOpportunity;
		kind: WorkKind;
		/** The suggested workflow needs review after labeling. */
		review: boolean;
		onswitch: () => void;
		onstay: () => void;
	} = $props();

	const message = $derived(
		kind === 'review'
			? copy.switchSuggestion.reviewer(opportunity.name, opportunity.availableImages)
			: copy.switchSuggestion.annotator(opportunity.name, opportunity.lastWorkflowImages, review)
	);
</script>

<section
	aria-label={copy.switchSuggestion.region}
	data-testid="switch-suggestion"
	class="motion-fade flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-lb-rule bg-lb-raised px-4 py-2"
>
	<p class="min-w-0 flex-1 basis-60 text-sm text-lb-ink" role="status" aria-live="polite">
		{message}
	</p>
	<div class="flex shrink-0 gap-2">
		<Button variant="secondary" onclick={onswitch}>
			{copy.switchSuggestion.switchTo(opportunity.name)}
		</Button>
		<Button variant="quiet" onclick={onstay}>{copy.switchSuggestion.stay}</Button>
	</div>
</section>

<script lang="ts">
	import type { SuggestionReason, WorkflowOpportunity } from '#lib/api/contract.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { workspace as copy } from '#lib/strings/en.js';

	/**
	 * The workflow-switch suggestion lives in Workflow while editing and
	 * above the decision bar at exhaustion. It never takes focus or blocks the
	 * next decision; the region announces politely. Stay here tells the
	 * server to start a fresh dwell for this pass.
	 */
	let {
		opportunity,
		inPanel,
		refreshing,
		kindId,
		reason,
		onswitch,
		onstay
	}: {
		opportunity: WorkflowOpportunity;
		inPanel: boolean;
		refreshing: boolean;
		kindId?: string;
		reason?: SuggestionReason | null;
		onswitch: () => void;
		onstay: () => void;
	} = $props();

	const label = $derived(copy.switchSuggestion.kind(kindId));
	const details = $derived(
		[label, copy.title(opportunity.leadingPass)].filter(Boolean).join(' · ')
	);
	const title = $derived([opportunity.name, details].join(' · '));
</script>

<section
	aria-label={copy.switchSuggestion.region}
	data-testid="switch-suggestion"
	class="motion-fade flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-lb-rule bg-lb-raised px-2 py-1 sm:px-4 sm:py-2 {inPanel
		? 'border-b'
		: 'max-h-[35dvh] overflow-y-auto'}"
>
	<p
		class="min-w-0 flex-1 basis-60 text-sm text-lb-ink"
		role="status"
		aria-live="polite"
		aria-atomic="true"
	>
		<strong class="flex flex-wrap gap-x-1 font-semibold" {title}>
			<span class="truncate {inPanel ? 'basis-full' : ''}">{opportunity.name}</span>
			<span class={inPanel ? 'text-lb-muted' : undefined}>
				{inPanel ? details : ` · ${details}`}
			</span>
		</strong>
		{copy.switchSuggestion.reasons[reason ?? 'available']}
	</p>
	<div class="flex flex-wrap gap-2" role="group" aria-disabled={refreshing}>
		<Button
			variant="secondary"
			aria-label={copy.switchSuggestion.switchTo(opportunity.name, opportunity.leadingPass)}
			onclick={onswitch}
		>
			{copy.switchSuggestion.switch}
		</Button>
		<Button variant="quiet" onclick={onstay}>{copy.switchSuggestion.stay}</Button>
	</div>
</section>

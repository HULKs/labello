<script lang="ts">
	import type { SuggestionReason, WorkflowOpportunity } from '#lib/api/contract.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { workspace as copy } from '#lib/strings/en.js';

	/**
	 * The workflow-switch suggestion (A1, package 23): a strip above the
	 * decision bar at an item boundary. It never takes focus or blocks the
	 * next decision; the region announces politely. Stay here tells the
	 * server to wait before suggesting another switch.
	 */
	let {
		opportunity,
		kindId,
		reason,
		onswitch,
		onstay
	}: {
		opportunity: WorkflowOpportunity;
		kindId?: string;
		reason?: SuggestionReason | null;
		onswitch: () => void;
		onstay: () => void;
	} = $props();

	const label = $derived(copy.switchSuggestion.kind(kindId));
	const title = $derived(label ? `${opportunity.name} · ${label}` : opportunity.name);
</script>

<section
	aria-label={copy.switchSuggestion.region}
	data-testid="switch-suggestion"
	class="motion-fade flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-lb-rule bg-lb-raised px-4 py-2"
>
	<p
		class="min-w-0 flex-1 basis-60 text-sm text-lb-ink"
		role="status"
		aria-live="polite"
		aria-atomic="true"
	>
		<strong class="flex gap-1 font-semibold" {title}>
			<span class="truncate">{opportunity.name}</span>
			{#if label}<span class="shrink-0"> · {label}</span>{/if}
		</strong>
		{copy.switchSuggestion.reasons[reason ?? 'available']}
	</p>
	<div class="flex shrink-0 gap-2">
		<Button
			variant="secondary"
			aria-label={copy.switchSuggestion.switchTo(title)}
			onclick={onswitch}
		>
			{copy.switchSuggestion.switch}
		</Button>
		<Button variant="quiet" onclick={onstay}>{copy.switchSuggestion.stay}</Button>
	</div>
</section>

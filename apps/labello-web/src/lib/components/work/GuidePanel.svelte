<script lang="ts">
	import type { ConversionGuide } from '#lib/api/contract.js';
	import { StateGlyph } from '#lib/components/ui/state/index.js';
	import { comparison, guide as copy } from '#lib/strings/en.js';

	/**
	 * The box a pose is converted from (package 34): its workflow and frozen
	 * version, whether it changed since, and what is already recorded for it.
	 */
	let {
		guide,
		workflow,
		recorded = true
	}: {
		guide: ConversionGuide;
		workflow: string;
		/** Say what is saved for the box; a reviewer reads that in the list below. */
		recorded?: boolean;
	} = $props();

	const status = $derived(guide.disposition.status);
	const newer = $derived(guide.annotation.version !== guide.frozenVersion);
</script>

<section class="flex flex-col gap-2 px-4 text-sm text-lb-muted" data-testid="guide-panel">
	<h3 class="font-semibold text-lb-ink">{copy.heading}</h3>
	<p>{copy.from(workflow, guide.frozenVersion)}</p>
	{#if guide.deleted || guide.requiresReconciliation}
		<p class="flex items-start gap-2 text-lb-ink" role="note">
			<span class="mt-0.5"><StateGlyph state="warning" /></span>
			{guide.deleted ? copy.deleted : copy.changed(guide.annotation.version)}
		</p>
	{:else if newer}
		<p>{copy.moved(guide.annotation.version)}</p>
	{/if}
	{#if !recorded}<!-- the disposition list says it -->
	{:else if status.kind === 'annotated'}
		<p>{copy.saved}</p>
	{:else if status.kind === 'excluded'}
		<p>{copy.excluded(comparison.disposition.reasons[status.reason])}</p>
		{#if status.note}<p class="whitespace-pre-wrap">{status.note}</p>{/if}
	{/if}
</section>

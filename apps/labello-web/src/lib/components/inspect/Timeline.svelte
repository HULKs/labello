<script lang="ts">
	import type { TimelineRow } from '#lib/api/contract.js';
	import { formatUtc, humanize, inspect } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';

	const copy = inspect.history;

	/**
	 * The image's recorded events, newest first, pinned to the sequence of the
	 * first page so later events never shift the pages being read. Geometry is
	 * not part of the timeline.
	 */
	let {
		rows,
		workflowName,
		loading,
		failed,
		hasEarlier,
		onearlier
	}: {
		rows: readonly TimelineRow[];
		workflowName: (id: string) => string;
		loading: boolean;
		failed: boolean;
		hasEarlier: boolean;
		onearlier: () => void;
	} = $props();

	const id = $props.id();
</script>

<section aria-labelledby="{id}-title" class="flex flex-col gap-3" data-testid="inspect-history">
	<div class="flex items-baseline gap-3">
		<h3 id="{id}-title" class="text-base font-bold text-lb-ink">{copy.title}</h3>
	</div>
	{#if failed}
		<p class="text-sm text-lb-danger" role="alert">{copy.failed}</p>
	{:else if !rows.length && loading}
		<p class="text-sm text-lb-muted" role="status">{copy.loading}</p>
	{:else if !rows.length}
		<p class="text-sm text-lb-muted">{copy.empty}</p>
	{:else}
		<ol class="flex flex-col" aria-label={copy.title}>
			{#each rows as row (row.sequence)}
				<li
					class="grid grid-cols-[3.5rem_1fr] gap-x-3 border-b border-lb-rule py-2.5 last:border-b-0"
				>
					<span class="font-mono text-xs text-lb-muted tabular-nums">
						{copy.sequence(row.sequence)}
					</span>
					<div class="flex min-w-0 flex-col gap-0.5">
						<p class="text-sm">
							<span class="font-semibold text-lb-ink">{humanize(row.action)}</span>
							<span class="text-lb-muted"> · {row.actor}</span>
						</p>
						{#if row.workflows.length}
							<p class="truncate text-sm text-lb-muted">
								{row.workflows.map(workflowName).join(', ')}
							</p>
						{/if}
						{#if row.decision}
							<p class="text-sm text-lb-ink">{copy.decision(humanize(row.decision))}</p>
						{/if}
						{#if row.exclusionCategory}
							<p class="text-sm text-lb-ink">{copy.exclusion(humanize(row.exclusionCategory))}</p>
						{/if}
						{#if row.reason}
							<p class="text-sm break-words text-lb-ink italic">{copy.reason(row.reason)}</p>
						{/if}
						{#each row.reviews.filter((review) => review.comment) as review, index (index)}
							<p class="text-sm break-words text-lb-ink italic">
								{copy.reason(review.comment ?? '')}
							</p>
						{/each}
						<p class="text-xs text-lb-muted">
							<time datetime={row.timestamp}>{formatUtc(row.timestamp)}</time>
						</p>
					</div>
				</li>
			{/each}
		</ol>
		{#if hasEarlier}
			<Button size="sm" class="self-start" disabled={loading} onclick={onearlier}>
				{copy.earlier}
			</Button>
		{/if}
	{/if}
</section>

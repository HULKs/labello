<script lang="ts">
	import { useApi } from '#lib/app-context.js';
	import type { ExportDiagnostics } from '#lib/api/contract.js';
	import { delivery as copy } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';

	/** One export's omitted and blocked images, read page by page on demand. */
	let { datasetId, jobId }: { datasetId: string; jobId: string } = $props();

	const api = useApi();
	let rows = $state<ExportDiagnostics['rows']>([]);
	let next = $state<number | null>(0);
	let loading = $state(false);
	let failed = $state(false);

	async function more() {
		if (next === null || loading) return;
		loading = true;
		const answer = await api.exports.diagnostics(datasetId, jobId, { offset: next, limit: 50 });
		loading = false;
		failed = !answer.ok;
		if (!answer.ok) return;
		rows = [...rows, ...answer.value.rows];
		next = answer.value.nextOffset ?? null;
	}
	void more();
</script>

<div class="flex flex-col gap-2 py-2" data-testid="export-details">
	{#if rows.length}
		<ul class="flex flex-col gap-1 text-sm">
			{#each rows as row, index (index)}
				<li class="flex flex-wrap gap-x-3">
					{#if 'omitted' in row}
						<span>
							{copy.detailOmitted(copy.omissionReasons[row.omitted.reason] ?? row.omitted.reason)}
						</span>
						<span class="font-mono text-lb-muted">{row.omitted.imageId}</span>
					{:else}
						<span class="text-lb-danger">{copy.detailBlocked(row.blocked.reason)}</span>
						<span class="font-mono text-lb-muted">{row.blocked.imageId ?? row.blocked.target}</span>
					{/if}
				</li>
			{/each}
		</ul>
	{:else if !loading && !failed}
		<p class="text-sm text-lb-muted">{copy.detailsEmpty}</p>
	{/if}
	{#if failed}
		<p class="text-sm text-lb-danger" role="alert">{copy.detailsFailed}</p>
	{/if}
	{#if next !== null && (rows.length || failed)}
		<div>
			<Button size="sm" onclick={() => void more()}>
				{failed ? copy.retry : copy.detailsMore}
			</Button>
		</div>
	{/if}
</div>

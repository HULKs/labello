<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi } from '#lib/app-context.js';
	import { unwrap } from '#lib/api/errors.js';
	import type { ImportSeverity } from '#lib/api/contract.js';
	import { Field, Select } from '#lib/components/ui/field/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	let {
		userId,
		jobId,
		revision,
		code
	}: { userId: string; jobId: string; revision: string; code: string } = $props();
	const api = useApi();
	let severity = $state<ImportSeverity | undefined>();
	let expanded = $state(false);
	let cursors = $state<(string | undefined)[]>([undefined]);
	const page = createQuery(() => ({
		queryKey: ['import-examples', userId, jobId, revision, code, severity, cursors.at(-1)],
		enabled: expanded,
		gcTime: 0,
		staleTime: 0,
		retry: false,
		queryFn: async ({ signal }) => {
			const examples = unwrap(
				await api.imports.diagnostics(jobId, code, cursors.at(-1), signal, severity)
			);
			if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
			// The occurrence endpoint has no revision in its response. Verify the plan
			// still belongs to this editor before attaching examples to its counts.
			if (unwrap(await api.imports.draft(jobId, signal)).revision !== revision)
				throw new Error('Import changed');
			return examples;
		}
	}));
</script>

<details
	ontoggle={(e) => {
		expanded = e.currentTarget.open;
		if (!expanded) cursors = [undefined];
	}}
>
	<summary class="w-fit cursor-pointer py-2">Examples for {code}</summary>
	{#if expanded}
		<Field label="Example severity" class="max-w-72">
			{#snippet control(attrs)}
				<Select
					{...attrs}
					value={severity ?? ''}
					onchange={(e: Event) => {
						severity = ((e.currentTarget as HTMLSelectElement).value || undefined) as
							ImportSeverity | undefined;
						cursors = [undefined];
					}}
				>
					<option value="">All severities</option>
					<option value="error">Error</option>
					<option value="warning_requires_ack">Warning requiring acknowledgement</option>
					<option value="warning">Warning</option>
					<option value="info">Information</option>
					<option value="unknown">Unknown</option>
				</Select>
			{/snippet}
		</Field>
		{#if page.isPending || page.isFetching}<p role="status">Loading examples…</p>
		{:else if page.isError}<p role="status">
				Examples unavailable. If the import changed, reload it.
			</p>
			<Button onclick={() => page.refetch()}>Retry examples</Button>
		{:else if page.data}
			<p role="status">Page {cursors.length} · {page.data.total ?? 0} occurrences</p>
			<ul class="divide-y divide-lb-rule">
				{#each page.data.diagnostics ?? [] as entry (entry.diagnosticId)}
					<li class="py-2 break-words">
						<strong>{entry.severity}</strong> · {entry.safeSummary || entry.code}
						<small class="block text-lb-muted">
							{entry.diagnosticId}{entry.impact?.changesCoverage ? ' · Changes coverage' : ''}{entry
								.impact?.discardsMetadata
								? ' · Discards metadata'
								: ''}
						</small>
						{#if entry.source?.relativePath}<span class="block text-sm">
								{entry.source.relativePath}{entry.source.line ? ' · line ' + entry.source.line : ''}
							</span>{/if}
					</li>
				{/each}
			</ul>
			<div class="flex flex-wrap gap-2">
				{#if cursors.length > 1}<Button onclick={() => (cursors = cursors.slice(0, -1))}>
						Previous examples
					</Button>{/if}
				{#if page.data.nextCursor}<Button
						onclick={() => {
							if (page.data?.nextCursor) cursors = [...cursors, page.data.nextCursor];
						}}
					>
						Next examples
					</Button>{/if}
			</div>
		{/if}
	{/if}
</details>

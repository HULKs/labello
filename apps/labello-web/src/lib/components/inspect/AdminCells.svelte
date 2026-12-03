<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi } from '#lib/app-context.js';
	import { unwrap } from '#lib/api/errors.js';
	import { decimal } from '#lib/api/shape.js';
	import type { DatasetView } from '#lib/data/dataset.svelte.js';
	import { formatBytes, formatSize, inspect } from '#lib/strings/en.js';

	/**
	 * Data-admin columns for one visible row. The compact tile carries no
	 * metadata, so each visible row reads it on demand; rows that scroll away
	 * stop asking.
	 */
	let { dataset, imageId }: { dataset: DatasetView; imageId: string } = $props();

	const api = useApi();
	const metadata = createQuery(() => ({
		queryKey: dataset.key('inspect', 'metadata', imageId),
		queryFn: async () => unwrap(await api.inspect.metadata(dataset.id, imageId))
	}));
	const meta = $derived(metadata.data);
	const statuses = $derived(meta ? Object.values(meta.workflowStatus) : []);
	const done = $derived(statuses.filter((status) => status === 'completed').length);
</script>

{#if meta}
	<td class="px-2 font-mono text-sm tabular-nums">{formatSize(meta.width, meta.height)}</td>
	<td class="px-2 font-mono text-sm tabular-nums">{formatBytes(decimal(meta.bytes))}</td>
	<td class="truncate px-2 font-mono text-xs text-lb-muted" title={meta.canonicalPath}>
		{meta.canonicalPath}
	</td>
	<td class="px-2 text-sm">
		{statuses.length
			? `${done} of ${statuses.length} ${inspect.statusName('completed').toLowerCase()}`
			: '–'}
	</td>
{:else}
	<td colspan="4" class="px-2 text-sm text-lb-faint">{inspect.adminColumnsLoading}</td>
{/if}

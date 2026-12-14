<script lang="ts">
	import type { InspectionTile } from '#lib/api/contract.js';
	import { decimal } from '#lib/api/shape.js';
	import { formatBytes, formatSize, inspect } from '#lib/strings/en.js';
	let { meta, total }: { meta: InspectionTile['admin']; total: number } = $props();
</script>

{#if meta}
	<td class="px-2 font-mono text-sm tabular-nums">{formatSize(meta.width, meta.height)}</td>
	<td class="px-2 font-mono text-sm tabular-nums">{formatBytes(decimal(meta.bytes))}</td>
	<td class="truncate px-2 font-mono text-xs text-lb-muted" title={meta.canonicalPath}>
		{meta.canonicalPath}
	</td>
	<td class="px-2 text-sm">
		{total
			? `${meta.completedWorkflows} of ${total} ${inspect.statusName('completed').toLowerCase()}`
			: '–'}
	</td>
{:else}
	<td colspan="4" class="px-2 text-sm text-lb-faint">—</td>
{/if}

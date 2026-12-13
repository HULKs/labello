<script lang="ts">
	import type { StatisticsLinks } from '#lib/navigation/overlays.js';
	import type { StatisticsSummary } from '#lib/api/contract.js';
	import { DataTable, type Column } from '#lib/components/ui/table/index.js';
	import { formatCount, stats } from '#lib/strings/en.js';

	const copy = stats.progress;
	type Row = StatisticsSummary['data']['progress'] & { id: string; name: string };
	let { rows, links }: { rows: Row[]; links?: StatisticsLinks } = $props();
	const columns = $derived<Column<Row>[]>([
		{
			key: 'name',
			label: links ? copy.datasetColumn : copy.columns.workflow,
			value: (row: Row) => row.name,
			sortable: true
		},
		{
			key: 'completed',
			label: copy.completeColumn,
			value: (row: Row) => row.completed,
			cell: completed,
			align: 'end',
			sortable: true
		},
		{
			key: 'eligible',
			label: copy.eligibleColumn,
			value: (row: Row) => row.eligible,
			cell: eligible,
			align: 'end',
			sortable: true
		},
		{
			key: 'percent',
			label: copy.shareColumn,
			value: (row: Row) => row.percent ?? copy.notEligible,
			cell: share,
			align: 'end',
			sortable: true
		}
	]);
</script>

{#snippet completed(row: Row)}{formatCount(row.completed)}{/snippet}
{#snippet eligible(row: Row)}{formatCount(row.eligible)}{/snippet}
{#snippet share(row: Row)}
	{#if row.percent == null}{copy.notEligible}
	{:else}
		<span class="inline-flex items-center gap-3 font-semibold">
			<span
				aria-hidden="true"
				class="hidden h-2 w-24 overflow-hidden rounded-sm bg-lb-sunken min-[48rem]:block"
			>
				<span class="block h-full bg-lb-signal" style:width={row.percent + '%'}></span>
			</span>
			<span class="text-right sm:min-w-16">{copy.share(row.percent)}</span>
		</span>
	{/if}
{/snippet}
<DataTable
	caption={links ? copy.datasetsCaption : copy.perWorkflowCaption}
	{columns}
	{rows}
	rowKey={(row: Row) => row.id}
	rowHref={links ? (row: Row) => links.href(row.id) : undefined}
	onrowopen={links ? (row: Row) => links.open(row.id) : undefined}
/>

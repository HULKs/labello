<script lang="ts" generics="Row">
	import ArrowDownIcon from '@lucide/svelte/icons/arrow-down';
	import ArrowUpIcon from '@lucide/svelte/icons/arrow-up';
	import ArrowUpDownIcon from '@lucide/svelte/icons/arrow-up-down';
	import { ui } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import { Select } from '#lib/components/ui/field/index.js';
	import type { Column, SortState } from './types.js';

	/**
	 * A native table with a caption. Sortable headers are buttons inside
	 * `aria-sort` header cells. A row that opens something is clickable and its
	 * first cell holds the one real link. On Compact the table becomes a list of
	 * two-line rows, never a horizontally scrolling page; a labelled native
	 * select there offers the same sort keys and directions as the headers.
	 */
	let {
		caption,
		hideCaption = false,
		columns,
		rows,
		rowKey,
		rowHref,
		onrowopen,
		sort = $bindable(),
		dense = false,
		class: className
	}: {
		caption: string;
		/** Hide the caption visually when the page heading says the same. */
		hideCaption?: boolean;
		columns: readonly Column<Row>[];
		rows: readonly Row[];
		rowKey: (row: Row) => string;
		rowHref?: (row: Row) => string;
		/** Handle an ordinary link activation in place. Modified clicks keep the native href. */
		onrowopen?: (row: Row) => void;
		sort?: SortState;
		/** Inspect's dense table: 40 px rows. */
		dense?: boolean;
		class?: string;
	} = $props();

	const sorted = $derived.by(() => {
		const current = sort;
		const column = current && columns.find((candidate) => candidate.key === current.key);
		if (!current || !column) return rows;
		const factor = current.direction === 'ascending' ? 1 : -1;
		return rows.toSorted((a, b) => {
			const left = column.value(a);
			const right = column.value(b);
			return (
				factor *
				(typeof left === 'number' && typeof right === 'number'
					? left - right
					: String(left).localeCompare(String(right), 'en', { numeric: true }))
			);
		});
	});

	function toggleSort(key: string) {
		sort =
			sort?.key === key
				? { key, direction: sort.direction === 'ascending' ? 'descending' : 'ascending' }
				: { key, direction: 'ascending' };
	}

	function follow(event: MouseEvent, row: Row) {
		if (
			!onrowopen ||
			event.button !== 0 ||
			event.ctrlKey ||
			event.metaKey ||
			event.shiftKey ||
			event.altKey
		)
			return;
		event.preventDefault();
		onrowopen(row);
	}

	function openRow(event: MouseEvent) {
		const target = event.target as Element;
		if (target.closest('a, button, input, select, textarea, [role="button"]')) return;
		(event.currentTarget as HTMLElement)
			.querySelector<HTMLAnchorElement>('a[data-row-link]')
			?.click();
	}

	const [first, ...others] = $derived(columns);

	const directions = ['ascending', 'descending'] as const;
	const sortable = $derived(columns.filter((column) => column.sortable));
	const sortChoice = $derived(sort ? `${sort.key}:${sort.direction}` : '');
	const uid = $props.id();

	function numeric(column: (typeof columns)[number]): boolean {
		const sample = rows[0];
		return sample === undefined ? column.align === 'end' : typeof column.value(sample) === 'number';
	}

	function chooseSort(event: Event) {
		const [key, direction] = (event.currentTarget as HTMLSelectElement).value.split(':');
		if (key && (direction === 'ascending' || direction === 'descending')) sort = { key, direction };
	}
</script>

{#snippet value(column: (typeof columns)[number], row: (typeof rows)[number])}
	{#if column.cell}{@render column.cell(row)}{:else}{column.value(row)}{/if}
{/snippet}

{#snippet primary(row: (typeof rows)[number])}
	{#if first}
		{#if rowHref}
			<a
				data-row-link
				href={rowHref(row)}
				onclick={(event) => follow(event, row)}
				class="font-semibold text-lb-ink underline-offset-4 hover:underline"
			>
				{@render value(first, row)}
			</a>
		{:else}
			{@render value(first, row)}
		{/if}
	{/if}
{/snippet}

<div class={cn('min-w-0', className)}>
	<table class="w-full border-collapse text-sm max-sm:hidden">
		<caption class={hideCaption ? 'sr-only' : 'pb-3 text-left text-lg font-semibold'}>
			{caption}
		</caption>
		<thead>
			<tr class="border-b border-lb-rule">
				{#each columns as column (column.key)}
					<th
						scope="col"
						aria-sort={sort?.key === column.key
							? sort.direction
							: column.sortable
								? 'none'
								: undefined}
						class={cn(
							'h-11 px-3 font-semibold text-muted-foreground',
							column.align === 'end' ? 'text-right' : 'text-left'
						)}
					>
						{#if column.sortable}
							<button
								type="button"
								class={cn(
									'-mx-2 inline-flex h-11 items-center gap-1.5 rounded-control px-2 focus-inset hover:text-lb-ink',
									column.align === 'end' && 'flex-row-reverse'
								)}
								onclick={() => toggleSort(column.key)}
							>
								{column.label}
								{#if sort?.key === column.key}
									{#if sort.direction === 'ascending'}
										<ArrowUpIcon class="size-4" strokeWidth={1.75} aria-hidden="true" />
									{:else}
										<ArrowDownIcon class="size-4" strokeWidth={1.75} aria-hidden="true" />
									{/if}
								{:else}
									<ArrowUpDownIcon
										class="size-4 opacity-60"
										strokeWidth={1.75}
										aria-hidden="true"
									/>
								{/if}
							</button>
						{:else}
							{column.label}
						{/if}
					</th>
				{/each}
			</tr>
		</thead>
		<tbody>
			{#each sorted as row (rowKey(row))}
				<tr
					class={cn(
						'border-b border-lb-rule hover:bg-lb-raised',
						dense ? 'h-10' : 'h-11',
						rowHref && 'cursor-pointer'
					)}
					onclick={rowHref ? openRow : undefined}
				>
					{#each columns as column, index (column.key)}
						<td
							class={cn(
								'px-3 text-lb-ink',
								column.align === 'end' && 'text-right',
								column.mono && 'font-mono text-[0.9em]'
							)}
						>
							{#if index === 0}{@render primary(row)}{:else}{@render value(column, row)}{/if}
						</td>
					{/each}
				</tr>
			{/each}
		</tbody>
	</table>

	<!-- Compact: two-line rows. -->
	<section class="sm:hidden" aria-label={caption}>
		{#if !hideCaption || sortable.length}
			<div class="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 pb-3">
				{#if !hideCaption}<h3 class="text-lg font-semibold">{caption}</h3>{/if}
				{#if sortable.length}
					<div class="flex min-w-0 flex-col gap-1.5 max-[22rem]:w-full">
						<label for="{uid}-sort" class="text-sm font-semibold text-lb-ink">{ui.sortBy}</label>
						<Select id="{uid}-sort" value={sortChoice} onchange={chooseSort}>
							{#if !sort}<option value="" disabled>{ui.unsorted}</option>{/if}
							{#each sortable as column (column.key)}
								{#each directions as direction (direction)}
									<option value="{column.key}:{direction}">
										{ui.sortOption(column.label, direction, numeric(column))}
									</option>
								{/each}
							{/each}
						</Select>
					</div>
				{/if}
			</div>
		{/if}
		<ul class="divide-y divide-lb-rule border-y border-lb-rule">
			{#each sorted as row (rowKey(row))}
				<li class="flex min-h-14 flex-col justify-center gap-0.5 px-1 py-2">
					<span class="text-base">{@render primary(row)}</span>
					<span class="flex flex-wrap gap-x-4 text-sm text-lb-muted">
						{#each others as column (column.key)}
							<span>
								{column.label}
								<span class={cn('text-lb-ink', column.mono && 'font-mono text-[0.9em]')}>
									{@render value(column, row)}
								</span>
							</span>
						{/each}
					</span>
				</li>
			{/each}
		</ul>
	</section>
</div>

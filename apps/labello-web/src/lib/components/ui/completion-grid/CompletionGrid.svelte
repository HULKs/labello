<script lang="ts">
	import {
		completionCells,
		type CompletionCell,
		type CompletionImage
	} from '#lib/design/completion.js';
	import { ui } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import { RampSwatch } from '#lib/components/ui/touchline/index.js';

	/**
	 * One cell per image in image order, filled from the completeness ramp, with
	 * an inset review ring when all remaining work is review. Above 2,400 images
	 * a cell is a bucket of consecutive images showing its worst state. A `grid`
	 * with arrow-key navigation; Enter opens the image (or range) in Inspect.
	 */
	let {
		images,
		columns = 20,
		label = ui.grid.label,
		onOpen,
		class: className
	}: {
		images: readonly CompletionImage[];
		columns?: number;
		label?: string;
		onOpen: (cell: CompletionCell) => void;
		class?: string;
	} = $props();

	const cells = $derived(completionCells(images));
	const rows = $derived(
		Array.from({ length: Math.ceil(cells.length / columns) }, (_, row) =>
			cells.slice(row * columns, row * columns + columns)
		)
	);
	let active = $state(0);
	let hovered = $state<number | undefined>(undefined);
	let focused = $state(false);
	let grid = $state<HTMLElement | null>(null);
	const shown = $derived(hovered ?? (focused ? active : undefined));

	function name(cell: CompletionCell): string {
		const where =
			cell.count === 1
				? ui.grid.image(cell.first.label)
				: ui.grid.bucket(cell.first.label, cell.last.label);
		const extra = cell.detail ?? (cell.reviewOnly ? ui.grid.reviewClause : undefined);
		return `${where}: ${ui.grid.left[cell.left]}${extra ? `, ${extra}` : ''}`;
	}

	function move(index: number) {
		active = Math.max(0, Math.min(cells.length - 1, index));
		grid?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.focus();
	}

	function onkeydown(event: KeyboardEvent) {
		const column = active % columns;
		const rowStart = active - column;
		const keys: Record<string, () => number> = {
			ArrowRight: () => active + 1,
			ArrowLeft: () => active - 1,
			ArrowDown: () => (active + columns < cells.length ? active + columns : active),
			ArrowUp: () => (active - columns >= 0 ? active - columns : active),
			Home: () => (event.ctrlKey || event.metaKey ? 0 : rowStart),
			End: () =>
				event.ctrlKey || event.metaKey
					? cells.length - 1
					: Math.min(cells.length - 1, rowStart + columns - 1),
			PageDown: () => Math.min(cells.length - 1, active + columns * 5),
			PageUp: () => Math.max(0, active - columns * 5)
		};
		const next = keys[event.key];
		if (next) {
			event.preventDefault();
			move(next());
		} else if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			const cell = cells[active];
			if (cell) onOpen(cell);
		}
	}

	const legend = [
		{ level: 'done0', text: ui.progress.segments.done0 },
		{ level: 'done1', text: ui.progress.segments.done1 },
		{ level: 'done2', text: ui.progress.segments.done2 },
		{ level: 'done3', text: ui.progress.segments.done3 },
		{ level: 'out', text: ui.progress.segments.out },
		{ level: 'unknown', text: ui.progress.segments.unknown }
	] as const;
</script>

<div class={cn('flex w-fit max-w-full flex-col gap-3', className)}>
	<div class="relative">
		<div
			bind:this={grid}
			role="grid"
			tabindex="-1"
			aria-label={label}
			aria-rowcount={rows.length}
			aria-colcount={Math.min(columns, cells.length)}
			class="flex flex-col gap-0.5"
			onfocusin={() => (focused = true)}
			onfocusout={(event) => {
				if (!grid?.contains(event.relatedTarget as Node | null)) focused = false;
			}}
			onpointerleave={() => (hovered = undefined)}
		>
			{#each rows as row, rowIndex (rowIndex)}
				<div role="row" aria-rowindex={rowIndex + 1} class="flex gap-0.5">
					{#each row as cell, columnIndex (cell.id)}
						{@const index = rowIndex * columns + columnIndex}
						<div
							role="gridcell"
							aria-colindex={columnIndex + 1}
							aria-label={name(cell)}
							tabindex={index === active ? 0 : -1}
							data-index={index}
							data-left={cell.left}
							data-review={cell.reviewOnly || undefined}
							class={cn(
								'size-3 shrink-0 cursor-pointer rounded-mark focus-visible:outline-offset-1',
								cell.left === 0 && 'bg-lb-done-0',
								cell.left === 1 && 'bg-lb-done-1',
								cell.left === 2 && 'bg-lb-done-2',
								cell.left === 3 && 'bg-lb-done-3 shadow-[inset_0_0_0_1px_var(--lb-edge)]',
								cell.left === 'out' && 'hatch',
								cell.left === 'unknown' && 'dotted-unknown',
								cell.reviewOnly && 'shadow-[inset_0_0_0_2px_var(--lb-state-review)]'
							)}
							onclick={() => {
								active = index;
								onOpen(cell);
							}}
							{onkeydown}
							onfocus={() => (active = index)}
							onpointerenter={() => (hovered = index)}
						></div>
					{/each}
				</div>
			{/each}
		</div>
		{#if shown !== undefined && cells[shown]}
			{@const cell = cells[shown]}
			<!-- The same text as the cell's accessible name, for sighted pointer and keyboard users. -->
			<div
				aria-hidden="true"
				class="pointer-events-none absolute z-20 w-max max-w-64 rounded-panel bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-float"
				style:left="min({(shown % columns) * 14}px, calc(100% - 4rem))"
				style:top="{Math.floor(shown / columns) * 14 + 20}px"
			>
				{name(cell)}
			</div>
		{/if}
	</div>
	<ul class="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-lb-muted" aria-label={ui.grid.legend}>
		{#each legend as entry (entry.level)}
			<li class="flex items-center gap-1.5"><RampSwatch level={entry.level} />{entry.text}</li>
		{/each}
		<li class="flex items-center gap-1.5">
			<span
				class="block size-3 rounded-mark bg-lb-done-1 shadow-[inset_0_0_0_2px_var(--lb-state-review)]"
				aria-hidden="true"
			></span>
			{ui.grid.review}
		</li>
	</ul>
</div>

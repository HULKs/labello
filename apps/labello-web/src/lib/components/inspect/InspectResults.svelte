<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import type { InspectionTile } from '#lib/api/contract.js';
	import type { ThumbnailLoader } from '#lib/inspect/thumbnails.svelte.js';
	import type { InspectView } from '#lib/inspect/filters.js';
	import type { InspectWindow } from '#lib/inspect/window.svelte.js';
	import { inspect as copy } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';

	/**
	 * The result list as a virtual window: only rows near the viewport render,
	 * and the window keeps only their pages loaded. Every tile is a real link
	 * (`?image=`), so it opens with Enter, a click or a new tab alike. The
	 * scroll position is the parent's to keep across Back. Grid thumbnails
	 * come from the parent's loader, visible rows first.
	 */
	let {
		thumbnails,
		win,
		view,
		selected,
		hrefFor,
		onopen,
		adminCells,
		adminHeaders = [],
		scrollTop = $bindable(0),
		class: className
	}: {
		thumbnails: ThumbnailLoader;
		win: InspectWindow;
		view: InspectView;
		selected: string | undefined;
		hrefFor: (imageId: string) => string;
		onopen: (imageId: string, event: MouseEvent) => void;
		/** Data-admin columns for one table row. */
		adminCells?: Snippet<[InspectionTile]>;
		adminHeaders?: readonly string[];
		scrollTop?: number;
		class?: string;
	} = $props();

	const gap = 12;
	// A narrow navigator beside the image still shows two or three columns.
	const narrow = 560;
	const padding = 16;
	let scroller = $state<HTMLElement | null>(null);
	let width = $state(0);
	let height = $state(0);

	const inner = $derived(Math.max(0, width - padding * 2));
	const compactTable = $derived(view === 'table' && inner < narrow);
	const tileMin = $derived(inner < narrow ? 112 : 160);
	const columns = $derived(
		view === 'grid' ? Math.max(1, Math.floor((inner + gap) / (tileMin + gap))) : 1
	);
	const tileWidth = $derived(
		view === 'grid' ? Math.max(0, (inner - gap * (columns - 1)) / columns) : inner
	);
	const rowHeight = $derived(
		view === 'grid' ? Math.round(tileWidth * 0.75) + 36 + gap : compactTable ? 60 : 44
	);
	const total = $derived(win.total ?? 0);
	const rowCount = $derived(Math.ceil(total / columns));
	const firstRow = $derived(Math.max(0, Math.floor(scrollTop / rowHeight) - 2));
	const lastRow = $derived(
		Math.min(rowCount - 1, Math.ceil((scrollTop + Math.max(height, 1)) / rowHeight) + 2)
	);
	const indexes = $derived.by(() => {
		const list: number[] = [];
		for (let row = firstRow; row <= lastRow; row += 1) {
			for (let column = 0; column < columns; column += 1) {
				const index = row * columns + column;
				if (index < total) list.push(index);
			}
		}
		return list;
	});

	$effect(() => {
		if (!width) return;
		win.ensure(firstRow * columns, (lastRow + 1) * columns - 1);
	});

	// Visible rows first, then the rows rendered above and below them.
	const visibleFirst = $derived(Math.floor(scrollTop / rowHeight));
	const wantedThumbnails = $derived.by(() => {
		if (view !== 'grid') return [];
		const visible: string[] = [];
		const around: string[] = [];
		for (const index of indexes) {
			const tile = win.tile(index);
			if (!tile) continue;
			const row = Math.floor(index / columns);
			const shown = row >= visibleFirst && row * rowHeight < scrollTop + Math.max(height, 1);
			(shown ? visible : around).push(tile.imageId);
		}
		return [...visible, ...around];
	});
	$effect(() => {
		const wanted = wantedThumbnails;
		untrack(() => thumbnails.want(wanted));
	});

	// The parent restores a remembered position once the list has its height.
	$effect(() => {
		const element = scroller;
		const wanted = scrollTop;
		if (element && rowCount > 0 && Math.abs(element.scrollTop - wanted) > 1) {
			element.scrollTop = wanted;
		}
	});

	/** Scroll list position `index` into view, for Next and Previous image. */
	export function reveal(index: number): void {
		const element = scroller;
		if (!element || index < 0) return;
		const top = Math.floor(index / columns) * rowHeight;
		if (top < element.scrollTop) element.scrollTop = top;
		else if (top + rowHeight > element.scrollTop + element.clientHeight)
			element.scrollTop = top + rowHeight - element.clientHeight;
	}

	function open(event: MouseEvent, tile: InspectionTile) {
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
			return;
		event.preventDefault();
		onopen(tile.imageId, event);
	}
</script>

<div
	bind:this={scroller}
	bind:clientWidth={width}
	bind:clientHeight={height}
	onscroll={(event) => (scrollTop = (event.currentTarget as HTMLElement).scrollTop)}
	class={cn('min-h-0 overflow-y-auto overscroll-contain', className)}
	data-testid="inspect-results"
>
	{#if view === 'grid' || compactTable}
		<ul
			role="list"
			aria-label={copy.results}
			class="relative m-4"
			style:height="{rowCount * rowHeight}px"
			data-view={view}
		>
			{#each indexes as index (index)}
				{@const tile = win.tile(index)}
				{@const row = Math.floor(index / columns)}
				{@const column = index % columns}
				{@const thumbnail =
					tile && view === 'grid' ? thumbnails.states.get(tile.imageId) : undefined}
				<li
					class="absolute"
					style:top="{row * rowHeight}px"
					style:left="{column * (tileWidth + gap)}px"
					style:width="{tileWidth}px"
					style:height="{rowHeight - (view === 'grid' ? gap : 0)}px"
					aria-setsize={total}
					aria-posinset={index + 1}
				>
					{#if tile}
						<!-- eslint-disable svelte/no-navigation-without-resolve -- hrefFor() resolves the route -->
						<a
							href={hrefFor(tile.imageId)}
							onclick={(event) => open(event, tile)}
							aria-current={selected === tile.imageId ? 'true' : undefined}
							data-image-id={tile.imageId}
							class={cn(
								'group flex h-full w-full rounded-control outline-offset-2',
								view === 'grid'
									? 'flex-col gap-1.5'
									: 'flex-col justify-center gap-0.5 border-b border-lb-rule px-2',
								selected === tile.imageId && view !== 'grid' && 'bg-lb-raised'
							)}
						>
							<!-- eslint-enable svelte/no-navigation-without-resolve -->
							{#if view === 'grid'}
								<span
									class={cn(
										'relative block w-full overflow-hidden rounded-control border bg-lb-sunken',
										selected === tile.imageId
											? 'border-lb-signal ring-2 ring-lb-signal'
											: 'border-lb-rule group-hover:border-lb-edge'
									)}
									style:height="{Math.round(tileWidth * 0.75)}px"
								>
									{#if thumbnail?.kind === 'ready'}
										<img
											src={thumbnail.url}
											alt=""
											decoding="async"
											class="size-full object-contain"
										/>
									{:else if thumbnail?.kind === 'failed'}
										<span
											class="grid size-full place-content-center px-2 text-center text-xs text-lb-muted"
										>
											{copy.thumbnailFailed}
										</span>
									{:else}
										<span
											aria-hidden="true"
											class="block size-full animate-pulse bg-lb-sunken motion-reduce:animate-none"
										></span>
									{/if}
								</span>
								<span class="truncate text-sm text-lb-ink">{tile.fileName}</span>
							{:else}
								<span class="truncate text-base font-semibold text-lb-ink">{tile.fileName}</span>
								<span class="truncate font-mono text-xs text-lb-muted">{tile.imageId}</span>
							{/if}
						</a>
					{:else}
						<span
							aria-hidden="true"
							class={cn(
								'block w-full animate-pulse rounded-control bg-lb-sunken motion-reduce:animate-none',
								view === 'grid' ? '' : 'h-full'
							)}
							style:height={view === 'grid' ? `${Math.round(tileWidth * 0.75)}px` : undefined}
						></span>
					{/if}
				</li>
			{/each}
		</ul>
	{:else}
		<table
			class="m-4 w-[calc(100%-2rem)] table-fixed border-collapse text-left"
			aria-rowcount={total + 1}
		>
			<caption class="sr-only">{copy.tableCaption}</caption>
			<thead class="sticky top-0 z-10 bg-lb-surface">
				<tr aria-rowindex={1} class="h-11 border-b border-lb-edge text-sm text-lb-muted">
					<th scope="col" class="w-[34%] px-2 font-semibold">{copy.columns.image}</th>
					<th scope="col" class="px-2 font-semibold">{copy.columns.imageId}</th>
					{#each adminHeaders as header (header)}
						<th scope="col" class="px-2 font-semibold">{header}</th>
					{/each}
				</tr>
			</thead>
			<tbody>
				<tr aria-hidden="true" style:height="{firstRow * rowHeight}px"></tr>
				{#each indexes as index (index)}
					{@const tile = win.tile(index)}
					<tr
						aria-rowindex={index + 2}
						class={cn(
							'border-b border-lb-rule text-base',
							tile && selected === tile.imageId && 'bg-lb-raised'
						)}
						style:height="{rowHeight}px"
					>
						{#if tile}
							<td class="truncate px-2">
								<!-- eslint-disable svelte/no-navigation-without-resolve -- hrefFor() resolves the route -->
								<a
									href={hrefFor(tile.imageId)}
									onclick={(event) => open(event, tile)}
									aria-current={selected === tile.imageId ? 'true' : undefined}
									data-image-id={tile.imageId}
									class="font-semibold text-lb-ink underline-offset-4 hover:underline"
								>
									{tile.fileName}
								</a>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							</td>
							<td class="truncate px-2 font-mono text-sm text-lb-muted">{tile.imageId}</td>
							{#if adminCells}{@render adminCells(tile)}{/if}
						{:else}
							<td colspan={2 + adminHeaders.length} class="px-2">
								<span
									aria-hidden="true"
									class="block h-4 w-2/3 animate-pulse rounded bg-lb-sunken motion-reduce:animate-none"
								></span>
							</td>
						{/if}
					</tr>
				{/each}
				<tr aria-hidden="true" style:height="{Math.max(0, rowCount - lastRow - 1) * rowHeight}px"
				></tr>
			</tbody>
		</table>
	{/if}
</div>

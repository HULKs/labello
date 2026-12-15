<script lang="ts">
	import { tick, untrack, type Snippet } from 'svelte';
	import type { InspectionTile, InspectionSort } from '#lib/api/contract.js';
	import type { InspectHashes } from '#lib/inspect/hashes.svelte.js';
	import type { ThumbnailLoader } from '#lib/inspect/thumbnails.svelte.js';
	import type { InspectView } from '#lib/inspect/filters.js';
	import type { InspectWindow } from '#lib/inspect/window.svelte.js';
	import { anchoredScroll, timeline } from '#lib/inspect/timeline.js';
	import { createRendererPalette, type RendererPalette } from '#lib/design/palette.js';
	import { inspect as copy, formatCount } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import Scrubber from './Scrubber.svelte';
	import Preview from './Preview.svelte';
	import Placeholder from './Placeholder.svelte';
	let {
		thumbnails,
		hashes,
		win,
		view,
		selected,
		hrefFor,
		onopen,
		adminCells,
		adminHeaders = [],
		scrollTop = $bindable(0),
		class: className,
		sort = 'path',
		palette = createRendererPalette([]),
		showMarks = true,
		focusIndex = -1,
		openingCenter,
		beside = false,
		railWidth,
		restore,
		onrestore
	}: {
		thumbnails: ThumbnailLoader;
		hashes?: InspectHashes;
		win: InspectWindow;
		view: InspectView;
		selected: string | undefined;
		hrefFor: (imageId: string) => string;
		onopen: (imageId: string, center: number) => void;
		adminCells?: Snippet<[InspectionTile]>;
		adminHeaders?: readonly string[];
		scrollTop?: number;
		class?: string;
		sort?: InspectionSort;
		palette?: RendererPalette;
		showMarks?: boolean;
		focusIndex?: number;
		openingCenter?: number;
		beside?: boolean;
		railWidth: number;
		restore?: string;
		onrestore?: () => void;
	} = $props();
	const listId = $props.id();
	const gap = 5;
	let scroller = $state<HTMLElement>();
	let width = $state(0),
		height = $state(0);
	const total = $derived(win.total ?? 0);
	// Split grids always have a divider to host the rail, even for short lists.
	const rail = $derived(view === 'grid' && (beside || total > 24));
	const padding = $derived(width < 600 ? 8 : 16);
	// Let outer focus rings paint into the shared rail's empty margin.
	// Keep the tiles and the rail's pointer target strictly side by side.
	const bleed = $derived(beside && rail ? gap : 0);
	const trailing = $derived(beside ? bleed : rail ? railWidth : padding);
	const inner = $derived(Math.max(0, width - padding - trailing));
	const compactTable = $derived(view === 'table' && inner < 560);
	// Use the original density as a target. The actual row breaks follow the images.
	const density = $derived(Math.max(1, Math.floor((inner + gap) / (inner < 560 ? 104 : 192))));
	const rowHeight = $derived(
		view === 'grid' ? Math.max(80, ((inner + gap) / density - gap) * 0.75) : compactTable ? 60 : 44
	);
	// Only sketch the viewport. Estimated dimensions must never drive paging or navigation.
	const sketch = $derived.by(() => {
		const pattern = [3 / 2, 1, 16 / 9, 4 / 3, 5 / 4, 3 / 4, 16 / 9, 4 / 3];
		// Allow for short rows and portrait tiles, then render through the last visible row.
		const count = 2 * density * (Math.ceil(height / rowHeight) + 1);
		const ratios = Array.from({ length: count }, (_, i) => pattern[i % pattern.length]!);
		const plan = timeline(count, inner, rowHeight, { groups: [], header: 0, gap, ratios });
		return Array.from({ length: plan.at(height - padding, true) + 1 }, (_, i) => plan.position(i));
	});
	const groups = $derived(
		view === 'grid' && sort === 'status' ? (win.navigator?.groups ?? []) : []
	);
	const wideTable = $derived(view === 'table' && !compactTable);
	const header = $derived(groups.length || wideTable ? 44 : 0);
	const layout = $derived(
		timeline(
			total,
			inner,
			rowHeight,
			view === 'grid' ? { groups, header, gap, ratios: win.navigator?.aspectRatios } : undefined
		)
	);
	// Grid headings are part of the virtual layout. Table rows start below
	// the table margin and sticky column headers.
	const inset = $derived(wideTable ? 16 + header : header ? 0 : padding);
	const first = $derived(layout.at(scrollTop + header - inset));
	const last = $derived(layout.at(scrollTop + height - inset, true));
	$effect(() => hashes?.prioritize(first, last));
	const start = $derived(layout.at(scrollTop - inset - 2 * rowHeight));
	const end = $derived(layout.at(scrollTop + height - inset + 2 * rowHeight, true));
	const indexes = $derived(
		Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => start + i)
	);
	const headings = $derived(
		groups.length
			? layout.sections.filter(
					(s) => s.bottom >= scrollTop - rowHeight && s.top <= scrollTop + height + rowHeight
				)
			: []
	);
	const stops = $derived(groups.length > 1 ? groups.map((group) => group.start / total) : []);
	function statusLabel(text: string) {
		return text ? copy.statusName(text) : copy.noStatus;
	}
	let target = $state<number>();
	const current = $derived(
		target ?? (scrollTop > 0 && scrollTop + height >= layout.height + inset - 1 ? total : first + 1)
	);
	let moving = $state(false);
	let timer: ReturnType<typeof setTimeout>;
	function scroll() {
		if (!scroller) return;
		const next = scroller.scrollTop;
		if (Math.abs(scrollTop - next) > 1) target = undefined;
		if (Math.abs(next - scrollTop) > rowHeight * 1.25) {
			moving = true;
			clearTimeout(timer);
			timer = setTimeout(() => (moving = false), 65);
		}
		scrollTop = next;
	}
	$effect(() => () => clearTimeout(timer));
	$effect(() => {
		if (scroller && width && total && Math.abs(scroller.scrollTop - scrollTop) > 1)
			scroller.scrollTop = scrollTop;
	});
	export function showsScrubber() {
		return rail && layout.height + inset > height;
	}
	export function reveal(index: number) {
		if (!scroller || index < 0 || index >= total || !width) return;
		const box = layout.position(index);
		const y = box.top + inset;
		if (y < scroller.scrollTop + header || box.height > height - header)
			scroller.scrollTop = Math.max(0, y - header);
		else if (y + box.height > scroller.scrollTop + height)
			scroller.scrollTop = y + box.height - height;
		scrollTop = scroller.scrollTop;
	}
	export function seek(index: number) {
		if (!scroller || index < 0 || index >= total) return;
		scroller.scrollTop =
			index === total - 1
				? layout.height + inset
				: index === 0
					? 0
					: layout.position(index).top + inset - header;
		scroll();
		target = index + 1;
	}
	// Only the first layout of this keyed list inherits the click. A later
	// catalog refresh or keyboard step has its own destination.
	let initialCenter = untrack(() => openingCenter);
	let previous:
		| {
				layout: typeof layout;
				index: number;
				inset: number;
				top: number;
				height: number;
				header: number;
		  }
		| undefined;
	$effect(() => {
		const index = focusIndex;
		const next = layout;
		// A reset clears the result count before the next query loads. Only
		// carry a jump across reflows within the same result set.
		if (!total) {
			target = undefined;
			previous = undefined;
			return;
		}
		if (!width || !height || !scroller) return;
		const node = scroller;
		const top = node.getBoundingClientRect().top;
		untrack(() => {
			// Keep the clicked row at its screen coordinate even as the filter bar
			// disappears. On resize, follow the selection only while it is in view.
			const sameSelection = previous?.index === index ? previous : undefined;
			let center = initialCenter;
			initialCenter = undefined;
			if (sameSelection && index >= 0) {
				const box = sameSelection.layout.position(index);
				const y = sameSelection.inset + box.top - scrollTop;
				if (y < sameSelection.height && y + box.height > sameSelection.header)
					center = sameSelection.top + y + box.height / 2;
			}
			if (index >= 0 && (!sameSelection || center !== undefined)) {
				target = undefined;
				if (center !== undefined) {
					const box = next.position(index);
					node.scrollTop = anchoredScroll(box, center - top, inset, header, height);
					scrollTop = node.scrollTop;
				} else reveal(index);
			} else if (previous && previous.layout !== next) {
				seek(
					target === undefined
						? previous.layout.at(scrollTop + previous.header - previous.inset)
						: target - 1
				);
			}
			previous = { layout: next, index, inset, top, height, header };
		});
	});
	$effect(() => {
		const from = start,
			to = end;
		if (!width || !total) return;
		// The catalog page supplies ThumbHashes. Keep seeking even during a fling.
		const priority = current - 1;
		untrack(() => win.ensure(from, to, priority));
	});
	$effect(() => {
		if (!width) return;
		const visible: string[] = [],
			around: string[] = [];
		if (view === 'grid')
			for (const i of indexes) {
				const tile = win.tile(i);
				if (!tile) continue;
				if (i === current - 1) visible.unshift(tile.imageId);
				else (i >= first && i <= last ? visible : around).push(tile.imageId);
			}
		if (moving) untrack(() => thumbnails.want(visible, around));
		else untrack(() => thumbnails.want([...visible, ...around]));
	});
	// A compact drawer or a full-width grid can mount at a different
	// row width. Focus only after the actual destination row is rendered.
	$effect(() => {
		const id = restore;
		if (!id || !width || !height || focusIndex < 0 || win.tile(focusIndex)?.imageId !== id) return;
		untrack(() => reveal(focusIndex));
		void tick().then(() => {
			if (restore !== id) return;
			const tile = scroller?.querySelector<HTMLElement>(`a[data-image-id="${CSS.escape(id)}"]`);
			tile?.focus({ preventScroll: true });
			if (tile) onrestore?.();
		});
	});
	function open(event: MouseEvent, tile: InspectionTile) {
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
			return;
		event.preventDefault();
		const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
		onopen(tile.imageId, box.top + box.height / 2);
	}
</script>

<div class={cn('relative min-h-0', className)}>
	<div
		bind:this={scroller}
		bind:clientWidth={width}
		bind:clientHeight={height}
		onscroll={scroll}
		style:scroll-padding-top="{header + gap}px"
		style:margin-right="{-bleed}px"
		style:padding-bottom={view === 'grid' ? gap + 'px' : undefined}
		class={cn(
			'h-full min-h-0 overflow-y-auto overscroll-contain [overflow-anchor:none]',
			rail ? '[scrollbar-width:none]' : '[scrollbar-width:thin]'
		)}
		data-testid="inspect-results"
	>
		{#if view === 'grid' && win.total === undefined}
			<div
				aria-hidden="true"
				data-testid="inspect-skeleton"
				class="pointer-events-none relative h-full overflow-hidden"
				style:margin-left="{padding}px"
				style:width="{inner}px"
			>
				{#each sketch as pos, i (i)}
					<span
						class="absolute rounded-[3px] bg-lb-edge/40"
						style:top="{pos.top + padding}px"
						style:left="{pos.left}px"
						style:width="{pos.width}px"
						style:height="{pos.height}px"
					></span>
				{/each}
			</div>
		{:else if view === 'grid' || compactTable}
			<ul
				role="list"
				aria-label={copy.results}
				class="relative"
				style:margin-top={header ? undefined : padding + 'px'}
				style:margin-left="{padding}px"
				style:width="{inner}px"
				style:height="{layout.height}px"
				data-view={view}
			>
				{#each headings as group (group.start)}
					<li
						role="presentation"
						class="absolute z-[1] flex h-11 w-full items-center gap-2 bg-lb-ground text-sm"
						style:top="{Math.max(group.top, Math.min(scrollTop, group.bottom - header))}px"
					>
						<h2 class="truncate text-base font-bold">{statusLabel(group.label)}</h2>
						<span class="text-lb-muted tabular-nums">{formatCount(group.count)}</span>
					</li>
				{/each}
				{#each indexes as index (index)}
					{@const tile = win.tile(index)}
					{@const pos = layout.position(index)}
					<li
						class="absolute"
						style:top="{pos.top}px"
						style:left="{pos.left}px"
						style:width="{pos.width}px"
						style:height="{pos.height}px"
						aria-setsize={total}
						aria-posinset={index + 1}
					>
						{#if tile}
							{@const count = view === 'grid' && showMarks ? tile.preview?.count : undefined}
							{#if count}<span id="{listId}-marks-{index}" hidden>
									{copy.annotated(count)}
								</span>{/if}
							<!-- eslint-disable svelte/no-navigation-without-resolve -- hrefFor resolves the route -->
							<a
								href={hrefFor(tile.imageId)}
								onclick={(event) => open(event, tile)}
								aria-current={selected === tile.imageId ? 'true' : undefined}
								aria-describedby={count ? listId + '-marks-' + index : undefined}
								data-image-id={tile.imageId}
								class={cn(
									'group relative flex size-full flex-col overflow-hidden',
									view === 'grid'
										? 'grid-tile'
										: 'justify-center rounded-[3px] border-b border-lb-rule px-2 focus-inset',
									view !== 'grid' && selected === tile.imageId && 'ring-2 ring-lb-signal'
								)}
							>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
								{#if view === 'grid'}
									{#key tile.imageId}
										<Preview
											fileName={tile.fileName}
											visible={index >= first && index <= last}
											thumbnail={thumbnails.states.get(tile.imageId)}
											preview={tile.preview}
											thumbHash={tile.thumbHash ?? tile.preview?.thumbHash ?? hashes?.at(index)}
											{showMarks}
											{palette}
										/>
									{/key}
								{:else}
									<span class="truncate text-base font-semibold">{tile.fileName}</span><span
										class="truncate font-mono text-xs text-lb-muted"
									>
										{tile.imageId}
									</span>
								{/if}
							</a>
						{:else if view === 'grid'}
							<Placeholder hash={hashes?.at(index)} visible={index >= first && index <= last} />
						{:else}<span aria-hidden="true" class="block size-full rounded-[3px] bg-lb-edge/40"
							></span>{/if}
					</li>
				{/each}
			</ul>
		{:else}
			<table
				class="my-4 table-fixed border-collapse text-left"
				style:margin-left="{padding}px"
				style:width="{inner}px"
				aria-rowcount={total + 1}
			>
				<caption class="sr-only">{copy.tableCaption}</caption>
				<thead class="sticky top-0 z-10 bg-lb-surface">
					<tr
						aria-rowindex={1}
						style:height="{header}px"
						class="border-b border-lb-edge text-sm text-lb-muted"
					>
						<th scope="col" class="w-[34%] px-2 font-semibold">{copy.columns.image}</th>
						<th scope="col" class="px-2 font-semibold">{copy.columns.imageId}</th>
						{#each adminHeaders as header (header)}
							<th scope="col" class="px-2 font-semibold">{header}</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					<tr aria-hidden="true" style:height="{start * rowHeight}px"></tr>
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
					<tr aria-hidden="true" style:height="{Math.max(0, total - end - 1) * rowHeight}px"></tr>
				</tbody>
			</table>
		{/if}
	</div>

	{#if showsScrubber()}
		<Scrubber
			shared={beside}
			{railWidth}
			value={current}
			max={total}
			label={header
				? statusLabel(groups.findLast((g) => g.start < current)?.label ?? '')
				: undefined}
			{stops}
			onseek={seek}
		/>
	{/if}
</div>

<style>
	/* Both frames fit in the five-pixel gap, leaving every image pixel clear. */
	.grid-tile:focus-visible {
		outline: 2px dashed var(--lb-ink);
		outline-offset: 1px;
	}
	.grid-tile[aria-current='true'] {
		box-shadow: 0 0 0 2px var(--lb-signal);
	}
	.grid-tile[aria-current='true']:focus-visible {
		box-shadow:
			0 0 0 2px var(--lb-signal),
			0 0 0 3px var(--lb-ground);
		outline-offset: 3px;
	}
</style>

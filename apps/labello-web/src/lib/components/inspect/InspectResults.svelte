<script lang="ts">
	import { tick, untrack, type Snippet } from 'svelte';
	import type { InspectionTile, InspectionSort } from '#lib/api/contract.js';
	import type { ThumbnailLoader } from '#lib/inspect/thumbnails.svelte.js';
	import type { InspectView } from '#lib/inspect/filters.js';
	import type { InspectWindow } from '#lib/inspect/window.svelte.js';
	import { timeline } from '#lib/inspect/timeline.js';
	import { createRendererPalette, type RendererPalette } from '#lib/design/palette.js';
	import { inspect as copy, formatCount } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import Scrubber from './Scrubber.svelte';
	import Preview from './Preview.svelte';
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
		class: className,
		sort = 'path',
		palette = createRendererPalette([]),
		showMarks = true,
		focusIndex = -1,
		restore,
		onrestore
	}: {
		thumbnails: ThumbnailLoader;
		win: InspectWindow;
		view: InspectView;
		selected: string | undefined;
		hrefFor: (imageId: string) => string;
		onopen: (imageId: string, event: MouseEvent) => void;
		adminCells?: Snippet<[InspectionTile]>;
		adminHeaders?: readonly string[];
		scrollTop?: number;
		class?: string;
		sort?: InspectionSort;
		palette?: RendererPalette;
		showMarks?: boolean;
		focusIndex?: number;
		restore?: string;
		onrestore?: () => void;
	} = $props();
	const gap = 5;
	let scroller = $state<HTMLElement>();
	let width = $state(0),
		height = $state(0);
	const total = $derived(win.total ?? 0);
	const rail = $derived(total > 24 && view === 'grid');
	const padding = $derived(width < 600 ? 8 : 16);
	const inner = $derived(Math.max(0, width - padding * 2 - (rail ? 44 : 0)));
	const compactTable = $derived(view === 'table' && inner < 560);
	// Use the original density as a target. The actual row breaks follow the images.
	const density = $derived(Math.max(1, Math.floor((inner + gap) / (inner < 560 ? 104 : 192))));
	const rowHeight = $derived(
		view === 'grid' ? Math.max(80, ((inner + gap) / density - gap) * 0.75) : compactTable ? 60 : 44
	);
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
		const from = start,
			to = end;
		if (!width || !total) return;
		if (moving) {
			untrack(() => win.ensure(0, -1));
			return;
		}
		const priority = current - 1;
		untrack(() => win.ensure(from, to, priority));
	});
	$effect(() => {
		if (!width) return;
		const visible: string[] = [],
			around: string[] = [];
		if (view === 'grid' && !moving)
			for (const i of indexes) {
				const tile = win.tile(i);
				if (!tile) continue;
				if (i === current - 1) visible.unshift(tile.imageId);
				else (i >= first && i <= last ? visible : around).push(tile.imageId);
			}
		untrack(() => thumbnails.want([...visible, ...around]));
	});
	$effect(() => {
		if (scroller && width && total && Math.abs(scroller.scrollTop - scrollTop) > 1)
			scroller.scrollTop = scrollTop;
	});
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
	let previousLayout: typeof layout | undefined;
	$effect(() => {
		const index = focusIndex;
		const next = layout;
		// A reset clears the result count before the next query loads. Only
		// carry a jump across reflows within the same result set.
		if (!total) {
			target = undefined;
			previousLayout = undefined;
			return;
		}
		if (!width || !height) return;
		untrack(() => {
			if (index >= 0) {
				target = undefined;
				reveal(index);
			} else if (previousLayout && previousLayout !== next) {
				seek(target === undefined ? previousLayout.at(scrollTop - inset) : target - 1);
			}
			previousLayout = next;
		});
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
		onopen(tile.imageId, event);
	}
</script>

<div class={cn('relative min-h-0', className)}>
	<div
		bind:this={scroller}
		bind:clientWidth={width}
		bind:clientHeight={height}
		onscroll={scroll}
		style:scroll-padding-top="{header}px"
		class={cn(
			'h-full min-h-0 overflow-y-auto overscroll-contain [overflow-anchor:none]',
			rail && '[scrollbar-width:none]'
		)}
		data-testid="inspect-results"
	>
		{#if view === 'grid' || compactTable}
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
							<!-- eslint-disable svelte/no-navigation-without-resolve -- hrefFor resolves the route -->
							<a
								href={hrefFor(tile.imageId)}
								onclick={(event) => open(event, tile)}
								aria-current={selected === tile.imageId ? 'true' : undefined}
								data-image-id={tile.imageId}
								class={cn(
									'group relative flex size-full flex-col overflow-hidden rounded-[3px] outline-offset-2',
									view === 'grid' ? 'bg-lb-sunken' : 'justify-center border-b border-lb-rule px-2',
									selected === tile.imageId && 'ring-2 ring-lb-signal'
								)}
							>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
								{#if view === 'grid'}
									{#key tile.imageId}
										<Preview
											thumbnail={thumbnails.states.get(tile.imageId)}
											preview={tile.preview}
											{showMarks}
											{palette}
										/>
									{/key}
									<span
										class={cn(
											'absolute inset-x-0 bottom-0 flex items-center gap-1 bg-black/75 px-2 py-1 text-xs text-white group-hover:opacity-100 group-focus-visible:opacity-100',
											selected !== tile.imageId && 'opacity-0'
										)}
									>
										<span class="flex-1 truncate">{tile.fileName}</span>
										{#if showMarks && tile.preview?.count}<span
												aria-hidden="true"
												class="font-bold tabular-nums"
											>
												{formatCount(tile.preview.count)}
											</span>{/if}
									</span>
								{:else}
									<span class="truncate text-base font-semibold">{tile.fileName}</span><span
										class="truncate font-mono text-xs text-lb-muted"
									>
										{tile.imageId}
									</span>
								{/if}
							</a>
						{:else}<span aria-hidden="true" class="block size-full rounded-[3px] bg-lb-sunken"
							></span>{/if}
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

	{#if rail && layout.height > height}
		<Scrubber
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

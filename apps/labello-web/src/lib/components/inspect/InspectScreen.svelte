<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { goto, snapshot } from '$app/navigation';
	import { page } from '$app/state';
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import type { InspectionTile } from '#lib/api/contract.js';
	import { unwrap } from '#lib/api/errors.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { useFeedback } from '#lib/feedback/feedback.svelte.js';
	import {
		filterKey,
		readInspectUrl,
		toQuery,
		writeInspectUrl,
		type InspectFilters,
		type InspectLocation,
		type InspectView,
		type WorkflowOption
	} from '#lib/inspect/filters.js';
	import { ImageSource } from '#lib/canvas/image-source.svelte.js';
	import { PanelLeftClose, PanelLeftOpen, Images } from '@lucide/svelte';
	import { InspectHashes } from '#lib/inspect/hashes.svelte.js';
	import { InspectWindow } from '#lib/inspect/window.svelte.js';
	import {
		clampNavigator,
		navigatorBounds,
		navigatorWidth,
		readNavigatorShare,
		writeNavigatorShare
	} from '#lib/inspect/navigator-width.js';
	import { ThumbnailLoader } from '#lib/inspect/thumbnails.svelte.js';
	import { inspect as copy } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Drawer } from '#lib/components/ui/drawer/index.js';
	import Notice from '#lib/components/data/Notice.svelte';
	import DatasetTouchline from '#lib/components/stats/DatasetTouchline.svelte';
	import { createRendererPalette } from '#lib/design/palette.js';
	import AdminCells from './AdminCells.svelte';

	import ImageDetail from './ImageDetail.svelte';
	import InspectFilterBar from './InspectFilterBar.svelte';
	import InspectResults from './InspectResults.svelte';
	import NavigatorResizer from './NavigatorResizer.svelte';

	/**
	 * Inspect: one browser over the dataset's images with a grid and a table
	 * (decision 12). Filters, sort, view and the selected image live in the
	 * URL; the scroll position is the route snapshot's, so Back returns to the
	 * same place in the list.
	 */
	let { datasetId }: { datasetId: string } = $props();

	// Back and Forward return to the same place in the list (decision 12, INS-23).
	let scrollTop = $state(0);
	let sideTop = $state(0);
	let showMarks = $state(true);
	let returnIndex = $state(-1);
	let restore = $state<string>();
	snapshot<number>({
		id: 'inspect-scroll',
		capture: () => scrollTop,
		restore: (value) => (scrollTop = value)
	});

	const listId = $props.id();
	const shell = useShell();
	const api = useApi();
	const feedback = useFeedback();
	const dataset = new DatasetView(shell, () => datasetId);

	const location = $derived(readInspectUrl(new URL(page.url.href)));

	const configuration = createQuery(() => ({
		queryKey: dataset.key('schema'),
		queryFn: async () => unwrap(await api.datasetSchema(datasetId)),
		enabled: !!dataset.userId,
		staleTime: 60_000
	}));
	const palette = $derived(
		createRendererPalette(
			configuration.data?.classes.map((c) => ({ id: c.classId, name: c.name, color: c.color })) ??
				[]
		)
	);
	const workflows = $derived.by((): WorkflowOption[] | undefined => {
		const config = configuration.data;
		if (!config) return undefined;
		const className = (id: string) =>
			config.classes.find((entry) => entry.classId === id)?.name ?? id;
		return config.tasks.map((task) => ({
			id: task.taskId,
			name: task.name,
			classes: task.classIds.map((id) => ({ id, name: className(id) }))
		}));
	});

	function workflowName(id: string): string {
		return workflows?.find((entry) => entry.id === id)?.name ?? win.workflowNames[id] ?? id;
	}

	// --- the result window ----------------------------------------------------------

	let located = $state<string>();
	const win = new InspectWindow(
		(offset, seek, signal, layout) => {
			if (!seek) located = location.image;
			return api.inspect.list(
				datasetId,
				{
					...toQuery(location.filters, 50),
					previews: location.view === 'grid' && !layout,
					...(layout ? { layout: true } : {}),
					...(seek ? { offset, seek } : { navigator: true, locate: located })
				},
				signal
			);
		},
		{
			onRestart: () => feedback.announce(copy.restarted),
			layoutFirst: () => location.view === 'grid'
		}
	);
	// Grid thumbnails: a few at a time, visible first, behind the selected image.
	const thumbnails = new ThumbnailLoader();
	$effect(() => thumbnails.setScope(dataset.userId, datasetId));
	$effect(() => () => {
		thumbnails.dispose();
		win.dispose();
	});
	// Heartbeats replace session objects even when the owner stays the same.
	const userId = $derived(dataset.userId);
	const source = $derived.by(() => {
		// A source can carry preloaded Data Saver bytes across image changes only in this scope.
		if (!userId || !datasetId) return undefined;
		return new ImageSource({ fetch: thumbnails.foregroundFetch });
	});
	$effect(() => {
		const owner = source;
		return () => owner?.dispose();
	});
	$effect(() => {
		const current = source;
		const id = selected;
		if (!current) return;
		if (!id) {
			untrack(() => current.dispose());
			return;
		}
		const ref = { datasetId, imageId: id };
		untrack(() => void current.load(ref));
	});
	$effect(() => {
		const current = source;
		if (!current || !selected || current.phase !== 'ready' || current.shown?.imageId !== selected)
			return;
		const ids = [neighbour(1), neighbour(-1)].flatMap((tile) =>
			tile ? [{ datasetId, imageId: tile.imageId }] : []
		);
		const timer = setTimeout(() => current.preload(ids), 120);
		return () => clearTimeout(timer);
	});

	const listKey = $derived(
		location.view + `${dataset.userId}\n${datasetId}\n${filterKey(location.filters)}`
	);
	let shownKey: string | undefined;
	$effect(() => {
		const key = listKey;
		untrack(() => {
			// A new filter set starts from the top; the first one keeps a restored position.
			if (shownKey !== undefined && shownKey !== key) {
				scrollTop = 0;
				sideTop = 0;
				returnIndex = -1;
			}
			if (!dataset.userId) {
				win.dispose();
				win.pages.clear();
				return;
			}
			shownKey = key;
			checking = 0;
			changed = false;
			win.reset();
		});
	});

	// A connection starts with a resync, which can arrive after the first page.
	// Hide marks until a cheap read confirms the same filtered generation.
	let changed = $state(false);
	let checking = $state(0);
	$effect(() =>
		shell.live.subscribe((event) => {
			if (
				event.type === 'resync' ||
				(event.type === 'datasetChanged' && event.datasetId === datasetId)
			) {
				// Shell already invalidated the account-scoped detail queries.
				// Keep the last complete annotation revision during that refresh.
				checking += 1;
			}
		})
	);
	$effect(() => {
		const seek = win.navigator?.seek;
		if (!checking || !seek || changed || !dataset.userId) return;
		const controller = new AbortController();
		void api.inspect
			.list(datasetId, { ...toQuery(location.filters, 1), offset: 0, seek }, controller.signal)
			.then((result) => {
				if (controller.signal.aborted) return;
				checking = 0;
				changed = !result.ok;
			});
		return () => controller.abort();
	});

	// The seek binds positions to a single order. Discard the whole directory
	// on account, filter or generation changes, even when the image count matches.
	let hashes = $state.raw<InspectHashes>();
	const gridView = $derived(location.view === 'grid');
	$effect(() => {
		const seek = win.navigator?.seek;
		const total = win.total;
		const generation = win.generation;
		if (!gridView || !userId || changed || !seek || !generation || !total) return;
		const id = datasetId;
		// Selection changes the URL, but the seek already binds the filters.
		const filters = untrack(() => location.filters);
		const controller = new AbortController();
		const directory = new InspectHashes();
		hashes = directory;
		untrack(
			() =>
				void directory.load(
					total,
					generation,
					(offset, limit, signal) =>
						api.inspect.list(
							id,
							{ ...toQuery(filters, limit), seek, offset, layout: true },
							signal
						),
					controller.signal
				)
		);
		return () => {
			controller.abort();
			hashes = undefined;
		};
	});

	function markChanged() {
		changed = true;
	}
	function refresh() {
		checking = 0;
		changed = false;
		void configuration.refetch();
		win.reset();
	}

	// --- navigation through the URL ---------------------------------------------------

	function urlFor(next: Partial<InspectLocation>): URL {
		return writeInspectUrl(new URL(page.url.href), { ...location, ...next });
	}
	function hrefFor(imageId: string): string {
		const url = urlFor({ image: imageId });
		return `${url.pathname}${url.search}`;
	}
	function navigate(next: Partial<InspectLocation>, replaceState = false) {
		const url = urlFor(next);
		// The path is the current route; only its query changes.
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		return goto(`${url.pathname}${url.search}`, { replace: replaceState, reset: false });
	}

	function setFilters(filters: InspectFilters) {
		void navigate({ filters }, true);
	}
	function setView(view: InspectView) {
		void navigate({ view }, true);
	}

	let heading = $state<HTMLElement | null>(null);
	let results = $state<{
		reveal(index: number): void;
		seek(index: number): void;
		showsScrubber(): boolean;
	} | null>(null);

	// The image being opened, ahead of the URL, so quick J or K presses step from it.
	let opening = $state<string | undefined>(undefined);

	async function openImage(imageId: string, replace = false) {
		returnIndex = win.indexOf(imageId);
		opening = imageId;
		await navigate({ image: imageId }, replace);
		if (opening === imageId) opening = undefined;
		await tick();
		heading?.focus({ preventScroll: true });
	}

	async function closeImage() {
		listCollapsed = false;
		opening = undefined;

		await navigate({ image: undefined }, true);
	}

	const selected = $derived(opening ?? location.image);
	const thumbnail = $derived(selected ? thumbnails.states.get(selected) : undefined);
	$effect(() => {
		if (!results) untrack(() => thumbnails.want([]));
	});
	const selectedIndex = $derived(
		selected
			? Math.max(win.indexOf(selected), selected === located ? (win.navigator?.position ?? -1) : -1)
			: -1
	);
	let previousSelection: string | undefined;
	$effect(() => {
		const id = selected;
		const index = selectedIndex;
		if (id && index >= 0) returnIndex = index;
		if (!id && previousSelection) restore = previousSelection;
		if (id) restore = undefined;
		previousSelection = id;
	});

	function neighbour(step: 1 | -1) {
		if (selectedIndex < 0) return undefined;
		return win.tile(selectedIndex + step);
	}
	$effect(() => {
		const index = selectedIndex;
		const total = win.total;
		if (total !== undefined) untrack(() => win.pin(index));
	});

	function step(direction: 1 | -1) {
		const next = neighbour(direction);
		if (!next) return;
		results?.reveal(selectedIndex + direction);
		void openImage(next.imageId, true);
	}

	offerAction('nextImage', {
		run: () => step(1),
		enabled: () => !!neighbour(1)
	});
	offerAction('previousImage', {
		run: () => step(-1),
		enabled: () => !!neighbour(-1)
	});

	const outside = $derived(
		!!selected && located === selected && !!win.navigator && selectedIndex < 0
	);
	// Back and Forward can land outside the retained pages.
	$effect(() => {
		const id = selected;
		if (id && id !== located && selectedIndex < 0 && win.navigator) untrack(() => win.reset());
	});

	const filtered = $derived(
		!!location.filters.search ||
			!!location.filters.workflow ||
			!!location.filters.status ||
			!!location.filters.className ||
			!!location.filters.actor ||
			!!location.filters.action ||
			!!location.filters.from ||
			!!location.filters.until
	);

	// The list scrolls inside the screen, which fills the window below the app
	// bar; on very short windows it keeps a usable minimum and the page scrolls.
	let root = $state<HTMLElement | null>(null);
	let top = $state(52);
	$effect(() => {
		const element = root;
		if (!element) return;
		const measure = () => (top = Math.max(0, element.getBoundingClientRect().top + window.scrollY));
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(document.body);
		return () => observer.disconnect();
	});

	let width = $state(0);
	let listCollapsed = $state(false);
	let panel = $state<'layers' | 'details' | 'history'>();
	$effect(() => {
		if (!selected) panel = undefined;
	});
	const touch = new MediaQuery('any-pointer: coarse');
	const railWidth = $derived(touch.current ? 44 : 24);
	const split = $derived(width >= 1024);

	// Beside an open image the list is a narrow navigator and the image takes
	// the rest. Its width is this browser's preference (navigator-width.ts).
	let share = $state(readNavigatorShare());
	const listWidth = $derived(navigatorWidth(share, width));
	const listBounds = $derived(navigatorBounds(width));
	const beside = $derived(split && !!selected && !listCollapsed);
	function resizeList(next: number) {
		if (width > 0) share = clampNavigator(next, width) / width;
	}
	function resetList() {
		share = undefined;
		writeNavigatorShare(undefined);
	}
	const detailKey = $derived(JSON.stringify([dataset.userId, datasetId, selected]));
	let drawerOwner = $state<string>();
	const imagesOpen = $derived(!split && !!selected && detailKey === drawerOwner);
	function setImagesOpen(open: boolean) {
		drawerOwner = open ? detailKey : undefined;
	}
	let choosing = false;
	let imageTrigger = $state<HTMLButtonElement | null>(null);
	let openingCenter = $state<number>();
	function chooseImage(imageId: string, center: number) {
		openingCenter = !selected && split && location.view === 'grid' ? center : undefined;
		choosing = imagesOpen;
		setImagesOpen(false);
		void openImage(imageId, !!selected);
	}
	$effect(() => {
		if (drawerOwner && !imagesOpen) drawerOwner = undefined;
		if (!beside) openingCenter = undefined;
	});
	const adminHeaders = $derived(
		dataset.isAdmin
			? [copy.columns.size, copy.columns.bytes, copy.columns.path, copy.columns.workflows]
			: []
	);
</script>

{#snippet imageList()}
	{#if win.failure && win.total === undefined}
		<Notice state="danger" class="m-6" title={copy.failed.title} body={copy.failed.body} urgent>
			{#snippet actions()}<Button onclick={() => win.retry()}>{copy.retry}</Button>{/snippet}
		</Notice>
	{:else if win.total === 0}
		{@const notice = filtered ? copy.empty : copy.emptyDataset}
		<Notice state="pending" class="m-6" title={notice.title} body={notice.body}>
			{#snippet actions()}
				{#if filtered}
					<Button
						onclick={() =>
							setFilters({
								...location.filters,
								search: '',
								workflow: '',
								status: '',
								className: '',
								actor: '',
								action: '',
								from: '',
								until: ''
							})}
					>
						{copy.clearFilters}
					</Button>
				{/if}
			{/snippet}
		</Notice>
	{:else}
		{#key !!selected}
			<InspectResults
				bind:this={results}
				bind:scrollTop={
					() => (selected ? sideTop : scrollTop),
					(value) => {
						if (selected) sideTop = value;
						else scrollTop = value;
					}
				}
				focusIndex={selected ? selectedIndex : restore ? returnIndex : -1}
				openingCenter={beside ? openingCenter : undefined}
				{beside}
				{railWidth}
				{restore}
				onrestore={() => (restore = undefined)}
				{palette}
				sort={location.filters.sort}
				showMarks={showMarks && !changed && !checking}
				class="flex-1"
				{thumbnails}
				{hashes}
				{win}
				view={location.view}
				{selected}
				{hrefFor}
				{adminHeaders}
				onopen={chooseImage}
			>
				{#snippet adminCells(tile: InspectionTile)}<AdminCells
						meta={tile.admin}
						total={Object.keys(win.workflowNames).length}
					/>{/snippet}
			</InspectResults>{/key}
		{#if win.failure}
			<div class="flex items-center gap-3 border-t border-lb-rule px-4 py-2 text-sm" role="alert">
				<span class="flex-1 text-lb-danger">{copy.failed.title}</span>
				<Button size="sm" onclick={() => win.retry()}>{copy.retry}</Button>
			</div>
		{/if}
	{/if}
{/snippet}

<svelte:head><title>{copy.title} · {dataset.name} · Labello</title></svelte:head>

<div
	bind:this={root}
	class="flex min-h-0 flex-col"
	style:height="max(22rem, calc(100dvh - {top}px))"
	bind:clientWidth={width}
>
	<DatasetTouchline {datasetId} />
	<h1 class="sr-only">{copy.title}</h1>
	{#if !selected}<InspectFilterBar
			bind:showMarks
			onjump={(index: number) => results?.seek(index)}
			filters={location.filters}
			view={location.view}
			{workflows}
			total={win.total}
			onchange={setFilters}
			onview={setView}
		/>{/if}
	{#if selected}<span class="sr-only" data-testid="inspect-count">
			{win.total === undefined ? copy.counting : copy.count(win.total)}
		</span>{/if}
	{#if changed}
		<div
			class="flex items-center gap-3 border-b border-lb-rule bg-lb-sunken px-4 py-2 text-sm"
			role="status"
		>
			<span class="flex-1">{copy.changed}</span>
			<Button size="sm" onclick={refresh}>{copy.refresh}</Button>
		</div>
	{/if}
	<div class="relative flex min-h-0 flex-1">
		{#if !split && selected}
			<Drawer
				bind:open={() => imagesOpen, setImagesOpen}
				title={copy.results}
				returnFocus={() => (choosing ? heading : imageTrigger)}
				side="left"
			>
				<div class="flex h-full min-h-0 flex-col">{@render imageList()}</div>
			</Drawer>
		{/if}
		{#if beside || !selected}
			<div
				id={listId}
				class={cn('flex min-h-0 min-w-0 flex-col', beside ? 'shrink-0' : 'flex-1')}
				style:width={beside ? `${listWidth}px` : undefined}
			>
				{@render imageList()}
			</div>
		{/if}
		{#if beside}
			<NavigatorResizer
				{railWidth}
				shared={results?.showsScrubber() ?? false}
				value={listWidth}
				min={listBounds.min}
				max={listBounds.max}
				controls={listId}
				onresize={resizeList}
				oncommit={() => writeNavigatorShare(share)}
				onreset={resetList}
			/>
		{/if}
		{#if selected}
			<div
				class={cn(
					'flex min-h-0 flex-col bg-lb-surface',
					split ? 'min-w-0 flex-1' : 'absolute inset-0 z-20'
				)}
			>
				{#snippet browse()}
					{#if split}
						<Button
							variant="quiet"
							size="icon"
							aria-label={listCollapsed ? copy.showImages : copy.hideImages}
							title={listCollapsed ? copy.showImages : copy.hideImages}
							aria-expanded={!listCollapsed}
							aria-controls={listId}
							onclick={() => (listCollapsed = !listCollapsed)}
						>
							{#if listCollapsed}<PanelLeftOpen />{:else}<PanelLeftClose />{/if}
						</Button>
					{:else}
						<Button
							size="icon"
							variant="quiet"
							aria-label={copy.browseImages}
							bind:ref={imageTrigger}
							aria-haspopup="dialog"
							aria-expanded={imagesOpen}
							onclick={() => {
								choosing = false;
								setImagesOpen(true);
							}}
						>
							<Images />
						</Button>
					{/if}
				{/snippet}
				{#key detailKey}
					<ImageDetail
						bind:panel
						compact={!split}
						{dataset}
						imageId={selected}
						fileName={selectedIndex >= 0 ? win.tile(selectedIndex)?.fileName : undefined}
						{outside}
						{workflowName}
						{palette}
						{source}
						placeholder={thumbnail?.kind === 'ready' ? thumbnail.url : undefined}
						{browse}
						onchanged={markChanged}
						position={selectedIndex >= 0 && win.total
							? copy.positionOf(selectedIndex + 1, win.total)
							: undefined}
						bind:headingRef={heading}
						onclose={() => void closeImage()}
					/>
				{/key}
			</div>
		{/if}
	</div>
</div>

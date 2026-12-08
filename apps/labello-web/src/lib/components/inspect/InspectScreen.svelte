<script lang="ts">
	import { tick, untrack } from 'svelte';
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
	import { matchesFilters } from '#lib/inspect/membership.js';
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

	const win = new InspectWindow(
		(cursor) => api.inspect.list(datasetId, { ...toQuery(location.filters, 50), cursor }),
		{ onRestart: () => feedback.announce(copy.restarted) }
	);
	// Grid thumbnails: a few at a time, visible first, behind the selected image.
	const thumbnails = new ThumbnailLoader();
	$effect(() => thumbnails.setScope(dataset.userId, datasetId));
	$effect(() => () => thumbnails.dispose());

	const listKey = $derived(`${dataset.userId}\n${datasetId}\n${filterKey(location.filters)}`);
	let shownKey: string | undefined;
	$effect(() => {
		const key = listKey;
		untrack(() => {
			// A new filter set starts from the top; the first one keeps a restored position.
			if (shownKey !== undefined && shownKey !== key) scrollTop = 0;
			shownKey = key;
			changed = false;
			win.reset();
		});
	});

	// The stream says the dataset changed: offer a refresh instead of moving the list.
	let changed = $state(false);
	$effect(() =>
		shell.live.subscribe((event) => {
			if (
				event.type === 'resync' ||
				(event.type === 'datasetChanged' && event.datasetId === datasetId)
			)
				changed = true;
		})
	);

	function refresh() {
		changed = false;
		scrollTop = 0;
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
	let results = $state<{ reveal(index: number): void } | null>(null);

	// The image being opened, ahead of the URL, so quick J or K presses step from it.
	let opening = $state<string | undefined>(undefined);

	async function openImage(imageId: string, replace = false) {
		opening = imageId;
		await navigate({ image: imageId }, replace);
		if (opening === imageId) opening = undefined;
		await tick();
		heading?.focus({ preventScroll: true });
	}

	async function closeImage() {
		listCollapsed = false;
		const imageId = selected;
		opening = undefined;
		await navigate({ image: undefined });
		await tick();
		const tile = imageId
			? document.querySelector<HTMLElement>(
					`[data-testid="inspect-results"] a[data-image-id="${CSS.escape(imageId)}"]`
				)
			: null;
		tile?.focus({ preventScroll: true });
	}

	const selected = $derived(opening ?? location.image);
	const selectedIndex = $derived(selected ? win.indexOf(selected) : -1);

	function neighbour(step: 1 | -1) {
		if (selectedIndex < 0) return undefined;
		return win.tile(selectedIndex + step);
	}
	$effect(() => {
		if (selectedIndex >= 0) win.ensure(Math.max(0, selectedIndex - 1), selectedIndex + 1);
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

	// A linked image that the loaded window doesn't hold may still be in the
	// results further down: ask the server for that one image under the filters.
	const membership = createQuery(() => ({
		queryKey: dataset.key('inspect', 'membership', selected, filterKey(location.filters)),
		queryFn: () =>
			matchesFilters(
				async (query) => unwrap(await api.inspect.list(datasetId, query)),
				location.filters,
				selected ?? ''
			),
		enabled: !!dataset.userId && !!selected && selectedIndex < 0 && win.total !== undefined
	}));
	const outside = $derived(!!selected && selectedIndex < 0 && membership.data === false);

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
	function chooseImage(imageId: string) {
		choosing = imagesOpen;
		setImagesOpen(false);
		void openImage(imageId);
	}
	$effect(() => {
		if (drawerOwner && !imagesOpen) drawerOwner = undefined;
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
		<InspectResults
			bind:this={results}
			bind:scrollTop
			class="flex-1"
			{thumbnails}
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
		</InspectResults>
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
	style:height="max(28rem, calc(100dvh - {top}px))"
	bind:clientWidth={width}
>
	<DatasetTouchline {datasetId} />
	<h1 class="sr-only">{copy.title}</h1>
	<InspectFilterBar
		filters={location.filters}
		view={location.view}
		{workflows}
		total={win.total}
		onchange={setFilters}
		onview={setView}
	/>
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
		{#if split || !selected || !imagesOpen}
			<div
				id={listId}
				class={cn(
					'flex min-h-0 min-w-0 flex-col',
					beside ? 'shrink-0' : 'flex-1',
					split && selected && listCollapsed && 'hidden'
				)}
				style:width={beside ? `${listWidth}px` : undefined}
				inert={!split && !!selected}
			>
				{@render imageList()}
			</div>
		{/if}
		{#if beside}
			<NavigatorResizer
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
				{#if split}<Button
						variant="quiet"
						size="sm"
						class="relative z-20 self-start"
						aria-expanded={!listCollapsed}
						aria-controls={listId}
						onclick={() => (listCollapsed = !listCollapsed)}
					>
						{listCollapsed ? copy.showImages : copy.hideImages}
					</Button>{:else}
					<Button
						size="sm"
						variant="quiet"
						class="self-start"
						bind:ref={imageTrigger}
						aria-haspopup="dialog"
						aria-expanded={imagesOpen}
						onclick={() => {
							choosing = false;
							setImagesOpen(true);
						}}
					>
						{copy.browseImages}
					</Button>
				{/if}
				{#key detailKey}
					<ImageDetail
						compact={!split}
						{dataset}
						imageId={selected}
						fileName={selectedIndex >= 0 ? win.tile(selectedIndex)?.fileName : undefined}
						{outside}
						{workflowName}
						{palette}
						fetch={thumbnails.foregroundFetch}
						bind:headingRef={heading}
						onclose={() => void closeImage()}
					/>
				{/key}
			</div>
		{/if}
	</div>
</div>

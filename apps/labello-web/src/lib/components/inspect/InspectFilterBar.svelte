<script lang="ts">
	import { Grid2x2, Table2, Scan, ArrowDownWideNarrow, X, ChevronDown } from '@lucide/svelte';
	import SearchIcon from '@lucide/svelte/icons/search';
	import SlidersIcon from '@lucide/svelte/icons/sliders-horizontal';
	import type { InspectionSort } from '#lib/api/contract.js';
	import {
		emptyFilters,
		extraFilterCount,
		sortValues,
		statusValues,
		type InspectFilters,
		type InspectView,
		type WorkflowOption
	} from '#lib/inspect/filters.js';
	import { inspect as copy } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Field, Input, Select } from '#lib/components/ui/field/index.js';
	import * as Popover from '#lib/components/ui/popover/index.js';
	import { Segmented } from '#lib/components/ui/segmented/index.js';

	/**
	 * Search, the common filters, sort and view. Search applies after a pause
	 * in typing; selects apply at once. Event filters (actor, change, UTC days)
	 * sit under More filters and apply together.
	 */
	let {
		showMarks = $bindable(true),
		onjump,
		filters,
		view,
		workflows,
		total,
		onchange,
		onview
	}: {
		showMarks?: boolean;
		onjump: (index: number) => void;
		filters: InspectFilters;
		view: InspectView;
		/** Configured workflows when the account may read them; otherwise IDs are typed. */
		workflows: readonly WorkflowOption[] | undefined;
		total: number | undefined;
		onchange: (filters: InspectFilters) => void;
		onview: (view: InspectView) => void;
	} = $props();

	const valueOf = (event: Event) =>
		(event.currentTarget as HTMLInputElement | HTMLSelectElement).value;
	let search = $state('');
	let typed = $state<string | undefined>(undefined);
	const shownSearch = $derived(typed ?? filters.search);
	let timer: ReturnType<typeof setTimeout> | undefined;

	function typeSearch(value: string) {
		typed = value;
		search = value;
		clearTimeout(timer);
		timer = setTimeout(() => {
			typed = undefined;
			if (search.trim() !== filters.search) onchange({ ...filters, search: search.trim() });
		}, 300);
	}
	$effect(() => () => clearTimeout(timer));

	let width = $state(0);
	let jumpOpen = $state(false);
	let position = $state<number>();
	const workflow = $derived(workflows?.find((entry) => entry.id === filters.workflow));
	const sortValue = $derived(`${filters.sort}:${filters.descending ? 'desc' : 'asc'}`);

	// More filters edit a draft that applies together.
	let moreOpen = $state(false);
	let draft = $state({ className: '', actor: '', action: '', from: '', until: '' });
	$effect(() => {
		if (moreOpen) {
			draft = {
				className: filters.className,
				actor: filters.actor,
				action: filters.action,
				from: filters.from,
				until: filters.until
			};
		}
	});
	const rangeError = $derived(
		draft.from && draft.until && draft.until < draft.from ? copy.untilBeforeFrom : undefined
	);

	function apply(event: SubmitEvent) {
		event.preventDefault();
		if (rangeError) return;
		onchange({ ...filters, ...draft });
		moreOpen = false;
	}

	const count = $derived(
		extraFilterCount(filters) +
			(width < 1140 ? Number(!!filters.workflow) + Number(!!filters.status) : 0)
	);
	const active = $derived(
		!!filters.search || !!filters.workflow || !!filters.status || extraFilterCount(filters) > 0
	);
</script>

{#snippet common()}
	<label class="flex min-w-0 flex-col gap-1">
		<span class="sr-only" aria-hidden="true">{copy.workflow}</span>
		{#if workflows}
			<Select
				aria-label={copy.workflow}
				value={filters.workflow}
				onchange={(event: Event) =>
					onchange({
						...filters,
						workflow: valueOf(event),
						className: ''
					})}
			>
				<option value="">{copy.allWorkflows}</option>
				{#each workflows as option (option.id)}
					<option value={option.id}>{option.name}</option>
				{/each}
			</Select>
		{:else}
			<Input
				aria-label={copy.workflow}
				value={filters.workflow}
				placeholder={copy.allWorkflows}
				onchange={(event: Event) =>
					onchange({
						...filters,
						workflow: valueOf(event).trim()
					})}
			/>
		{/if}
	</label>
	<label class="flex min-w-0 flex-col gap-1">
		<span class="sr-only" aria-hidden="true">{copy.status}</span>
		<Select
			aria-label={copy.status}
			value={filters.status}
			onchange={(event: Event) => onchange({ ...filters, status: valueOf(event) })}
		>
			<option value="">{copy.anyStatus}</option>
			{#each statusValues as status (status)}
				<option value={status}>{copy.statusName(status)}</option>
			{/each}
		</Select>
	</label>
{/snippet}
<div
	bind:clientWidth={width}
	class="relative flex shrink-0 flex-wrap items-center gap-2 border-b border-lb-rule px-3 py-1.5 sm:px-4"
	data-testid="inspect-filters"
>
	<Popover.Root bind:open={jumpOpen}>
		<Popover.Trigger
			disabled={!total}
			aria-label={copy.jump}
			title={copy.jump}
			class="flex h-11 items-center gap-1 rounded-control px-1 font-bold hover:bg-lb-raised"
		>
			<span role="status" data-testid="inspect-count" class="tabular-nums">
				{total === undefined ? copy.counting : copy.count(total)}
			</span>
			<ChevronDown class="size-4 text-lb-muted" aria-hidden="true" />
		</Popover.Trigger>
		<Popover.Content align="start">
			<form
				class="flex items-end gap-2"
				onsubmit={(event) => {
					event.preventDefault();
					if (!position || !total || position > total) return;
					jumpOpen = false;
					onjump(position - 1);
				}}
			>
				<label class="grid flex-1 gap-2 text-sm font-semibold">
					{copy.position}<Input type="number" min={1} max={total} required bind:value={position} />
				</label>
				<Button type="submit">{copy.jump}</Button>
			</form>
		</Popover.Content>
	</Popover.Root>
	<label class="relative min-w-0 flex-[1_1_8rem]">
		<span class="sr-only">{copy.search}</span>
		<SearchIcon
			class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-lb-muted"
			aria-hidden="true"
		/>
		<Input
			type="search"
			class="pl-9"
			placeholder={copy.searchPlaceholder}
			value={shownSearch}
			oninput={(event: Event) => typeSearch(valueOf(event))}
			onkeydown={(event: KeyboardEvent) => {
				if (event.key === 'Enter') {
					clearTimeout(timer);
					typed = undefined;
					onchange({
						...filters,
						search: valueOf(event).trim()
					});
				}
			}}
		/>
	</label>

	{#if width >= 1140}<div class="grid grid-cols-[11rem_10rem] gap-2">{@render common()}</div>{/if}
	<div class="flex w-full items-center gap-1 sm:contents">
		<Popover.Root bind:open={moreOpen}>
			<Popover.Trigger>
				{#snippet child({ props })}
					<Button {...props} variant="quiet" class="min-w-11 px-2" aria-label={copy.moreFilters}>
						<SlidersIcon aria-hidden="true" />
						<span class="max-[380px]:sr-only">{copy.filters}</span>

						{#if count}<span class="text-lb-signal">
								{count}
							</span>{/if}
					</Button>
				{/snippet}
			</Popover.Trigger>
			<Popover.Content
				class="max-h-[min(80dvh,var(--bits-popover-content-available-height))] w-[min(24rem,calc(100vw-2rem))] overflow-auto"
			>
				{#if width < 1140}<div class="mb-3 grid gap-2">{@render common()}</div>{/if}
				<form class="flex flex-col gap-4" onsubmit={apply} aria-label={copy.moreFilters}>
					<Field label={copy.className} help={workflow ? undefined : copy.classNeedsWorkflow}>
						{#snippet control(attrs)}
							{#if workflow}
								<Select {...attrs} bind:value={draft.className}>
									<option value="">{copy.anyClass}</option>
									{#each workflow.classes as option (option.id)}
										<option value={option.id}>{option.name}</option>
									{/each}
								</Select>
							{:else}
								<Input {...attrs} bind:value={draft.className} disabled={!filters.workflow} />
							{/if}
						{/snippet}
					</Field>
					<fieldset class="flex flex-col gap-3">
						<legend class="mb-1 text-xs text-lb-muted">{copy.eventHelp}</legend>
						<Field label={copy.actor} help={copy.actorHelp}>
							{#snippet control(attrs)}<Input {...attrs} bind:value={draft.actor} />{/snippet}
						</Field>
						<Field label={copy.action} help={copy.actionHelp}>
							{#snippet control(attrs)}<Input {...attrs} bind:value={draft.action} />{/snippet}
						</Field>
						<div class="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2">
							<Field label={copy.from}>
								{#snippet control(attrs)}<Input
										{...attrs}
										type="date"
										bind:value={draft.from}
									/>{/snippet}
							</Field>
							<Field label={copy.until} error={rangeError}>
								{#snippet control(attrs)}<Input
										{...attrs}
										type="date"
										bind:value={draft.until}
									/>{/snippet}
							</Field>
						</div>
					</fieldset>
					<div class="flex justify-end gap-2">
						<Button
							variant="quiet"
							class="px-3"
							aria-label={copy.moreFilters}
							onclick={() => {
								onchange({
									...filters,
									className: '',
									actor: '',
									action: '',
									from: '',
									until: ''
								});
								moreOpen = false;
							}}
						>
							{copy.clearFilters}
						</Button>
						<Button type="submit" variant="primary">{copy.apply}</Button>
					</div>
				</form>
			</Popover.Content>
		</Popover.Root>
		{#if active}<Button
				variant="quiet"
				size="icon"
				aria-label={copy.clearFilters}
				title={copy.clearFilters}
				onclick={() =>
					onchange({ ...emptyFilters, sort: filters.sort, descending: filters.descending })}
			>
				<X />
			</Button>{/if}
		<div class="relative ml-auto">
			<ArrowDownWideNarrow
				aria-hidden="true"
				class="pointer-events-none absolute top-3.5 left-3.5 size-4 sm:hidden"
			/>
			<Select
				aria-label={copy.sort}
				class="w-11 max-sm:focus-within:ring-2 max-sm:focus-within:ring-lb-signal sm:w-[13.5rem] max-sm:[&_select]:opacity-0 max-sm:[&_svg]:hidden"
				value={sortValue}
				onchange={(event: Event) => {
					const [sort, order] = valueOf(event).split(':');
					onchange({
						...filters,
						sort: sort as InspectionSort,
						descending: order === 'desc'
					});
				}}
			>
				{#each sortValues as sort (sort)}
					<option value="{sort}:asc">{copy.sorts[sort]}, {copy.ascending.toLowerCase()}</option>
					<option value="{sort}:desc">{copy.sorts[sort]}, {copy.descending.toLowerCase()}</option>
				{/each}
			</Select>
		</div>
		{#if view === 'grid'}<Button
				size="icon"
				variant="quiet"
				aria-label={copy.showMarks}
				title={copy.showMarks}
				aria-pressed={showMarks}
				class="aria-pressed:bg-lb-raised aria-pressed:text-lb-signal"
				onclick={() => (showMarks = !showMarks)}
			>
				<Scan />
			</Button>{/if}
		<Segmented
			label={copy.view}
			hideLabel
			value={view}
			onValueChange={onview}
			options={[
				{ value: 'grid', label: copy.grid },
				{ value: 'table', label: copy.table }
			]}
		>
			{#snippet segment({ value, label })}
				{#if value === 'grid'}<Grid2x2 aria-hidden="true" class="size-4" />{:else}<Table2
						aria-hidden="true"
						class="size-4"
					/>{/if}<span class="sr-only">{label}</span>
			{/snippet}
		</Segmented>
	</div>
</div>

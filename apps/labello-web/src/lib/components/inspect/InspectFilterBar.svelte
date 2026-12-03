<script lang="ts">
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
		filters,
		view,
		workflows,
		total,
		onchange,
		onview
	}: {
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

	const active = $derived(
		!!filters.search || !!filters.workflow || !!filters.status || extraFilterCount(filters) > 0
	);
</script>

<div class="flex flex-col gap-3 border-b border-lb-rule px-4 py-3" data-testid="inspect-filters">
	<div class="flex flex-wrap items-end gap-x-3 gap-y-2">
		<label class="relative min-w-0 flex-[1_1_16rem]">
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
		<label class="flex min-w-0 flex-[1_1_9rem] flex-col gap-1 sm:flex-[0_1_13rem]">
			<span class="text-xs font-semibold text-lb-muted" aria-hidden="true">{copy.workflow}</span>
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
		<label class="flex min-w-0 flex-[1_1_9rem] flex-col gap-1 sm:flex-[0_1_11rem]">
			<span class="text-xs font-semibold text-lb-muted" aria-hidden="true">{copy.status}</span>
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
		<Popover.Root bind:open={moreOpen}>
			<Popover.Trigger>
				{#snippet child({ props })}
					<Button {...props} variant="quiet">
						<SlidersIcon aria-hidden="true" />
						{copy.moreFiltersCount(extraFilterCount(filters))}
					</Button>
				{/snippet}
			</Popover.Trigger>
			<Popover.Content class="w-[min(24rem,calc(100vw-2rem))]">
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
	</div>
	<div class="flex flex-wrap items-center gap-x-4 gap-y-2">
		<p class="min-w-0 flex-1 text-sm text-lb-muted" role="status" data-testid="inspect-count">
			{total === undefined ? copy.counting : copy.count(total)}
		</p>
		{#if active}
			<Button variant="quiet" size="sm" onclick={() => onchange({ ...emptyFilters })}>
				{copy.clearFilters}
			</Button>
		{/if}
		<label class="flex items-center gap-2">
			<span class="text-sm font-semibold text-lb-ink" aria-hidden="true">{copy.sort}</span>
			<Select
				aria-label={copy.sort}
				class="w-48"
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
		</label>
		<Segmented
			label={copy.view}
			hideLabel
			value={view}
			onValueChange={onview}
			options={[
				{ value: 'grid', label: copy.grid },
				{ value: 'table', label: copy.table }
			]}
		/>
	</div>
</div>

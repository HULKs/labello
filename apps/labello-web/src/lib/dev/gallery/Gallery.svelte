<script lang="ts">
	import ChevronLeftIcon from '@lucide/svelte/icons/chevron-left';
	import HandIcon from '@lucide/svelte/icons/hand';
	import PanelLeftIcon from '@lucide/svelte/icons/panel-left';
	import PanelRightIcon from '@lucide/svelte/icons/panel-right';
	import Redo2Icon from '@lucide/svelte/icons/redo-2';
	import ScanIcon from '@lucide/svelte/icons/scan';
	import SearchIcon from '@lucide/svelte/icons/search';
	import SkipForwardIcon from '@lucide/svelte/icons/skip-forward';
	import Undo2Icon from '@lucide/svelte/icons/undo-2';
	import { catalog, type ActionId } from '#lib/actions/catalog.js';
	import { useActions } from '#lib/actions/registry.svelte.js';
	import type { CompletionCell } from '#lib/design/completion.js';
	import { useFeedback } from '#lib/feedback/feedback.svelte.js';
	import { formatSize } from '#lib/strings/en.js';
	import ActionBar from '#lib/components/actions/ActionBar.svelte';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import ActionMenu from '#lib/components/actions/ActionMenu.svelte';
	import CommandSearch from '#lib/components/actions/CommandSearch.svelte';
	import BrandMark from '#lib/components/shell/BrandMark.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { ClassChip, ClassGlyph } from '#lib/components/ui/class-chip/index.js';
	import { CompletionGrid } from '#lib/components/ui/completion-grid/index.js';
	import { ConfirmDialog } from '#lib/components/ui/dialog/index.js';
	import { Drawer } from '#lib/components/ui/drawer/index.js';
	import { Field, Input, PixelInput, Select } from '#lib/components/ui/field/index.js';
	import { Segmented } from '#lib/components/ui/segmented/index.js';
	import { StateLabel, type GlyphState } from '#lib/components/ui/state/index.js';
	import { DataTable, type Column, type SortState } from '#lib/components/ui/table/index.js';
	import { Touchline } from '#lib/components/ui/touchline/index.js';
	import {
		sampleCounts,
		sampleImages,
		samplePalette,
		workflowRows,
		type WorkflowRow
	} from './samples.js';

	const actions = useActions();
	const feedback = useFeedback();

	// Sample handlers: each catalogue action the gallery offers reports itself.
	let busy = $state(false);
	let workflowOpen = $state(false);
	let inspectorOpen = $state(false);
	let workflowToggle = $state<HTMLButtonElement | null>(null);
	let inspectorToggle = $state<HTMLButtonElement | null>(null);
	let confirmOpen = $state(false);
	let discardTrigger = $state<HTMLButtonElement | null>(null);

	const said = (id: ActionId) => () => feedback.toast(`${catalog[id].label}: sample action ran.`);
	const offers: [ActionId, Parameters<typeof actions.register>[1]][] = [
		[
			'confirmAndNext',
			{
				run: () => {
					busy = true;
					feedback.announce('Confirming');
					setTimeout(() => {
						busy = false;
						feedback.toast('Confirmed. Opened the next object.');
					}, 1200);
				},
				enabled: () => !busy
			}
		],
		['previous', { run: said('previous') }],
		['skip', { run: said('skip') }],
		['undo', { run: said('undo') }],
		['redo', { run: said('redo'), enabled: () => false, disabledReason: () => 'Nothing to redo' }],
		['save', { run: () => feedback.toast('Saved on this device') }],
		['togglePan', { run: said('togglePan') }],
		['fit', { run: said('fit') }],
		['refocus', { run: said('refocus') }],
		['zoomIn', { run: said('zoomIn') }],
		['zoomOut', { run: said('zoomOut') }],
		['openTutorial', { run: said('openTutorial') }],
		['deleteObject', { run: said('deleteObject') }],
		['reset', { run: () => (confirmOpen = true) }],
		['toggleWorkflowPanel', { run: () => (workflowOpen = !workflowOpen) }],
		['toggleInspectorPanel', { run: () => (inspectorOpen = !inspectorOpen) }]
	];
	$effect(() => {
		const withdrawals = offers.map(([id, handler]) => actions.register(id, handler));
		return () => withdrawals.forEach((withdraw) => withdraw());
	});

	let pass = $state<'objects' | 'overview'>('objects');
	let view = $state<'grid' | 'table'>('grid');
	let counts = $state({ ...sampleCounts });
	let sort = $state<SortState | undefined>({ key: 'left', direction: 'descending' });

	let className = $state('Robt');
	let classId = $state('robot');
	let color = $state('#34d399');
	const nameError = $derived(className.trim() === '' ? 'Enter a class name.' : undefined);
	const idError = $derived(
		/^[a-z0-9][a-z0-9_-]*$/.test(classId)
			? undefined
			: 'Use lower-case letters, digits, hyphens and underscores.'
	);
	const colorError = $derived(color === '#34d399' ? 'Too close to field green.' : undefined);
	let geometry = $state({ x: 412, y: 188, width: 106, height: 202 });
	let coverage = $state('all');

	const columns: Column<WorkflowRow>[] = [
		{ key: 'name', label: 'Workflow', value: (row) => row.name, sortable: true },
		{ key: 'kind', label: 'Type', value: (row) => row.kind },
		{ key: 'left', label: 'Images left', value: (row) => row.left, align: 'end', sortable: true },
		{
			key: 'review',
			label: 'Needs review',
			value: (row) => row.review,
			align: 'end',
			sortable: true
		},
		{ key: 'done', label: 'Completed', value: (row) => row.done, align: 'end', sortable: true }
	];

	const chrome = [
		['--lb-ground', 'Ground'],
		['--lb-surface', 'Surface'],
		['--lb-raised', 'Raised'],
		['--lb-sunken', 'Sunken'],
		['--lb-rule', 'Rule'],
		['--lb-edge', 'Edge'],
		['--lb-ink', 'Ink'],
		['--lb-ink-muted', 'Muted ink'],
		['--lb-ink-faint', 'Faint ink'],
		['--lb-signal', 'Signal']
	] as const;
	const states: GlyphState[] = [
		'complete',
		'review',
		'progress',
		'pending',
		'correction',
		'warning',
		'danger',
		'excluded',
		'saved'
	];
	const typeScale = [
		['text-display', 'Display 45', '94 of 240'],
		['text-3xl', '3xl 31', '1,190 assignments'],
		['text-2xl', '2xl 26', 'Robot pose review'],
		['text-xl', 'xl 21.5', 'What will be exported'],
		['text-lg', 'lg 18', 'Objects 1 / 2'],
		['text-base', 'md 15', 'Every compliant class colour is at least 7:1 against the halo.'],
		['text-sm', 'sm 13.5', 'Left knee, occluded, 106 × 202'],
		['text-xs', 'xs 12.5', 'Legend and keyboard hints only']
	] as const;
	const radii = [
		['rounded-mark', 'Mark 3', 'size-10'],
		['rounded-control', 'Control 6', 'h-10 w-16'],
		['rounded-panel', 'Panel 10', 'h-14 w-24'],
		['rounded-sheet', 'Sheet 14', 'h-18 w-32']
	] as const;

	const sections = [
		['tokens', 'Tokens'],
		['buttons', 'Buttons'],
		['decision-bar', 'Decision bar'],
		['segmented', 'Segmented controls'],
		['menus', 'Menus and search'],
		['dialogs', 'Dialogs and drawers'],
		['forms', 'Forms'],
		['tables', 'Tables'],
		['progress', 'Progress'],
		['classes', 'Classes and states'],
		['feedback', 'Feedback']
	] as const;

	function openCell(cell: CompletionCell) {
		feedback.announce(`Would open image ${cell.first.label} in Inspect`);
	}
</script>

<svelte:head><title>Labello component gallery</title></svelte:head>

<div class="flex min-h-dvh flex-col">
	<header
		class="flex h-13 shrink-0 items-center gap-2 border-b border-lb-rule bg-lb-surface pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))]"
	>
		<span class="mr-1 flex items-center gap-2 text-lg font-extrabold tracking-[-0.01em]">
			<BrandMark />Labello
		</span>
		<span
			class="inline-flex h-9 min-w-0 items-center truncate rounded-full border border-lb-edge bg-lb-sunken px-3.5 text-sm font-semibold"
		>
			<span class="truncate">Component gallery</span>
		</span>
		<span class="ml-auto"></span>
		<ActionButton id="searchActions" variant="quiet" iconOnly>
			{#snippet icon()}<SearchIcon class="size-5" strokeWidth={1.75} aria-hidden="true" />{/snippet}
		</ActionButton>
	</header>
	<Touchline {counts} progressHref="#progress" />

	<div class="mx-auto flex w-full max-w-[90rem] flex-1 gap-10 px-4 sm:px-6 lg:px-8">
		<nav
			aria-label="Gallery sections"
			class="sticky top-0 hidden h-dvh w-48 shrink-0 py-8 xl:block"
		>
			<ul class="flex flex-col gap-0.5 text-sm">
				{#each sections as [id, title] (id)}
					<li>
						<a
							href="#{id}"
							class="flex h-9 items-center rounded-control px-3 text-lb-muted hover:bg-lb-raised hover:text-lb-ink"
						>
							{title}
						</a>
					</li>
				{/each}
			</ul>
		</nav>

		<main class="min-w-0 flex-1 pb-24">
			<div class="flex max-w-[62ch] flex-col gap-3 pt-10 pb-8">
				<h1 class="text-2xl font-bold">Touchline components</h1>
				<p class="text-lb-muted">
					Every shared component on the design tokens, with sample content. This page exists only in
					development. The actions below are live: try <kbd
						class="rounded-mark border border-current px-1 text-xs opacity-75"
					>
						Space
					</kbd>, <kbd class="rounded-mark border border-current px-1 text-xs opacity-75">W</kbd>,
					<kbd class="rounded-mark border border-current px-1 text-xs opacity-75">I</kbd> or command search.
				</p>
			</div>

			<!-- Tokens -->
			<section
				id="tokens"
				aria-labelledby="tokens-title"
				class="flex flex-col gap-8 border-t border-lb-rule py-10"
			>
				<h2 id="tokens-title" class="text-xl font-bold">Tokens</h2>
				<div class="flex flex-col gap-3">
					<h3 class="text-lg font-semibold">Chrome</h3>
					<ul class="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-3">
						{#each chrome as [token, name] (token)}
							<li class="flex items-center gap-3">
								<span
									class="block size-10 shrink-0 rounded-mark shadow-[inset_0_0_0_1px_var(--lb-rule)]"
									style:background={`var(${token})`}
								></span>
								<span class="flex min-w-0 flex-col text-sm">
									<span class="font-semibold">{name}</span>
									<span class="truncate font-mono text-xs text-lb-muted">{token.slice(5)}</span>
								</span>
							</li>
						{/each}
					</ul>
				</div>
				<div class="flex flex-col gap-3">
					<h3 class="text-lg font-semibold">Type</h3>
					<ul class="flex flex-col gap-3">
						{#each typeScale as [size, name, sample] (size)}
							<li
								class="grid grid-cols-1 items-baseline gap-x-4 gap-y-0.5 sm:grid-cols-[5.5rem_minmax(0,1fr)]"
							>
								<span class="text-xs text-lb-muted">{name}</span>
								<span
									class="{size} min-w-0 {size === 'text-display'
										? 'font-extrabold tracking-[-0.02em]'
										: size === 'text-3xl'
											? 'font-extrabold'
											: size === 'text-xl' || size === 'text-2xl'
												? 'font-bold'
												: size === 'text-lg'
													? 'font-semibold'
													: ''}"
									data-count
								>
									{sample}
								</span>
							</li>
						{/each}
						<li
							class="grid grid-cols-1 items-baseline gap-x-4 gap-y-0.5 sm:grid-cols-[5.5rem_minmax(0,1fr)]"
						>
							<span class="text-xs text-lb-muted">Mono 13.5</span>
							<span class="min-w-0 font-mono text-sm [overflow-wrap:anywhere]">
								images/robots/0142.png, 56 × 56
							</span>
						</li>
					</ul>
				</div>
				<div class="flex flex-col gap-3">
					<h3 class="text-lg font-semibold">Radii and elevation</h3>
					<div class="flex flex-wrap items-end gap-6">
						{#each radii as [radius, name, size] (radius)}
							<div class="flex flex-col items-start gap-2">
								<span class="block {size} {radius} border border-lb-edge bg-lb-raised"></span>
								<span class="text-xs text-lb-muted">{name}</span>
							</div>
						{/each}
						<div class="flex flex-col items-start gap-2">
							<span class="block h-14 w-28 rounded-panel bg-popover shadow-float"></span>
							<span class="text-xs text-lb-muted">Float shadow</span>
						</div>
						<div class="flex flex-col items-start gap-2">
							<span class="block h-18 w-32 rounded-sheet bg-lb-surface shadow-sheet"></span>
							<span class="text-xs text-lb-muted">Sheet shadow</span>
						</div>
					</div>
				</div>
			</section>

			<!-- Buttons -->
			<section
				id="buttons"
				aria-labelledby="buttons-title"
				class="flex flex-col gap-6 border-t border-lb-rule py-10"
			>
				<h2 id="buttons-title" class="text-xl font-bold">Buttons</h2>
				<div class="flex flex-wrap items-center gap-3">
					<Button variant="primary">Create dataset</Button>
					<Button>Stay here</Button>
					<Button variant="quiet">Fit</Button>
					<Button variant="danger">Discard changes</Button>
					<Button aria-disabled="true">Retry</Button>
					<Button variant="link" href="#buttons">Open progress</Button>
				</div>
				<div class="flex flex-wrap items-center gap-3">
					<ActionButton id="undo">
						{#snippet icon()}<Undo2Icon
								class="size-5"
								strokeWidth={1.75}
								aria-hidden="true"
							/>{/snippet}
					</ActionButton>
					<ActionButton id="redo">
						{#snippet icon()}<Redo2Icon
								class="size-5"
								strokeWidth={1.75}
								aria-hidden="true"
							/>{/snippet}
					</ActionButton>
					<ActionButton id="fit" variant="quiet" iconOnly>
						{#snippet icon()}<ScanIcon
								class="size-5"
								strokeWidth={1.75}
								aria-hidden="true"
							/>{/snippet}
					</ActionButton>
					<ActionButton id="togglePan" variant="quiet" iconOnly>
						{#snippet icon()}<HandIcon
								class="size-5"
								strokeWidth={1.75}
								aria-hidden="true"
							/>{/snippet}
					</ActionButton>
					<ActionButton id="deleteObject" variant="danger" />
				</div>
			</section>

			<!-- Decision bar -->
			<section
				id="decision-bar"
				aria-labelledby="decision-title"
				class="flex flex-col gap-4 border-t border-lb-rule py-10"
			>
				<h2 id="decision-title" class="text-xl font-bold">Decision bar</h2>
				<p class="max-w-[62ch] text-lb-muted">
					One primary decision, bottom right. Drag the corner to narrow the bar: labels give way to
					icons, then to More. Space confirms once per press.
				</p>
				<div
					class="flex max-w-full min-w-[18rem] resize-x items-center gap-3 overflow-hidden border-y border-lb-rule bg-lb-surface px-4 py-2"
					style:width="64rem"
					data-testid="decision-sample"
				>
					<ActionBar
						label="Image actions"
						class="min-w-0 flex-1"
						items={[
							{ id: 'previous', icon: chevron },
							{ id: 'skip', icon: skipIcon },
							{ id: 'undo', icon: undoIcon, variant: 'quiet' },
							{ id: 'save', variant: 'quiet' },
							{ id: 'openTutorial', variant: 'quiet' },
							{ id: 'reset', variant: 'quiet' }
						]}
					/>
					<ActionButton id="confirmAndNext" variant="primary" size="decision" {busy} />
				</div>
				{#snippet chevron()}<ChevronLeftIcon
						class="size-5"
						strokeWidth={1.75}
						aria-hidden="true"
					/>{/snippet}
				{#snippet skipIcon()}<SkipForwardIcon
						class="size-5"
						strokeWidth={1.75}
						aria-hidden="true"
					/>{/snippet}
				{#snippet undoIcon()}<Undo2Icon
						class="size-5"
						strokeWidth={1.75}
						aria-hidden="true"
					/>{/snippet}
			</section>

			<!-- Segmented -->
			<section
				id="segmented"
				aria-labelledby="segmented-title"
				class="flex flex-col gap-6 border-t border-lb-rule py-10"
			>
				<h2 id="segmented-title" class="text-xl font-bold">Segmented controls</h2>
				<div class="flex flex-wrap gap-8">
					<Segmented
						label="Pass"
						bind:value={pass}
						options={[
							{ value: 'objects', label: 'Objects' },
							{ value: 'overview', label: 'Overview' }
						]}
					/>
					<Segmented
						label="View"
						bind:value={view}
						options={[
							{ value: 'grid', label: 'Grid' },
							{ value: 'table', label: 'Table' }
						]}
					/>
				</div>
			</section>

			<!-- Menus and command search -->
			<section
				id="menus"
				aria-labelledby="menus-title"
				class="flex flex-col gap-4 border-t border-lb-rule py-10"
			>
				<h2 id="menus-title" class="text-xl font-bold">Menus and search</h2>
				<p class="max-w-[62ch] text-lb-muted">
					The More menu and command search read the same catalogue as the buttons above: one name
					and one shortcut per action.
				</p>
				<div class="flex flex-wrap items-center gap-3">
					<ActionMenu
						ids={['save', 'zoomIn', 'zoomOut', 'refocus', 'redo', 'deleteObject', 'reset']}
					/>
					<ActionButton id="searchActions">
						{#snippet icon()}<SearchIcon
								class="size-5"
								strokeWidth={1.75}
								aria-hidden="true"
							/>{/snippet}
					</ActionButton>
				</div>
			</section>

			<!-- Dialogs and drawers -->
			<section
				id="dialogs"
				aria-labelledby="dialogs-title"
				class="flex flex-col gap-4 border-t border-lb-rule py-10"
			>
				<h2 id="dialogs-title" class="text-xl font-bold">Dialogs and drawers</h2>
				<div class="flex flex-wrap items-center gap-3">
					<Button variant="danger" bind:ref={discardTrigger} onclick={() => (confirmOpen = true)}>
						Discard changes
					</Button>
					<ActionButton id="toggleWorkflowPanel" variant="quiet" iconOnly bind:ref={workflowToggle}>
						{#snippet icon()}<PanelLeftIcon
								class="size-5"
								strokeWidth={1.75}
								aria-hidden="true"
							/>{/snippet}
					</ActionButton>
					<ActionButton
						id="toggleInspectorPanel"
						variant="quiet"
						iconOnly
						bind:ref={inspectorToggle}
					>
						{#snippet icon()}<PanelRightIcon
								class="size-5"
								strokeWidth={1.75}
								aria-hidden="true"
							/>{/snippet}
					</ActionButton>
				</div>
				<ConfirmDialog
					bind:open={confirmOpen}
					title="Discard your changes to this image?"
					description="Your three edited boxes go back to how they were when you opened the image. This can't be undone."
					confirmLabel="Discard changes"
					cancelLabel="Keep editing"
					returnFocus={() => discardTrigger}
					onConfirm={() => feedback.toast('Changes discarded')}
				/>
				<Drawer
					bind:open={workflowOpen}
					side="left"
					title={catalog.toggleWorkflowPanel.label}
					toggleAction="toggleWorkflowPanel"
					returnFocus={() => workflowToggle}
				>
					<ul class="flex flex-col gap-1 px-2 pb-4">
						{#each samplePalette.classes.slice(0, 4) as entry (entry.id)}
							<li class="flex min-h-11 items-center px-2"><ClassChip {entry} /></li>
						{/each}
					</ul>
				</Drawer>
				<Drawer
					bind:open={inspectorOpen}
					side="right"
					title={catalog.toggleInspectorPanel.label}
					toggleAction="toggleInspectorPanel"
					returnFocus={() => inspectorToggle}
				>
					<div class="flex flex-col gap-3 px-4 pb-4">
						<ClassChip entry={samplePalette.classes[1]!} filled size={formatSize(106, 202)} />
						<p class="text-sm text-lb-muted">Robot 1 of 2, drawn by you.</p>
					</div>
				</Drawer>
			</section>

			<!-- Forms -->
			<section
				id="forms"
				aria-labelledby="forms-title"
				class="flex flex-col gap-6 border-t border-lb-rule py-10"
			>
				<h2 id="forms-title" class="text-xl font-bold">Forms</h2>
				<div class="grid max-w-3xl gap-x-8 gap-y-6 md:grid-cols-2">
					<Field
						label="Class name"
						help="Shown to annotators in lists and on the image."
						error={nameError}
						warning={className === 'Robt' ? 'This looks like a typo of Robot.' : undefined}
						required
					>
						{#snippet control(attrs)}<Input
								{...attrs}
								bind:value={className}
								autocomplete="off"
							/>{/snippet}
					</Field>
					<Field
						label="Class ID"
						help="Used in exports. Can't change after labeling starts."
						error={idError}
						required
					>
						{#snippet control(attrs)}
							<Input
								{...attrs}
								bind:value={classId}
								class="font-mono text-sm"
								autocomplete="off"
								spellcheck="false"
							/>
						{/snippet}
					</Field>
					<Field label="Colour" error={colorError}>
						{#snippet control(attrs)}
							<Input
								{...attrs}
								bind:value={color}
								class="font-mono text-sm"
								autocomplete="off"
								spellcheck="false"
							/>
						{/snippet}
						{#snippet fix()}
							<Button size="sm" onclick={() => (color = '#1cd1b1')}>Use #1cd1b1</Button>
						{/snippet}
					</Field>
					<Field label="Coverage">
						{#snippet control(attrs)}
							<Select {...attrs} bind:value={coverage}>
								<option value="all">Every image</option>
								<option value="split">Training split only</option>
							</Select>
						{/snippet}
					</Field>
				</div>
				<fieldset class="flex max-w-3xl flex-col gap-3">
					<legend class="pb-2 text-lg font-semibold">Robot 1 geometry</legend>
					<div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
						{#each ['x', 'y', 'width', 'height'] as const as key (key)}
							<Field
								label={key === 'x'
									? 'Left'
									: key === 'y'
										? 'Top'
										: key === 'width'
											? 'Width'
											: 'Height'}
							>
								{#snippet control(attrs)}
									<PixelInput {...attrs} bind:value={geometry[key]} max={4096} />
								{/snippet}
							</Field>
						{/each}
					</div>
					<p class="text-xs text-lb-muted">
						Original-image pixels. Arrow keys step by 1, Shift by 10.
					</p>
				</fieldset>
			</section>

			<!-- Tables -->
			<section
				id="tables"
				aria-labelledby="tables-title"
				class="flex flex-col gap-4 border-t border-lb-rule py-10"
			>
				<h2 id="tables-title" class="text-xl font-bold">Tables</h2>
				<DataTable
					caption="Workflows"
					{columns}
					rows={workflowRows}
					rowKey={(row: WorkflowRow) => row.name}
					rowHref={() => '#tables'}
					bind:sort
					class="max-w-3xl"
				/>
			</section>

			<!-- Progress -->
			<section
				id="progress"
				aria-labelledby="progress-title"
				class="flex flex-col gap-6 border-t border-lb-rule py-10"
			>
				<h2 id="progress-title" class="text-xl font-bold">Progress</h2>
				<div class="flex flex-col gap-1">
					<p class="flex flex-wrap items-baseline gap-x-3">
						<span class="text-display font-extrabold tracking-[-0.02em]" data-count>
							{counts.done0}
						</span>
						<span class="text-xl font-bold text-lb-muted">of 240 images fully labeled</span>
					</p>
				</div>
				<div class="flex flex-wrap items-center gap-3">
					<Button
						onclick={() => {
							if (counts.done1 === 0) return;
							counts = { ...counts, done0: counts.done0 + 1, done1: counts.done1 - 1 };
							feedback.announce(`Image fully labeled. ${counts.done0} of 240.`);
						}}
					>
						Label one image
					</Button>
					<p class="text-sm text-lb-muted">The touchline under the bar advances with it.</p>
				</div>
				<CompletionGrid images={sampleImages} onOpen={openCell} />
			</section>

			<!-- Classes and states -->
			<section
				id="classes"
				aria-labelledby="classes-title"
				class="flex flex-col gap-6 border-t border-lb-rule py-10"
			>
				<h2 id="classes-title" class="text-xl font-bold">Classes and states</h2>
				<ul class="flex flex-wrap gap-x-6 gap-y-2" aria-label="Default class palette">
					{#each samplePalette.classes as entry (entry.id)}
						<li><ClassChip {entry} /></li>
					{/each}
				</ul>
				<div class="flex flex-wrap items-center gap-4">
					<ClassChip entry={samplePalette.classes[0]!} filled size={formatSize(56, 56)} />
					<ClassChip entry={samplePalette.classes[1]!} filled size={formatSize(106, 202)} />
					<span class="inline-flex items-center gap-1.5 text-sm text-lb-muted">
						<ClassGlyph shape="circle" color={samplePalette.classes[0]!.color} hollow /> Ball, suggested
					</span>
				</div>
				<ul class="flex flex-wrap gap-x-6 gap-y-3" aria-label="States">
					{#each states as state (state)}
						<li><StateLabel {state} /></li>
					{/each}
				</ul>
			</section>

			<!-- Feedback -->
			<section
				id="feedback"
				aria-labelledby="feedback-title"
				class="flex flex-col gap-4 border-t border-lb-rule py-10"
			>
				<h2 id="feedback-title" class="text-xl font-bold">Feedback</h2>
				<p class="max-w-[62ch] text-lb-muted">
					Toasts appear bottom left, never over the primary decision, and never take focus. The live
					regions announce them.
				</p>
				<div class="flex flex-wrap gap-3">
					<Button onclick={() => feedback.toast('Saved on this device')}>Status toast</Button>
					<Button
						onclick={() =>
							feedback.toast('Restored unsaved changes', {
								action: {
									label: 'Discard',
									run: () => feedback.announce('Discarded restored changes')
								}
							})}
					>
						Undoable toast
					</Button>
					<Button
						onclick={() =>
							feedback.toast(
								"Couldn't save to the server. Your changes are saved on this device.",
								{
									tone: 'error',
									action: { label: 'Retry', run: () => feedback.toast('Saved to server') }
								}
							)}
					>
						Error toast
					</Button>
				</div>
			</section>
		</main>
	</div>
</div>

<CommandSearch />

<script lang="ts">
	import { tick } from 'svelte';
	import type { ActionId } from '#lib/actions/catalog.js';
	import type { BarItem } from './types.js';
	import { catalog } from '#lib/actions/catalog.js';
	import { formatChord } from '#lib/actions/chords.js';
	import { placeActions } from '#lib/actions/overflow.js';
	import { useActions } from '#lib/actions/registry.svelte.js';
	import { cn } from '#lib/utils.js';
	import { buttonVariants } from '#lib/components/ui/button/variants.js';
	import ActionButton from './ActionButton.svelte';
	import ActionMenu from './ActionMenu.svelte';

	/**
	 * A row of catalogue actions that yields space in a fixed order: measured
	 * labels first, then icons with names, then the More menu, by each action's
	 * overflow priority. Pinned actions never move. When a focused action moves
	 * into More, focus moves to the More trigger without running anything.
	 */
	let {
		items,
		label,
		gap = 8,
		class: className
	}: {
		items: readonly BarItem[];
		/** The toolbar's accessible name. */
		label: string;
		gap?: number;
		class?: string;
	} = $props();

	const actions = useActions();
	const offered = $derived(items.filter((item) => actions.has(item.id)));
	let bar = $state<HTMLElement | null>(null);
	let measure = $state<HTMLElement | null>(null);
	let more = $state<HTMLButtonElement | null>(null);
	let width = $state(0);
	let labelWidths = $state<Record<string, number>>({});

	const iconWidth = 44;
	const moreWidth = 44;

	const layout = $derived.by(() => {
		if (!width) {
			return { inline: offered.map((item) => item.id), overflow: [], icons: new Set<ActionId>() };
		}
		const withLabels = offered.map((item) => ({
			id: item.id,
			width: labelWidths[item.id] ?? 0,
			overflow: catalog[item.id].overflow
		}));
		const labelled = placeActions(withLabels, width, moreWidth, gap);
		if (!labelled.overflow.length) return { ...labelled, icons: new Set<ActionId>() };
		const iconable = new Set(offered.filter((item) => item.icon).map((item) => item.id));
		const compact = placeActions(
			withLabels.map((entry) => (iconable.has(entry.id) ? { ...entry, width: iconWidth } : entry)),
			width,
			moreWidth,
			gap
		);
		return { ...compact, icons: iconable };
	});
	const inline = $derived(new Set(layout.inline));

	$effect(() => {
		if (!bar) return;
		const observer = new ResizeObserver(([entry]) => {
			if (entry) width = entry.contentRect.width;
		});
		observer.observe(bar);
		return () => observer.disconnect();
	});

	function remeasure() {
		if (!measure) return;
		const next: Record<string, number> = {};
		for (const node of measure.querySelectorAll<HTMLElement>('[data-measure]')) {
			next[node.dataset.measure as string] = Math.ceil(node.getBoundingClientRect().width);
		}
		labelWidths = next;
	}

	$effect(() => {
		// Re-measure when the offered actions or their shortcuts change, and once
		// the self-hosted fonts replace the fallback face.
		void offered.map((item) => actions.shortcuts(item.id));
		if (!measure) return;
		remeasure();
		let live = true;
		void document.fonts?.ready.then(() => live && remeasure());
		return () => (live = false);
	});

	// Focus follows a command that moves into More, onto the trigger; it never fires.
	$effect.pre(() => {
		const overflowed = new Set(layout.overflow);
		const focused = document.activeElement?.getAttribute('data-action');
		if (focused && overflowed.has(focused as ActionId) && bar?.contains(document.activeElement)) {
			void tick().then(() => more?.focus());
		}
	});
</script>

<div
	bind:this={bar}
	role="toolbar"
	aria-label={label}
	class={cn('relative flex min-w-0 items-center', className)}
	style:gap="{gap}px"
>
	{#each offered as item (item.id)}
		{#if inline.has(item.id)}
			<ActionButton
				id={item.id}
				variant={item.variant ?? 'secondary'}
				icon={item.icon}
				iconOnly={layout.icons.has(item.id)}
			/>
		{/if}
	{/each}
	{#if layout.overflow.length}
		<ActionMenu ids={layout.overflow} iconOnly bind:triggerRef={more} />
	{/if}

	<!-- Natural label widths, measured off-screen and hidden from everyone. -->
	<div
		bind:this={measure}
		aria-hidden="true"
		inert
		class="pointer-events-none invisible absolute top-0 left-0 flex"
		style:gap="{gap}px"
	>
		{#each offered as item (item.id)}
			{@const chord = actions.shortcuts(item.id)[0]}
			<span data-measure={item.id} class={buttonVariants({ variant: item.variant ?? 'secondary' })}>
				{@render item.icon?.()}<span>{catalog[item.id].label}</span>
				{#if chord}<kbd class="px-1.5 text-xs">{formatChord(chord, actions.apple)}</kbd>{/if}
			</span>
		{/each}
	</div>
</div>

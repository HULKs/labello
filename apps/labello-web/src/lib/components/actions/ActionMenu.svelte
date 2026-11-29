<script lang="ts">
	import { mergeProps } from 'bits-ui';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import { catalog, type ActionId } from '#lib/actions/catalog.js';
	import { useActions } from '#lib/actions/registry.svelte.js';
	import { ui } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import { buttonVariants } from '#lib/components/ui/button/variants.js';
	import * as Menu from '#lib/components/ui/dropdown-menu/index.js';

	/**
	 * The More menu, generated from the catalogue: the same labels and shortcuts
	 * as the buttons and command search. Destructive items sit last, after a rule.
	 */
	let {
		ids,
		label = ui.more,
		iconOnly = false,
		triggerRef = $bindable(null),
		class: className
	}: {
		ids: readonly ActionId[];
		label?: string;
		iconOnly?: boolean;
		triggerRef?: HTMLButtonElement | null;
		class?: string;
	} = $props();

	const actions = useActions();
	const entries = $derived(ids.flatMap((id) => actions.describe(id) ?? []));
	const regular = $derived(entries.filter((entry) => !entry.action.destructive));
	const destructive = $derived(entries.filter((entry) => entry.action.destructive));
	let open = $state(false);
</script>

{#snippet item(entry: (typeof entries)[number])}
	<Menu.Item
		destructive={entry.action.destructive}
		disabled={!entry.enabled}
		shortcut={entry.shortcuts[0]}
		apple={actions.apple}
		textValue={entry.action.label}
		data-action={entry.action.id}
		onSelect={() => actions.activate(entry.action.id)}
	>
		{catalog[entry.action.id].label}
	</Menu.Item>
{/snippet}

<Menu.Root bind:open>
	<Menu.Trigger>
		{#snippet child({ props })}
			<button
				bind:this={triggerRef}
				{...mergeProps(props, {
					type: 'button' as const,
					class: cn(
						buttonVariants({ variant: 'quiet', size: iconOnly ? 'icon' : 'default' }),
						className
					),
					'aria-label': iconOnly ? ui.moreActions : undefined,
					title: iconOnly ? ui.moreActions : undefined
				})}
			>
				<EllipsisIcon class="size-5" strokeWidth={1.75} aria-hidden="true" />
				{#if !iconOnly}<span>{label}</span>{/if}
			</button>
		{/snippet}
	</Menu.Trigger>
	<Menu.Content align="end">
		{#each regular as entry (entry.action.id)}{@render item(entry)}{/each}
		{#if regular.length && destructive.length}<Menu.Separator />{/if}
		{#each destructive as entry (entry.action.id)}{@render item(entry)}{/each}
	</Menu.Content>
</Menu.Root>

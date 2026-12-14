<script lang="ts">
	import { tick } from 'svelte';
	import { Command, Dialog } from 'bits-ui';
	import SearchIcon from '@lucide/svelte/icons/search';
	import { formatChord, spokenChord } from '#lib/actions/chords.js';
	import type { ActionId } from '#lib/actions/catalog.js';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import { actionCopy, ui } from '#lib/strings/en.js';
	import { Kbd } from '#lib/components/ui/kbd/index.js';

	/**
	 * Command search over the catalogue: every action offered here, with its
	 * glossary name, description and shortcut. Unavailable actions stay listed
	 * with their reason, so people learn where they apply.
	 */
	let { open = $bindable(false) }: { open?: boolean } = $props();

	let invoker: HTMLElement | null = null;
	const actions = offerAction('searchActions', {
		run: () => {
			invoker = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			open = true;
		}
	});
	const entries = $derived(
		actions.available().filter((entry) => entry.action.id !== 'searchActions')
	);
	let search = $state('');

	async function choose(id: ActionId) {
		// The click or Enter that chose the result, for the activation gate. A
		// press the gate refuses (it began while a decision was busy) leaves the
		// search open; release and choose again.
		const from = actions.currentPress();
		if (!actions.wouldActivate(id, { from })) return;
		open = false;
		// Run after focus has returned, so the action acts on the workspace, not the dialog.
		await tick();
		actions.activate(id, { from });
	}
</script>

<Dialog.Root
	bind:open
	onOpenChange={(next) => {
		if (next && !invoker) invoker = document.activeElement as HTMLElement | null;
		if (!next) search = '';
	}}
>
	<Dialog.Portal>
		<Dialog.Overlay
			class="motion-fade fixed inset-0 z-40 bg-lb-scrim data-[state=open]:animate-in data-[state=open]:fade-in-0"
		/>
		<Dialog.Content
			class="fixed top-[12vh] left-1/2 z-50 flex max-h-[min(32rem,76vh)] w-[calc(100vw-2rem)] max-w-[36rem] -translate-x-1/2 flex-col overflow-hidden rounded-sheet bg-lb-surface text-lb-ink shadow-sheet outline-none"
			onCloseAutoFocus={(event) => {
				if (invoker?.isConnected) {
					event.preventDefault();
					invoker.focus();
				}
				invoker = null;
			}}
		>
			<Dialog.Title class="sr-only">{actionCopy.searchActions.label}</Dialog.Title>
			<Command.Root vimBindings={false} loop class="flex min-h-0 flex-col">
				<!-- The input keeps the shared (inset) focus ring, so focus stays visible
				     when no result is selected. -->
				<div class="flex items-center gap-1 border-b border-lb-rule px-3">
					<SearchIcon class="size-5 text-lb-muted" strokeWidth={1.75} aria-hidden="true" />
					<Command.Input
						bind:value={search}
						placeholder={ui.searchPlaceholder}
						aria-label={actionCopy.searchActions.label}
						class="h-14 min-w-0 flex-1 rounded-control bg-transparent px-2 text-base text-lb-ink focus-inset placeholder:text-lb-faint"
					/>
				</div>
				<Command.List class="min-h-0 overflow-y-auto p-1.5">
					<Command.Viewport>
						<Command.Empty class="px-3 py-6 text-center text-sm text-lb-muted">
							{ui.searchEmpty}
						</Command.Empty>
						{#each entries as entry (entry.action.id)}
							<Command.Item
								value={entry.action.label}
								keywords={[
									entry.action.description,
									...entry.shortcuts.map((chord) => formatChord(chord, actions.apple)),
									...entry.shortcuts.map((chord) => spokenChord(chord, actions.apple))
								]}
								disabled={!entry.enabled}
								onSelect={() => choose(entry.action.id)}
								data-action={entry.action.id}
								class="data-selected:outline-lb-focus flex min-h-12 cursor-default items-center gap-3 rounded-control px-3 py-1.5 outline-none select-none data-selected:bg-lb-raised data-selected:outline-2 data-selected:-outline-offset-2 data-disabled:text-lb-faint"
							>
								<span class="flex min-w-0 flex-1 flex-col">
									<span class="font-semibold">{entry.action.label}</span>
									<span class="truncate text-sm text-lb-muted">
										{entry.enabled
											? entry.action.description
											: (entry.disabledReason ?? ui.searchUnavailable)}
									</span>
								</span>
								{#if entry.shortcuts[0]}<Kbd
										chord={entry.shortcuts[0]}
										apple={actions.apple}
									/>{/if}
							</Command.Item>
						{/each}
					</Command.Viewport>
				</Command.List>
			</Command.Root>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>

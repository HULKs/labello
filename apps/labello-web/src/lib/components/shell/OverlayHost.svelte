<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Dialog } from 'bits-ui';
	import XIcon from '@lucide/svelte/icons/x';
	import { useShell } from '#lib/app-context.js';
	import { allDatasets, type Overlay } from '#lib/navigation/overlays.js';
	import { overlays as copy, ui } from '#lib/strings/en.js';
	import { buttonVariants } from '#lib/components/ui/button/variants.js';
	import StatisticsPanel from '#lib/components/stats/StatisticsPanel.svelte';

	/**
	 * Statistics and Settings over the current route (decision 15). The open
	 * state is the URL's query: Back, Escape and Close all leave the same way,
	 * the route underneath never remounts, and focus returns to the invoker.
	 */
	let {
		overlay,
		onclose,
		returnFocus,
		settings
	}: {
		overlay: Overlay | undefined;
		onclose: () => void;
		returnFocus: () => HTMLElement | null;
		settings: Snippet;
	} = $props();

	const shell = useShell();
	const title = $derived(overlay?.kind === 'settings' ? copy.settings : copy.statistics);
	const scope = $derived.by(() => {
		if (overlay?.kind !== 'stats') return undefined;
		if (overlay.scope === allDatasets) return copy.statisticsScope(allDatasets);
		return (
			shell.catalog?.find((dataset) => dataset.datasetId === overlay.scope)?.name ?? overlay.scope
		);
	});
</script>

<Dialog.Root
	open={!!overlay}
	onOpenChange={(open) => {
		if (!open) onclose();
	}}
>
	<Dialog.Portal>
		<Dialog.Overlay
			class="motion-fade fixed inset-0 z-40 bg-lb-scrim data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0"
		/>
		<Dialog.Content
			data-overlay={overlay?.kind}
			onCloseAutoFocus={(event) => {
				const target = returnFocus();
				if (target) {
					event.preventDefault();
					// Focus must not scroll: the shell restores where the work was.
					target.focus({ preventScroll: true });
				}
			}}
			class="fixed inset-0 z-50 flex flex-col bg-lb-surface text-lb-ink shadow-sheet outline-none sm:inset-x-6 sm:top-[6dvh] sm:bottom-auto sm:mx-auto sm:max-h-[88dvh] sm:max-w-[56rem] sm:rounded-sheet"
		>
			<div
				class="flex min-h-14 items-center gap-3 border-b border-lb-rule py-2 pr-2 pl-[max(1.25rem,env(safe-area-inset-left))] sm:pl-6"
			>
				<div class="flex min-w-0 flex-1 flex-col">
					<Dialog.Title class="text-xl font-bold">{title}</Dialog.Title>
					{#if scope}<p class="truncate text-sm text-lb-muted">{scope}</p>{/if}
				</div>
				<Dialog.Close
					class={buttonVariants({ variant: 'quiet', size: 'icon' })}
					aria-label={ui.close}
				>
					<XIcon class="size-5" strokeWidth={1.75} aria-hidden="true" />
				</Dialog.Close>
			</div>
			<div
				class="min-h-0 flex-1 overflow-y-auto px-[max(1.25rem,env(safe-area-inset-left))] py-6 sm:px-6"
			>
				{#if overlay?.kind === 'settings'}
					<Dialog.Description class="mb-6 max-w-[60ch] text-base text-lb-muted">
						{copy.settingsDescription}
					</Dialog.Description>
					{@render settings()}
				{:else if overlay?.kind === 'stats'}
					<Dialog.Description class="sr-only">{copy.statisticsDescription}</Dialog.Description>
					<StatisticsPanel scope={overlay.scope} />
				{/if}
			</div>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Dialog } from 'bits-ui';
	import XIcon from '@lucide/svelte/icons/x';
	import { useShell } from '#lib/app-context.js';
	import { statsHref, statsScope, statsValue, type Overlay } from '#lib/navigation/overlays.js';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { Select } from '#lib/components/ui/field/index.js';
	import { overlays as copy, stats, ui } from '#lib/strings/en.js';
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
	// The catalog can also list datasets a bootstrap administrator has no role in.
	const members = $derived(shell.catalog?.filter((dataset) => dataset.roles.length > 0));
	const title = $derived(overlay?.kind === 'settings' ? copy.settings : copy.statistics);
	function scopeHref(next: string | null): string {
		return statsHref(page.shallow?.url ?? page.url, next);
	}
	function changeScope(next: string | null) {
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- same route, overlay query only
		void goto(scopeHref(next), { shallow: true, replace: true, reset: false, state: page.state });
	}
</script>

<!-- A local close before navigation commits can cancel dismissal when a
     second action immediately reopens the same URL. Keep the route in control. -->
<Dialog.Root bind:open={() => !!overlay, (open) => !open && onclose()}>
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
				class="@container flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-b border-lb-rule py-2 pr-2 pl-[max(1.25rem,env(safe-area-inset-left))] sm:gap-3 sm:pl-6"
			>
				<div class="min-w-max flex-1">
					<Dialog.Title class="text-xl font-bold @max-[11rem]:text-base">{title}</Dialog.Title>
				</div>
				<Dialog.Close
					class={buttonVariants({ variant: 'quiet', size: 'icon', class: 'order-1' })}
					aria-label={ui.close}
				>
					<XIcon class="size-5" strokeWidth={1.75} aria-hidden="true" />
				</Dialog.Close>
				{#if overlay?.kind === 'stats'}
					{@const scope = overlay.scope}
					{@const selected = members?.find((d) => d.datasetId === scope)}
					<Select
						aria-label={stats.scope}
						class="w-[min(22rem,49%)] @max-[16rem]:order-2 @max-[16rem]:w-full"
						title={scope === null ? stats.allDatasets : (selected?.name ?? scope)}
						value={statsValue(scope)}
						onchange={(event: Event) =>
							changeScope(statsScope((event.currentTarget as HTMLSelectElement).value))}
					>
						<option value={statsValue(null)}>{stats.allDatasets}</option>
						{#each members ?? [] as dataset (dataset.datasetId)}
							<option value={statsValue(dataset.datasetId)}>{dataset.name}</option>
						{/each}
						{#if scope !== null && !selected}
							<option disabled value={statsValue(scope)}>{scope}</option>
						{/if}
					</Select>{/if}
			</div>
			<div
				class="min-h-0 flex-1 overflow-y-auto px-[max(1.25rem,env(safe-area-inset-left))] {overlay?.kind ===
				'stats'
					? 'pb-6'
					: 'py-6'} sm:px-6"
			>
				{#if overlay?.kind === 'settings'}
					<Dialog.Description class="mb-6 max-w-[60ch] text-base text-lb-muted">
						{copy.settingsDescription}
					</Dialog.Description>
					{@render settings()}
				{:else if overlay?.kind === 'stats'}
					<Dialog.Description class="sr-only">{copy.statisticsDescription}</Dialog.Description>
					<StatisticsPanel
						datasetId={overlay.scope}
						grants={members?.map((d) => d.datasetId).sort()}
						links={{ href: scopeHref, open: changeScope }}
					/>
				{/if}
			</div>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>

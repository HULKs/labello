<script lang="ts">
	import WorkspaceStreak from './WorkspaceStreak.svelte';
	import type { DatasetSummary } from '#lib/api/contract.js';
	import { resolve } from '$app/paths';
	import { usePreloadWork } from '#lib/navigation/preload.js';
	import { useShell } from '#lib/app-context.js';
	import type { Destination } from '#lib/navigation/access.js';
	import { shell as copy } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import { Drawer } from '#lib/components/ui/drawer/index.js';

	/**
	 * The Compact navigation drawer (UX-03): the dataset's destinations, the
	 * utilities that leave the app bar, and the account. Choosing an entry
	 * closes it; dismissing it returns focus to the menu button.
	 */
	let {
		open = $bindable(false),
		dataset,
		userId,
		nav,
		current,
		href,
		returnFocus,
		onstatistics
	}: {
		open?: boolean;
		dataset?: DatasetSummary;
		userId: string;
		nav: Destination[];
		current: Destination | 'home' | undefined;
		href: (destination: Destination) => string;
		returnFocus: () => HTMLElement | null | undefined;
		onstatistics: () => void;
	} = $props();

	const shell = useShell();
	const preload = usePreloadWork();
	const name = $derived(
		shell.session?.kind === 'signedIn' ? shell.session.info.account.displayName : ''
	);

	const row =
		'flex h-11 w-full items-center rounded-control px-3 text-left text-base font-semibold text-lb-ink hover:bg-lb-raised';

	function close() {
		open = false;
	}
</script>

<Drawer bind:open side="left" title={copy.navigation} {returnFocus}>
	<nav aria-label={copy.navigation} class="flex flex-col gap-1 px-2 pb-2">
		<a class={row} href={resolve('/datasets')} onclick={close}>{copy.datasets}</a>
		<!-- eslint-disable svelte/no-navigation-without-resolve -- destinationPath() resolves these routes -->
		{#each nav as destination (destination)}
			<a
				class={cn(row, current === destination && 'bg-lb-raised')}
				href={href(destination)}
				onpointerenter={() => preload(dataset?.datasetId, destination)}
				onfocus={() => preload(dataset?.datasetId, destination)}
				aria-current={current === destination ? 'page' : undefined}
				onclick={close}
			>
				{copy.destination[destination]}
			</a>
		{/each}
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	</nav>
	<div class="mx-4 h-px bg-lb-rule"></div>
	<div class="flex flex-col gap-1 p-2">
		<button
			type="button"
			class={row}
			onclick={() => {
				close();
				onstatistics();
			}}
		>
			{copy.statistics}
		</button>
		{#if dataset}{#key JSON.stringify([userId, dataset.datasetId])}<WorkspaceStreak
					{userId}
					datasetId={dataset.datasetId}
					name={dataset.name}
					compact
					onstatistics={() => {
						close();
						onstatistics();
					}}
				/>{/key}{/if}
		<button
			type="button"
			class={row}
			onclick={() => {
				close();
				shell.openOverlay({ kind: 'settings' }, returnFocus() ?? null);
			}}
		>
			{copy.settings}
		</button>
		<a class={row} href={resolve('/about')} onclick={close}>{copy.about}</a>
	</div>
	<div class="mx-4 h-px bg-lb-rule"></div>
	<div class="flex flex-col gap-1 p-2">
		<p class="px-3 py-1 text-sm text-lb-muted">{copy.signedInAs(name)}</p>
		<button
			type="button"
			class={row}
			aria-disabled={shell.signingOut}
			onclick={() => {
				if (shell.signingOut) return;
				close();
				void shell.signOut();
			}}
		>
			{shell.signingOut ? copy.signingOut : copy.signOut}
		</button>
	</div>
</Drawer>

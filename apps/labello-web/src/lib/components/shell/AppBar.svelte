<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import ChartIcon from '@lucide/svelte/icons/chart-column';
	import MenuIcon from '@lucide/svelte/icons/menu';
	import SearchIcon from '@lucide/svelte/icons/search';
	import { usePreloadWork } from '#lib/navigation/preload.js';
	import { useShell } from '#lib/app-context.js';
	import { openableDestinations, routeNeed, type Destination } from '#lib/navigation/access.js';
	import { destinationPath } from '#lib/navigation/paths.js';
	import { shell as copy } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Tooltip } from '#lib/components/ui/tooltip/index.js';
	import AccountMenu from './AccountMenu.svelte';
	import ActivityIndicator from './ActivityIndicator.svelte';
	import BrandMark from './BrandMark.svelte';
	import ConnectionStatus from './ConnectionStatus.svelte';
	import NavDrawer from './NavDrawer.svelte';
	import Presence from './Presence.svelte';
	import WorkspaceStreak from './WorkspaceStreak.svelte';

	const shell = useShell();
	const preload = usePreloadWork();

	const signedIn = $derived(shell.session?.kind === 'signedIn' ? shell.session.info : undefined);
	const need = $derived(routeNeed(page.route.id, page.params));
	const datasetId = $derived(signedIn && need.kind === 'dataset' ? need.datasetId : undefined);
	const dataset = $derived(
		datasetId
			? shell.catalog?.find((entry) => entry.datasetId === datasetId && entry.roles.length > 0)
			: undefined
	);
	// Only screens the roles reach are offered; the server still authorizes each one.
	const nav = $derived(dataset ? openableDestinations(dataset.roles) : []);
	const current = $derived(need.kind === 'dataset' ? need.destination : undefined);

	let drawerOpen = $state(false);
	let menuButton = $state<HTMLButtonElement | null>(null);

	function href(destination: Destination): string {
		return destinationPath(datasetId ?? '', destination);
	}

	function openStatistics(event: MouseEvent) {
		shell.openOverlay(
			{ kind: 'stats', scope: datasetId ?? null },
			event.currentTarget as HTMLElement
		);
	}
</script>

<header
	class="flex h-13 shrink-0 items-center gap-1 border-b border-lb-rule bg-lb-surface pr-[max(0.5rem,env(safe-area-inset-right))] pl-[max(0.5rem,env(safe-area-inset-left))] lg:gap-2 lg:pr-[max(1rem,env(safe-area-inset-right))] lg:pl-[max(1rem,env(safe-area-inset-left))]"
	data-testid="app-bar"
>
	{#if signedIn}
		<!-- Compact: destinations and account move into the navigation drawer. -->
		<Button
			variant="quiet"
			size="icon"
			class="lg:hidden"
			aria-label={copy.openMenu}
			aria-expanded={drawerOpen}
			bind:ref={menuButton}
			onclick={() => (drawerOpen = true)}
		>
			<MenuIcon class="size-5" strokeWidth={1.75} aria-hidden="true" />
		</Button>
	{/if}
	<a
		href={resolve(signedIn ? '/datasets' : '/')}
		class="mr-1 flex shrink-0 items-center gap-2 rounded-control text-lg font-extrabold tracking-[-0.01em] text-lb-ink"
		data-sveltekit-preload-data="false"
	>
		<BrandMark />
		<span class={cn(datasetId && 'max-lg:sr-only')}>{copy.product}</span>
	</a>
	{#if datasetId}
		<span
			class="inline-flex h-9 max-w-40 min-w-8 shrink items-center truncate rounded-full border border-lb-edge bg-lb-sunken px-3.5 text-sm font-semibold text-lb-ink lg:max-w-64"
			title={dataset?.name ?? datasetId}
		>
			<span class="truncate">{dataset?.name ?? datasetId}</span>
		</span>
		{#if nav.length}
			<nav aria-label={copy.datasetNav} class="ml-2 hidden h-13 items-stretch lg:flex">
				<!-- eslint-disable svelte/no-navigation-without-resolve -- destinationPath() resolves these routes -->
				{#each nav as destination (destination)}
					<a
						href={href(destination)}
						onpointerenter={() => preload(dataset?.datasetId, destination)}
						onfocus={() => preload(dataset?.datasetId, destination)}
						class={cn(
							'-mb-px flex items-center border-b-2 px-3 text-base font-semibold transition-colors duration-(--lb-dur-1) md:px-3.5',
							current === destination
								? 'border-lb-signal text-lb-ink'
								: 'border-transparent text-lb-muted hover:text-lb-ink'
						)}
						aria-current={current === destination ? 'page' : undefined}
					>
						{copy.destination[destination]}
					</a>
				{/each}
				<!-- eslint-enable svelte/no-navigation-without-resolve -->
			</nav>
		{/if}
	{/if}
	<div class="ml-auto flex shrink-0 items-center gap-0.5">
		{#if signedIn}
			<ActionButton id="searchActions" variant="quiet" iconOnly class="max-lg:hidden">
				{#snippet icon()}<SearchIcon
						class="size-5"
						strokeWidth={1.75}
						aria-hidden="true"
					/>{/snippet}
			</ActionButton>
			<Tooltip text={copy.statistics}>
				{#snippet children(props)}
					<Button
						{...props}
						variant="quiet"
						size="icon"
						class="max-lg:hidden"
						aria-label={copy.statistics}
						onclick={openStatistics}
					>
						<ChartIcon class="size-5" strokeWidth={1.75} aria-hidden="true" />
					</Button>
				{/snippet}
			</Tooltip>
			{#key JSON.stringify([signedIn.account.userId, datasetId])}
				{#if dataset}
					<WorkspaceStreak
						userId={signedIn.account.userId}
						datasetId={dataset.datasetId}
						name={dataset.name}
						onstatistics={openStatistics}
					/>
				{/if}
				<span aria-hidden="true" class="mx-1.5 h-5 w-px bg-lb-rule max-lg:hidden"></span>
				{#if !datasetId || dataset}
					<Presence userId={signedIn.account.userId} {datasetId} />
				{/if}
			{/key}
			<ActivityIndicator />
			<ConnectionStatus />
			<span aria-hidden="true" class="mx-1.5 h-5 w-px bg-lb-rule max-lg:hidden"></span>
			<span class="max-lg:hidden"><AccountMenu account={signedIn.account} /></span>
		{:else if page.route.id !== '/login' && !shell.identity.uncertain}
			<!-- While another tab's change is unconfirmed the bar names no state at all. -->
			<Button variant="secondary" size="sm" href={resolve('/login')}>{copy.signIn}</Button>
		{/if}
	</div>
</header>

{#if signedIn}
	<NavDrawer
		bind:open={drawerOpen}
		{dataset}
		userId={signedIn.account.userId}
		{nav}
		{current}
		{href}
		returnFocus={() => menuButton}
		onstatistics={() => shell.openOverlay({ kind: 'stats', scope: datasetId ?? null }, menuButton)}
	/>
{/if}

<style>
	/* Keep icon targets usable when a larger default font narrows the header. */
	@media (width < 24rem) {
		header {
			height: 52px;
			gap: 4px;
			padding-left: max(4px, env(safe-area-inset-left));
			padding-right: max(4px, env(safe-area-inset-right));
		}

		header > span {
			min-width: 32px;
			padding-inline: 4px;
		}

		header :global(button[aria-label]) {
			width: auto;
			min-width: 44px;
			height: 44px;
			padding-inline: 4px;
		}
	}
</style>

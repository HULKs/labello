<script lang="ts">
	import { resolve } from '$app/paths';
	import SearchIcon from '@lucide/svelte/icons/search';
	import { shell } from '#lib/strings/en.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import BrandMark from './BrandMark.svelte';

	let {
		datasetId,
		userName,
		search = false
	}: {
		datasetId?: string;
		userName?: string;
		/** Offer command search (signed in only). */
		search?: boolean;
	} = $props();
</script>

<header
	class="flex h-13 shrink-0 items-center gap-2 border-b border-lb-rule bg-lb-surface pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))]"
	data-testid="app-bar"
>
	<a
		href={resolve('/')}
		class="mr-1 flex items-center gap-2 rounded-control text-lg font-extrabold tracking-[-0.01em] text-lb-ink"
		data-sveltekit-preload-data="false"
	>
		<BrandMark />
		{shell.product}
	</a>
	{#if datasetId}
		<span
			class="inline-flex h-9 max-w-48 min-w-8 shrink items-center truncate rounded-full border border-lb-edge bg-lb-sunken px-3.5 font-mono text-sm text-lb-ink sm:max-w-64"
			title={datasetId}
		>
			<span class="truncate">{datasetId}</span>
		</span>
		<nav aria-label={shell.datasetNav} class="ml-2 flex h-13 items-stretch">
			<span
				class="-mb-px flex items-center border-b-2 border-lb-signal px-3.5 text-base font-semibold text-lb-ink"
				aria-current="page"
			>
				{shell.annotate}
			</span>
		</nav>
	{/if}
	<div class="ml-auto flex min-w-0 items-center gap-1">
		{#if userName}
			<p class="hidden min-w-0 truncate px-2 text-sm text-lb-muted sm:block">
				{shell.signedInAs(userName)}
			</p>
		{/if}
		{#if search}
			<ActionButton id="searchActions" variant="quiet" iconOnly>
				{#snippet icon()}<SearchIcon
						class="size-5"
						strokeWidth={1.75}
						aria-hidden="true"
					/>{/snippet}
			</ActionButton>
		{/if}
	</div>
</header>

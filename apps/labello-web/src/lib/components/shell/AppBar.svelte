<script lang="ts">
	import { resolve } from '$app/paths';
	import { shell } from '#lib/strings/en.js';

	let {
		datasetId,
		userName
	}: {
		datasetId?: string;
		userName?: string;
	} = $props();
</script>

<header
	class="flex h-13 shrink-0 items-center gap-4 border-b border-lb-rule bg-lb-surface px-4"
	data-testid="app-bar"
>
	<a
		href={resolve('/')}
		class="rounded-control text-lg font-extrabold tracking-[-0.01em] text-lb-ink"
		data-sveltekit-preload-data="false"
	>
		{shell.product}
	</a>
	{#if datasetId}
		<span
			class="max-w-48 min-w-8 shrink-0 truncate rounded-full border border-lb-edge px-3 py-1 font-mono text-sm text-lb-ink"
			title={datasetId}
		>
			{datasetId}
		</span>
		<nav aria-label="Dataset">
			<span
				class="border-b-2 border-lb-signal pb-1 text-base font-semibold text-lb-ink"
				aria-current="page"
			>
				Annotate
			</span>
		</nav>
	{/if}
	{#if userName}
		<p class="ml-auto hidden min-w-0 truncate text-sm text-lb-muted sm:block">
			{shell.signedInAs(userName)}
		</p>
	{/if}
</header>

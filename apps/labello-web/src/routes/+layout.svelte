<script lang="ts">
	import '../app.css';
	import favicon from '#lib/assets/favicon.svg';
	import { QueryClientProvider } from '@tanstack/svelte-query';
	import Shell from '#lib/components/shell/Shell.svelte';
	import { createQueryClient } from '#lib/query.js';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
	const queryClient = createQueryClient();
	// Replaced with `false` in production builds, which drops the import.
	const switcher = import.meta.env.DEV ? import('#lib/dev/ScenarioSwitcher.svelte') : undefined;
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>Labello</title>
</svelte:head>

<QueryClientProvider client={queryClient}>
	<Shell>{@render children()}</Shell>
</QueryClientProvider>

{#if switcher}
	{#await switcher then module}
		<module.default />
	{/await}
{/if}

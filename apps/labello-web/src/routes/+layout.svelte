<script lang="ts">
	import '../app.css';
	import favicon from '#lib/assets/favicon.svg';
	import { page } from '$app/state';
	import { QueryClientProvider } from '@tanstack/svelte-query';
	import ActionScope from '#lib/actions/ActionScope.svelte';
	import { Feedback, provideFeedback } from '#lib/feedback/feedback.svelte.js';
	import Shell from '#lib/components/shell/Shell.svelte';
	import { LiveRegions, Toaster } from '#lib/components/ui/toast/index.js';
	import { createQueryClient } from '#lib/query.js';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
	const queryClient = createQueryClient();
	const feedback = provideFeedback(new Feedback());
	// Replaced with `false` in production builds, which drops the import.
	const switcher = import.meta.env.DEV ? import('#lib/dev/ScenarioSwitcher.svelte') : undefined;
	// Development pages (the component gallery) render without the session shell.
	const bare = $derived(import.meta.env.DEV && !!page.route.id?.startsWith('/dev/'));
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>Labello</title>
</svelte:head>

<QueryClientProvider client={queryClient}>
	<ActionScope>
		{#if bare}
			{@render children()}
		{:else}
			<Shell {feedback}>{@render children()}</Shell>
		{/if}
		<LiveRegions {feedback} />
		<Toaster {feedback} />
	</ActionScope>
</QueryClientProvider>

{#if switcher && !bare}
	{#await switcher then module}
		<module.default />
	{/await}
{/if}

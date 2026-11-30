<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { page } from '$app/state';
	import { createQuery } from '@tanstack/svelte-query';
	import { createLabelloApi } from '#lib/api/client.js';
	import { loadSession, type Session } from '#lib/api/session.js';
	import { provideApi, provideWork } from '#lib/app-context.js';
	import { queryKeys } from '#lib/query.js';
	import { shell, work as workCopy } from '#lib/strings/en.js';
	import { BoxObjectsWork } from '#lib/work/box-objects.svelte.js';
	import { workflowFromRoute } from '#lib/work/route.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import OutcomeNotice from '#lib/components/work/OutcomeNotice.svelte';
	import CommandSearch from '#lib/components/actions/CommandSearch.svelte';
	import AppBar from './AppBar.svelte';
	import SignIn from './SignIn.svelte';

	let { children }: { children: Snippet } = $props();

	const session = createQuery(() => ({
		queryKey: queryKeys.session,
		queryFn: (): Promise<Session> => loadSession(),
		staleTime: 60_000
	}));

	const api = provideApi(
		createLabelloApi({
			csrfToken: () => (session.data?.kind === 'signedIn' ? session.data.csrfToken : undefined)
		})
	);
	const work = provideWork(new BoxObjectsWork(api));

	const signedIn = $derived(session.data?.kind === 'signedIn' ? session.data : undefined);
	const routeWorkflow = $derived(workflowFromRoute(page.route.id, page.params, page.url));

	// The one place the tab's route reaches the coordinator. Leaving a workflow,
	// switching to another or signing out deactivates it; nothing here claims.
	$effect(() => {
		const route = signedIn ? routeWorkflow : undefined;
		untrack(() => work.follow(route));
	});
</script>

<a
	href="#work-area"
	class="sr-only z-50 rounded-control bg-lb-signal px-4 py-2.5 font-semibold text-lb-signal-ink focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
>
	{shell.skipToWork}
</a>

<div class="flex min-h-dvh flex-col">
	<AppBar
		datasetId={signedIn ? page.params.datasetId : undefined}
		userName={signedIn?.displayName}
		search={!!signedIn}
	/>
	<main
		id="work-area"
		tabindex="-1"
		class="flex min-h-0 flex-1 flex-col"
		aria-label={shell.workArea}
	>
		{#if session.isPending}
			<!-- No skeleton animation: the ground stays still until the session is known. -->
		{:else if session.isError}
			<div class="p-6">
				<OutcomeNotice
					state="danger"
					urgent
					title={workCopy.unreachable.title}
					body={workCopy.unreachable.body}
				>
					{#snippet actions()}
						<Button onclick={() => session.refetch()}>{workCopy.retry}</Button>
					{/snippet}
				</OutcomeNotice>
			</div>
		{:else if !signedIn}
			<SignIn />
		{:else}
			{@render children()}
		{/if}
	</main>
</div>

{#if signedIn}<CommandSearch />{/if}

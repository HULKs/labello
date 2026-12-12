<script lang="ts" generics="Props extends Record<string, unknown>">
	import type { Component } from 'svelte';
	import { QueryClientProvider, type QueryClient } from '@tanstack/svelte-query';
	import { provideApi, provideShell, type ShellServices } from '#lib/app-context.js';
	import type { LabelloApi } from '#lib/api/client.js';
	import type { DatasetSummary } from '#lib/api/contract.js';
	import { createQueryClient } from '#lib/query.js';
	import { ActionRegistry, provideActions } from '#lib/actions/registry.svelte.js';
	import ActivityIndicator from '#lib/components/shell/ActivityIndicator.svelte';
	import { Feedback, provideFeedback } from '#lib/feedback/feedback.svelte.js';

	/**
	 * Mounts a feature component with the API, a query cache and the parts of
	 * the shell that feature screens read: the signed-in account and its
	 * dataset catalog, plus an action registry and feedback for screens that
	 * offer actions. Everything else on the shell is out of scope here.
	 */
	let {
		component,
		inner,
		api,
		userId,
		catalog,
		catalogState = 'success',
		client = createQueryClient(),
		canCreateDatasets = true,
		header = false
	}: {
		component: Component<Props>;
		inner: Props;
		api: LabelloApi;
		userId: string;
		catalog: DatasetSummary[];
		client?: QueryClient;
		canCreateDatasets?: boolean;
		catalogState?: ShellServices['catalogState'];
		/** Also mount the header's Activity, which keeps the shared job list current. */
		header?: boolean;
	} = $props();

	// svelte-ignore state_referenced_locally
	provideApi(api);
	provideShell({
		get session() {
			return { kind: 'signedIn', info: { account: { userId }, canCreateDatasets } };
		},
		get catalog() {
			return catalog;
		},
		get catalogState() {
			return catalogState;
		},
		refreshCatalog: () => {}
	} as unknown as ShellServices);
	provideActions(new ActionRegistry({ apple: false }));
	provideFeedback(new Feedback());
	const Inner = $derived(component);
</script>

<QueryClientProvider {client}>
	{#if header}<ActivityIndicator />{/if}
	<Inner {...inner} />
</QueryClientProvider>

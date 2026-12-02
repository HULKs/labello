<script lang="ts">
	import { page } from '$app/state';
	import { useWork } from '#lib/app-context.js';
	import BoxObjectsWorkspace from '#lib/components/work/BoxObjectsWorkspace.svelte';
	import StartWorkflow from '#lib/components/work/StartWorkflow.svelte';
	import { workflowFromRoute } from '#lib/work/route.js';

	// Opening this route never claims: the workspace asks for explicit intent, and
	// the shell tells the coordinator which workflow the route shows.
	const work = useWork();
	const selection = $derived(workflowFromRoute(page.route.id, page.params, page.url));
	const datasetId = $derived(page.params.datasetId ?? '');
</script>

<BoxObjectsWorkspace {work} {selection}>
	{#snippet chooser()}
		<StartWorkflow {datasetId} />
	{/snippet}
</BoxObjectsWorkspace>

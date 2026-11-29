<script lang="ts">
	import { page } from '$app/state';
	import { useWork } from '#lib/app-context.js';
	import BoxObjectsWorkspace from '#lib/components/work/BoxObjectsWorkspace.svelte';

	const work = useWork();
	const datasetId = $derived(page.params.datasetId ?? '');
	const taskId = $derived(page.url.searchParams.get('workflow') ?? '');

	// Entering the route is the intent to work. The coordinator dedupes re-entry and
	// leaves leases alone when the component goes away.
	$effect(() => {
		if (datasetId && taskId) work.open({ datasetId, taskId });
	});
</script>

<BoxObjectsWorkspace {work} {taskId} />

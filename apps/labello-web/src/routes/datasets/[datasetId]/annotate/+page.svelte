<script lang="ts">
	import { page } from '$app/state';
	import { useWork } from '#lib/app-context.js';
	import BoxObjectsWorkspace from '#lib/components/work/BoxObjectsWorkspace.svelte';
	import { workflowFromRoute } from '#lib/work/route.js';

	// Opening this route never claims: the workspace asks for explicit intent, and
	// the shell tells the coordinator which workflow the route shows.
	const work = useWork();
	const selection = $derived(workflowFromRoute(page.route.id, page.params, page.url));
</script>

<BoxObjectsWorkspace {work} {selection} />

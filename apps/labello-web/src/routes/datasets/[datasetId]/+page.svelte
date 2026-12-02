<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { useShell } from '#lib/app-context.js';
	import { homeDestination } from '#lib/navigation/access.js';
	import { destinationPath } from '#lib/navigation/paths.js';

	// Opening a dataset lands on the first screen the visitor's roles reach.
	// The shell has already checked that one exists.
	const shell = useShell();
	$effect(() => {
		const datasetId = page.params.datasetId ?? '';
		const dataset = shell.catalog?.find((entry) => entry.datasetId === datasetId);
		const home = dataset && homeDestination(dataset.roles);
		// destinationPath() resolves the route.
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		if (home) void goto(destinationPath(datasetId, home), { replace: true });
		else if (shell.catalog) void goto(resolve('/datasets'), { replace: true });
	});
</script>

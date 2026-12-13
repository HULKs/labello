<script lang="ts">
	import { goto } from '$app/navigation';
	import { adminSectionPath } from '#lib/navigation/paths.js';
	import { page } from '$app/state';

	// Admin opens on its first section.
	$effect(() => {
		const datasetId = page.params.datasetId ?? '';
		void goto(adminSectionPath(datasetId, 'overview'), { replace: true });
	});
</script>

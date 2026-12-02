<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';

	// Admin opens on its first section.
	$effect(() => {
		const datasetId = page.params.datasetId ?? '';
		void goto(
			resolve('/datasets/[datasetId]/admin/[section=adminSection]', {
				datasetId,
				section: 'overview'
			}),
			{ replace: true }
		);
	});
</script>

<script lang="ts">
	import { page } from '$app/state';
	import ImportRoute from '#lib/components/import/ImportRoute.svelte';
</script>

<ImportRoute jobId={page.params.jobId ?? ''} />

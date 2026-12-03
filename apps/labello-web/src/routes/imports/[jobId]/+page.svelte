<script lang="ts">
	import { page } from '$app/state';
	import ImportPanel from '#lib/components/import/ImportPanel.svelte';
</script>

{#key page.params.jobId}
	<ImportPanel jobId={page.params.jobId ?? ''} />
{/key}

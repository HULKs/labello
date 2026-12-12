<script lang="ts">
	import { page } from '$app/state';
	import InspectScreen from '#lib/components/inspect/InspectScreen.svelte';
</script>

{#key page.params.datasetId}
	<InspectScreen datasetId={page.params.datasetId ?? ''} />
{/key}

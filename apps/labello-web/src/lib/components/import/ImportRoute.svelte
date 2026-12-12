<script lang="ts">
	import { useShell } from '#lib/app-context.js';
	import ImportPanel from './ImportPanel.svelte';
	import NewDatasetScreen from './NewDatasetScreen.svelte';

	let { jobId }: { jobId?: string } = $props();
	const shell = useShell();
	const creator = $derived(
		shell.session?.kind === 'signedIn' && shell.session.info.canCreateDatasets
			? shell.session.info.account.userId
			: undefined
	);
</script>

{#if creator}
	{#key creator}
		{#if jobId === undefined}
			<NewDatasetScreen />
		{:else}
			{#key jobId}<ImportPanel {jobId} userId={creator} />{/key}
		{/if}
	{/key}
{/if}

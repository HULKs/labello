<script lang="ts">
	import SignIn from '#lib/components/shell/SignIn.svelte';
	import { useShell } from '#lib/app-context.js';

	// A signed-in visitor is sent on by the shell; render nothing meanwhile.
	const shell = useShell();
</script>

<svelte:head><title>Sign in · Labello</title></svelte:head>

{#if shell.session?.kind !== 'signedIn'}
	<SignIn />
{/if}

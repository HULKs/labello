<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { useShell } from '#lib/app-context.js';

	// The entry point opens the dataset list; signed-out visitors were already
	// sent to sign in by the shell.
	const shell = useShell();
	$effect(() => {
		if (shell.session?.kind === 'signedIn') void goto(resolve('/datasets'), { replace: true });
	});
</script>

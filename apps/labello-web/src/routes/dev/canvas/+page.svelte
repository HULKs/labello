<script lang="ts">
	// Replaced with `undefined` in production builds, which drops the harness.
	const harness = import.meta.env.DEV ? import('#lib/dev/canvas/CanvasHarness.svelte') : undefined;
</script>

{#if harness}
	{#await harness then module}
		<module.default />
	{/await}
{/if}

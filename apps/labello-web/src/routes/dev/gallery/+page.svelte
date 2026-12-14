<script lang="ts">
	// Replaced with `undefined` in production builds, which drops the gallery.
	const gallery = import.meta.env.DEV ? import('#lib/dev/gallery/Gallery.svelte') : undefined;
</script>

{#if gallery}
	{#await gallery then module}
		<module.default />
	{/await}
{/if}

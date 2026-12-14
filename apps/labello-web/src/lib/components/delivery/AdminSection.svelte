<script lang="ts">
	import type { Snippet } from 'svelte';

	/** The page frame of one admin section: its title, then its single panel. */
	let { title, children }: { title: string; children: Snippet } = $props();
</script>

<svelte:head><title>{title} · Labello</title></svelte:head>

<section
	class="mx-auto flex w-full max-w-[72rem] flex-col gap-6 px-4 py-10 sm:px-6"
	aria-labelledby="admin-section-title"
>
	<h1 id="admin-section-title" class="text-3xl font-extrabold tracking-[-0.02em]">{title}</h1>
	{@render children()}
</section>

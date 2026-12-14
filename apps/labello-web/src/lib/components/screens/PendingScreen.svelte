<script lang="ts">
	import { pending } from '#lib/strings/en.js';

	/** A routed, role-gated screen whose content arrives in a later package. */
	let { title }: { title: string } = $props();
</script>

<svelte:head><title>{title} · Labello</title></svelte:head>

<section
	class="mx-auto flex w-full max-w-[60ch] flex-col gap-3 px-4 py-12"
	aria-labelledby="pending-title"
>
	<h1 id="pending-title" class="text-2xl font-bold">{title}</h1>
	<p class="text-lb-muted">{pending.body(title)}</p>
</section>

<script lang="ts">
	import { Undo2 } from '@lucide/svelte';
	import { workspace } from '#lib/strings/en.js';

	/** Why work came back or what a reviewer said, with who and when. */
	let {
		heading,
		reasons
	}: { heading: string; reasons: { text: string; author: string; timestamp: string }[] } = $props();

	const id = $props.id();
</script>

<section aria-labelledby={id} class="flex flex-col gap-2">
	<h3 {id} class="flex items-center gap-2 text-sm font-semibold text-lb-ink">
		<Undo2 class="size-4 text-lb-muted" aria-hidden="true" />
		{heading}
	</h3>
	<ul class="flex flex-col gap-2">
		{#each reasons as reason, index (index)}
			<li class="border-l-2 border-lb-warning pl-3 text-sm">
				<p class="break-words whitespace-pre-line text-lb-ink">{reason.text}</p>
				<p class="text-xs text-lb-muted">
					{workspace.review.returned.by(
						reason.author,
						workspace.review.returned.at(reason.timestamp)
					)}
				</p>
			</li>
		{/each}
	</ul>
</section>

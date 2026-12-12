<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { WorkKind } from '#lib/api/contract.js';
	import { workspace as copy } from '#lib/strings/en.js';

	/** Shown in the canvas well while the route names no workflow: pick one to start. */
	let { kind, children }: { kind: WorkKind; children: Snippet } = $props();
	const text = $derived(kind === 'review' ? copy.choose.review : copy.choose.annotate);
</script>

<section
	class="mx-auto flex w-full max-w-[60ch] flex-col gap-6"
	aria-labelledby="choose-title"
	data-testid="workflow-chooser"
>
	<div class="flex flex-col gap-2">
		<h2 id="choose-title" class="text-xl font-bold">{text.title}</h2>
		<p class="text-lb-muted">{text.body}</p>
	</div>
	<div class="rounded-panel border border-lb-rule bg-lb-surface">
		{@render children()}
	</div>
</section>

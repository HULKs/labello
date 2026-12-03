<script lang="ts">
	import type { SchemaTask } from '#lib/api/dataset-schema.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Dialog } from '#lib/components/ui/dialog/index.js';
	import { tutorial as copy, ui } from '#lib/strings/en.js';

	/** The workflow's instructions over the work. A missing example never hides the others. */
	let {
		open = $bindable(false),
		datasetId,
		task
	}: { open?: boolean; datasetId: string; task: SchemaTask } = $props();

	const { title, exampleText, exampleImages } = $derived(task.instructions);
	const url = (index: number) =>
		`/api/datasets/${encodeURIComponent(datasetId)}/tasks/${encodeURIComponent(task.taskId)}/tutorial-images/${index}`;
	/** Examples that failed to load, by address: another workflow's start fresh. */
	let missing = $state<string[]>([]);
	let close = $state<HTMLElement | null>(null);
</script>

<Dialog bind:open title={title || copy.title(task.name)} initialFocus={() => close}>
	{#if exampleText}
		<p class="max-w-[60ch] wrap-anywhere whitespace-pre-line">{exampleText}</p>
	{:else if !exampleImages.length}
		<p class="text-lb-muted">{copy.empty}</p>
	{/if}
	{#if exampleImages.length}
		<ol class="flex flex-col gap-6">
			{#each exampleImages.keys() as index (url(index))}
				{@const label = copy.example(index + 1, exampleImages.length)}
				<li>
					<figure class="flex flex-col gap-1">
						{#if missing.includes(url(index))}
							<p class="bg-lb-sunken px-3 py-6 text-center text-sm text-lb-muted">
								{copy.unavailable}
							</p>
						{:else}
							<img
								src={url(index)}
								alt={label}
								class="max-h-[60dvh] w-full bg-lb-ground object-contain"
								onerror={() => (missing = [...missing, url(index)])}
							/>
						{/if}
						<figcaption class="text-sm text-lb-muted">{label}</figcaption>
					</figure>
				</li>
			{/each}
		</ol>
	{/if}
	{#snippet footer()}
		<Button bind:ref={close} onclick={() => (open = false)}>{ui.close}</Button>
	{/snippet}
</Dialog>

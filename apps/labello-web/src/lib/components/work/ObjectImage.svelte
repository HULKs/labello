<script lang="ts">
	import { untrack } from 'svelte';
	import { Fullscreen, ScanSearch } from '@lucide/svelte';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import { offerViewportActions } from '#lib/canvas/actions.svelte.js';
	import { ImageSource, type ImageFetch } from '#lib/canvas/image-source.svelte.js';
	import Viewport from '#lib/canvas/Viewport.svelte';
	import { ViewportController } from '#lib/canvas/viewport.svelte.js';
	import { canvas as copy } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';

	/**
	 * The claimed object's image in the shared viewport, view only: the Data
	 * Saver preview, navigation and an explicit original-detail load. The box
	 * projection carries no geometry yet, so no objects are drawn; the
	 * annotation workspace (package 32) adds the editor from the registry.
	 */
	let {
		datasetId,
		imageId,
		fetch,
		class: className
	}: { datasetId: string; imageId: string; fetch?: ImageFetch; class?: string } = $props();

	// svelte-ignore state_referenced_locally
	const source = new ImageSource({ fetch });
	const controller = new ViewportController();

	$effect(() => {
		const ref = { datasetId, imageId };
		untrack(() => void source.load(ref));
	});
	$effect(() => () => source.dispose());
	$effect(() => {
		const size = source.original;
		controller.setImage(size, size ? source.ref?.imageId : undefined);
	});

	offerViewportActions(controller, { source: () => source });

	const detailText = $derived(
		source.detail === 'loading'
			? copy.detail.loading
			: source.detail === 'loaded'
				? copy.detail.loaded
				: source.detail === 'tooLarge'
					? copy.detail.tooLarge
					: source.detail === 'failed'
						? copy.detail.failed
						: copy.quality.preview
	);
</script>

<div class={cn('flex min-h-0 flex-col', className)} data-testid="object-image">
	<Viewport
		{controller}
		picture={source.picture}
		phase={source.phase}
		label={copy.label}
		class="min-h-48 flex-1"
	>
		{#snippet status({ phase })}
			<div class="absolute inset-0 grid place-items-center p-6 text-center">
				{#if phase === 'failed'}
					<div class="flex flex-col items-center gap-3" role="alert">
						<p class="font-semibold text-lb-ink">{copy.unavailable}</p>
						<p class="text-sm text-lb-muted">{copy.unavailableBody}</p>
						<button
							type="button"
							class="pointer-events-auto min-h-11 rounded-control border border-lb-edge px-4 text-sm text-lb-ink hover:bg-lb-raised"
							onclick={() => source.retry()}
						>
							{copy.retry}
						</button>
					</div>
				{:else}
					<p class="text-lb-muted" role="status">{copy.loading}</p>
				{/if}
			</div>
		{/snippet}
	</Viewport>
	<div
		class="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-t border-lb-rule bg-lb-surface px-2"
		role="toolbar"
		aria-label={copy.viewTools}
	>
		<ActionButton id="fit" variant="quiet" iconOnly>
			{#snippet icon()}<Fullscreen aria-hidden="true" />{/snippet}
		</ActionButton>
		<ActionButton id="loadOriginalDetail" variant="quiet" iconOnly>
			{#snippet icon()}<ScanSearch aria-hidden="true" />{/snippet}
		</ActionButton>
		<p class="ml-auto px-2 text-sm text-lb-muted" role="status" data-testid="detail-status">
			{detailText}
		</p>
	</div>
</div>

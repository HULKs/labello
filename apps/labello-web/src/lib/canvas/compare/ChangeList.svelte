<script lang="ts">
	import { comparison as copy } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import type { ChangeEntry, ComparisonScene } from './scene.js';

	/**
	 * The change list (decision 06 REV-11): additions, edits, removals and
	 * disposition changes in the order the proposal makes them, each named and
	 * described in words. Show brings the object into view.
	 */
	let {
		scene,
		onShow,
		class: className
	}: {
		scene: ComparisonScene;
		onShow?: (change: ChangeEntry) => void;
		class?: string;
	} = $props();

	const id = $props.id();
</script>

<section
	class={cn('flex flex-col gap-2', className)}
	aria-labelledby="{id}-heading"
	data-testid="change-list"
>
	<h3
		id="{id}-heading"
		class="flex items-baseline justify-between gap-2 text-sm font-semibold text-lb-ink"
	>
		<span>{copy.changes}</span>
		<span class="text-xs font-normal text-lb-muted tabular-nums">{scene.changes.length}</span>
	</h3>
	{#if scene.changes.length}
		<ul class="flex flex-col">
			{#each scene.changes as change (change.key)}
				<li
					class="flex min-h-11 items-center gap-3 border-t border-lb-rule py-2 first:border-t-0"
					data-change-kind={change.kind}
					data-object-id={change.objectId}
				>
					<span class="w-20 shrink-0 text-xs font-semibold text-lb-muted">
						{copy.kinds[change.kind]}
					</span>
					<span class="flex min-w-0 flex-1 flex-col">
						<b class="truncate text-sm text-lb-ink">{change.name}</b>
						{#if change.words.detail}
							<span class="text-xs text-lb-muted">
								<span aria-hidden="true">{change.words.detail}</span>
								<span class="sr-only">{change.words.spoken}</span>
							</span>
						{/if}
					</span>
					{#if onShow && change.objectId}
						<button
							type="button"
							class="focus-visible:outline-lb-focus min-h-9 shrink-0 rounded-control px-3 text-sm font-semibold text-lb-ink outline-none hover:bg-lb-raised focus-visible:outline-2"
							aria-label={copy.showName(change.name)}
							onclick={() => onShow(change)}
						>
							{copy.show}
						</button>
					{/if}
				</li>
			{/each}
		</ul>
	{:else}
		<p class="text-sm text-lb-muted">{copy.noChanges}</p>
	{/if}
</section>

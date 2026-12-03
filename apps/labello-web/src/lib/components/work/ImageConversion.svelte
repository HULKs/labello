<script lang="ts">
	import type { AnnotationEditor } from '#lib/api/contract.js';
	import { SvelteMap } from 'svelte/reactivity';
	import { Button } from '#lib/components/ui/button/index.js';
	import { comparison, formatUtc } from '#lib/strings/en.js';
	let {
		image,
		selectable = false,
		selected,
		onselect
	}: {
		image: NonNullable<AnnotationEditor['conversion']>;
		selectable?: boolean;
		selected?: string;
		onselect: (id: string) => void;
	} = $props();
	const annotated = $derived(
		image.guides.filter((g) => g.disposition.status.kind === 'annotated').length
	);
	const excluded = $derived(
		image.guides.filter((g) => g.disposition.status.kind === 'excluded').length
	);
	const receipts = $derived.by(() => {
		const indexed = new SvelteMap<string, typeof image.companionReviews>();
		for (const receipt of image.companionReviews) {
			const key = JSON.stringify([receipt.annotationId, receipt.version]);
			const list = indexed.get(key) ?? [];
			list.push(receipt);
			indexed.set(key, list);
		}
		return indexed;
	});
</script>

<section class="flex flex-col gap-2 px-4 text-sm" aria-label="Image conversion">
	<h3 class="font-semibold">Image conversion</h3>
	<p>{annotated + excluded} of {image.guides.length} guides resolved</p>
	<p class="text-lb-muted">
		{annotated} posed · {excluded} excluded · {image.guides.length - annotated - excluded} pending
	</p>
	<p>Overview {image.overviewConfirmed ? 'confirmed' : 'unconfirmed'}</p>
	<ul>
		{#each image.guides as guide, index (guide.disposition.objectGroupId)}
			{@const status = guide.disposition.status}
			<li class="border-t border-lb-rule py-1">
				Source box {index + 1} · {status.kind === 'excluded'
					? comparison.disposition.exclude(comparison.disposition.reasons[status.reason])
					: comparison.disposition[status.kind]}
				{#if selectable && status.kind === 'excluded' && !guide.deleted && !guide.requiresReconciliation}
					<Button
						variant="quiet"
						aria-pressed={selected === guide.outputId}
						onclick={() => onselect(guide.outputId)}
					>
						Pose source box {index + 1}
					</Button>
				{/if}
			</li>{/each}
	</ul>
	<p>{image.discoveries.length} {image.discoveries.length === 1 ? 'discovery' : 'discoveries'}</p>
	{#each image.discoveries as discovery (discovery.annotationId)}
		<div class="border-t border-lb-rule py-2 break-words">
			<p>Pose <code>{discovery.annotationId}</code> · version {discovery.version}</p>
			<p>Companion box · {discovery.companion}</p>
			{#if discovery.boxAnnotationId}<p>
					<code>{discovery.boxAnnotationId}</code>{#if discovery.boxVersion != null}
						· version {discovery.boxVersion}{/if}
				</p>{/if}
			{#if discovery.derivedFromVersion != null}<p>
					Derived from pose version {discovery.derivedFromVersion}
				</p>{/if}
			{#if discovery.boxAnnotationId && discovery.boxVersion != null}
				{#each receipts.get(JSON.stringify( [discovery.boxAnnotationId, discovery.boxVersion] )) ?? [] as receipt, index (index)}
					<p>
						{receipt.decision} by {receipt.reviewerUserId} · {receipt.pass === 'legacyWholeImage'
							? 'whole image'
							: receipt.pass} · {formatUtc(receipt.timestamp)}
					</p>
				{:else}<p>No review recorded for this box version</p>{/each}
			{/if}
		</div>{/each}
</section>

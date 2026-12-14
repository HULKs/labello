<script lang="ts">
	import type { AnnotationEditor } from '#lib/api/contract.js';
	import { Dialog } from '#lib/components/ui/dialog/index.js';
	import OfferedActionButton from '#lib/components/actions/OfferedActionButton.svelte';
	import type { WorkCoordinator, DisplayedItem } from '#lib/work/coordinator.svelte.js';
	import { reconcile, revisit } from '#lib/work/display-context.js';
	import { SvelteMap } from 'svelte/reactivity';
	import { Button } from '#lib/components/ui/button/index.js';
	import { comparison, formatUtc } from '#lib/strings/en.js';
	let {
		image,
		selectable = false,
		selected,
		onselect,
		commands
	}: {
		image: NonNullable<AnnotationEditor['conversion']>;
		selectable?: boolean;
		selected?: string;
		onselect: (id: string) => void;
		commands?: {
			work: Pick<WorkCoordinator, 'decide'>;
			seen: DisplayedItem;
			revisit: boolean;
			reconcile: boolean;
		};
	} = $props();
	let selectedGroup = $state('');
	type Discovery = NonNullable<AnnotationEditor['conversion']>['discoveries'][number];
	let replacing = $state.raw<Discovery>();
	let dialog = $state(false);
	let cancel = $state<HTMLElement | null>(null);
	let opener = $state<HTMLElement | null>(null);
	const work = $derived(commands?.work);
	const chosenGuide = $derived(
		image.guides.find((g) => g.disposition.objectGroupId === selectedGroup)
	);
	const chosenRevisit = $derived(chosenGuide && revisit(chosenGuide));
	const companion = $derived(
		image.discoveries.find((row) => row.annotationId === replacing?.annotationId)
	);
	const exact = $derived.by(() => {
		if (!commands?.reconcile || !replacing || !companion) return;
		if (
			companion.version !== replacing.version ||
			companion.boxAnnotationId !== replacing.boxAnnotationId ||
			companion.boxVersion !== replacing.boxVersion ||
			companion.companion !== replacing.companion
		)
			return;
		return reconcile(companion);
	});
	// An invalidated offer must be opened again, even if the same box returns later.
	$effect(() => {
		if (dialog && !exact) dialog = false;
	});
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
				{#if commands?.revisit && revisit(guide)}
					<label class="flex min-h-11 items-center gap-2">
						<input
							type="radio"
							name="revisit-guide"
							value={guide.disposition.objectGroupId}
							bind:group={selectedGroup}
						/>Select source box {index + 1}
					</label>
				{/if}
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
	{#if commands?.revisit && chosenRevisit}
		<OfferedActionButton
			id="revisitGuide"
			class="self-start"
			label={`Revisit source box ${image.guides.indexOf(chosenGuide!) + 1}`}
			run={() => work && work.decide(commands.seen, chosenRevisit)}
		/>
	{/if}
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
			{#if commands?.reconcile && reconcile(discovery)}
				<Button
					variant="secondary"
					onclick={(event: MouseEvent) => {
						opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
						replacing = { ...discovery };
						dialog = true;
					}}
				>
					{discovery.companion === 'independent'
						? 'Replace companion box…'
						: 'Restore companion box…'}
				</Button>
			{/if}
		</div>{/each}
</section>

{#if work && commands?.reconcile && companion && exact}
	<Dialog
		bind:open={dialog}
		class="wrap-anywhere"
		title={companion.companion === 'independent'
			? 'Replace the companion box?'
			: 'Restore the companion box?'}
		description={`Derive a box from pose ${companion.annotationId} version ${companion.version}. ${companion.boxAnnotationId ? `This supersedes box ${companion.boxAnnotationId} version ${companion.boxVersion}. Its previous versions stay in history.` : 'This creates a linked companion box.'}`}
		initialFocus={() => cancel}
		returnFocus={() => opener}
	>
		{#snippet footer()}
			<Button bind:ref={cancel} onclick={() => (dialog = false)}>Cancel</Button>
			{#if dialog}
				<OfferedActionButton
					id="reconcileCompanion"
					variant="dangerFilled"
					label={companion.companion === 'independent' ? 'Replace box' : 'Restore box'}
					enabled={() => !!exact && dialog}
					run={() => {
						work.decide(commands!.seen, exact!);
						dialog = false;
					}}
				/>
			{/if}
		{/snippet}
	</Dialog>
{/if}

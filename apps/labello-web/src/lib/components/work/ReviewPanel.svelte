<script lang="ts">
	import { UserCheck } from '@lucide/svelte';
	import type { ReviewWorkspace } from '#lib/api/contract.js';
	import ChangeList from '#lib/canvas/compare/ChangeList.svelte';
	import type { ChangeEntry, ComparisonScene } from '#lib/canvas/compare/scene.js';
	import { Field } from '#lib/components/ui/field/index.js';
	import { workspace } from '#lib/strings/en.js';
	import ReasonList from './ReasonList.svelte';
	import { commentLimit, utf8Length } from '#lib/work/review.js';

	/**
	 * What a reviewer needs beside the image (package 33): the self-review
	 * exception, the decision that stays in force, why Inspect returned the
	 * image, the comment sent with a correction, and the change list. The
	 * comment is part of the draft, so it is saved and recovered with it.
	 */
	let {
		review,
		scene,
		comment,
		correcting,
		editable,
		oncomment,
		onshow
	}: {
		review: ReviewWorkspace;
		scene: ComparisonScene | undefined;
		comment: string;
		/** The draft changes something, so a comment can go with it. */
		correcting: boolean;
		editable: boolean;
		oncomment: (comment: string | null) => void;
		onshow: (change: ChangeEntry) => void;
	} = $props();

	const copy = workspace.review;
	const used = $derived(utf8Length(comment));
	const tooLong = $derived(used > commentLimit);
</script>

<div class="flex flex-col gap-4 px-4" data-testid="review-panel">
	{#if review.selfReviewException}
		<div class="flex gap-3 rounded-control border border-lb-rule bg-lb-raised p-3" role="note">
			<UserCheck class="mt-0.5 size-4 shrink-0 text-lb-muted" aria-hidden="true" />
			<div class="flex flex-col gap-1 text-sm">
				<p class="font-semibold text-lb-ink">{copy.selfReview.title}</p>
				<p class="text-lb-muted">{copy.selfReview.body}</p>
			</div>
		</div>
	{/if}
	{#if review.effectiveDecision}
		<p class="text-sm text-lb-muted" role="note" data-testid="effective-decision">
			{copy.effective[review.effectiveDecision]}
		</p>
	{/if}
	{#if review.returnReasons.length}
		<ReasonList
			heading={copy.returned.heading}
			reasons={review.returnReasons.map((entry) => ({
				text: entry.reason,
				author: entry.actorUserId,
				timestamp: entry.timestamp
			}))}
		/>
	{/if}

	<Field
		label={copy.comment.label}
		help={correcting
			? `${copy.comment.help} ${copy.comment.bytes(used, commentLimit)}`
			: copy.comment.idle}
		error={tooLong ? copy.comment.tooLong(commentLimit) : undefined}
	>
		{#snippet control(attributes)}
			<textarea
				{...attributes}
				class="min-h-20 w-full rounded-control border border-input bg-lb-sunken p-3 text-base text-lb-ink placeholder:text-lb-faint disabled:text-lb-faint aria-invalid:border-2 aria-invalid:border-lb-danger"
				disabled={!editable || !correcting}
				value={comment}
				oninput={(event) => oncomment(event.currentTarget.value || null)}></textarea>
		{/snippet}
	</Field>

	{#if scene}
		<ChangeList {scene} onShow={onshow} />
	{/if}
</div>

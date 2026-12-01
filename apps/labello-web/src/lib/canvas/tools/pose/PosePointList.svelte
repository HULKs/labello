<script lang="ts">
	import { Segmented } from '#lib/components/ui/segmented/index.js';
	import ClassGlyph from '#lib/components/ui/class-chip/ClassGlyph.svelte';
	import type { RendererPalette } from '#lib/design/palette.js';
	import { pose as copy } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import type { Size } from '../../geometry.js';
	import type { PoseEditor } from './editor.svelte.js';
	import type { SlotState } from './model.js';
	import { canAnswer, poseProgress } from './template.js';

	/**
	 * The named point list (decision 05, SKL-16/19 and D10): every slot of the
	 * selected pose, or of the pose about to start, in template order. Any
	 * point can be chosen and answered in any order without a pointer. The
	 * active point opens its answers: Visible, Occluded and Not present, as the
	 * pinned template allows, and Clear answer to leave it open again.
	 */
	let {
		editor,
		image,
		palette,
		class: className
	}: { editor: PoseEditor; image: Size; palette?: RendererPalette; class?: string } = $props();

	$effect(() => {
		editor.image = image;
	});

	const id = $props.id();
	const selected = $derived(editor.selected);
	const template = $derived(editor.activeTemplate);
	const slots = $derived(editor.activeSlots);
	const progress = $derived(template ? poseProgress(template, slots) : undefined);
	const entry = $derived(palette?.byId.get(selected?.classId ?? editor.classId));
	const heading = $derived(selected ? editor.name(selected) : copy.newPose);

	type Answer = Exclude<SlotState, 'unanswered'>;
	const answers: readonly Answer[] = ['positioned', 'occluded', 'absent'];

	function stateText(index: number, state: SlotState): string {
		if (state === 'unanswered' && index === editor.activeSlot && editor.canEdit)
			return editor.placeOccluded ? copy.placingOccluded : copy.placingNext;
		return copy.stateNames[state];
	}

	function choose(index: number, answer: Answer) {
		if (answer === 'positioned') editor.place(index);
		else if (answer === 'occluded') editor.occlude(index);
		else editor.answer(index, { state: 'absent' });
	}
</script>

{#if template && (selected || editor.creating)}
	<section
		class={cn('flex flex-col gap-4', className)}
		aria-labelledby="{id}-heading"
		data-testid="point-list"
	>
		<div class="flex flex-col gap-2">
			<h3 id="{id}-heading" class="flex items-center gap-2 text-base font-bold text-lb-ink">
				{#if entry}
					<ClassGlyph
						shape={entry.glyph}
						color={entry.color}
						hollow={selected?.role === 'suggested'}
					/>
				{/if}
				<span>{heading}</span>
			</h3>
			{#if selected?.link}
				<p class="text-sm text-lb-muted" data-testid="pose-link">
					{copy.links[selected.link.kind](selected.link.label)}
				</p>
			{/if}
			{#if progress}
				<div class="flex flex-col gap-1.5">
					<span id="{id}-progress" class="text-sm text-lb-ink">
						{copy.answered(progress.answered, progress.total)}
					</span>
					<div
						role="meter"
						aria-labelledby="{id}-progress"
						aria-valuemin="0"
						aria-valuemax={progress.total}
						aria-valuenow={progress.answered}
						class="h-1 overflow-hidden rounded-pill bg-lb-sunken"
					>
						<div
							class="h-full bg-lb-ink"
							style:width="{progress.total ? (progress.answered / progress.total) * 100 : 0}%"
						></div>
					</div>
				</div>
			{/if}
		</div>

		<div class="flex flex-col gap-2">
			<div class="flex items-baseline justify-between gap-2">
				<h4 id="{id}-points" class="text-sm font-semibold text-lb-ink">{copy.points}</h4>
				<span class="text-xs text-lb-muted">{copy.anyOrder}</span>
			</div>
			<ol class="flex flex-col" aria-labelledby="{id}-points">
				{#each template.slots as spec, index (spec.id)}
					{@const slot = slots[index] ?? { state: 'unanswered' as const }}
					{@const active = index === editor.activeSlot}
					{@const color = entry?.color ?? '#efeaf3'}
					<li
						aria-current={active ? 'true' : undefined}
						class="border-l-2 {active ? 'border-lb-signal bg-lb-raised' : 'border-transparent'}"
						data-slot-index={index}
						data-slot-state={slot.state}
					>
						<button
							type="button"
							class="focus-visible:outline-lb-focus flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left outline-none hover:bg-lb-raised focus-visible:outline-2 focus-visible:-outline-offset-2"
							aria-expanded={active}
							aria-controls={active ? `${id}-answers` : undefined}
							onclick={() => editor.selectSlot(index)}
						>
							<svg class="size-3 shrink-0" viewBox="0 0 12 12" aria-hidden="true">
								{#if slot.state === 'positioned'}
									<circle
										cx="6"
										cy="6"
										r="4.2"
										fill={color}
										stroke="#000"
										stroke-width="1.4"
										paint-order="stroke"
									/>
								{:else if slot.state === 'occluded'}
									<path
										d="M6,1.2L10.8,6L6,10.8L1.2,6Z"
										fill="none"
										stroke={color}
										stroke-width="1.8"
									/>
								{:else if slot.state === 'absent'}
									<path
										d="M2,6H10"
										stroke="currentColor"
										stroke-width="1.8"
										class="text-lb-muted"
									/>
								{:else}
									<circle
										cx="6"
										cy="6"
										r="4.2"
										fill="none"
										stroke="currentColor"
										stroke-width="1.4"
										stroke-dasharray="1.6 1.6"
										class="text-lb-muted"
									/>
								{/if}
							</svg>
							<span class="min-w-0 flex-1 truncate text-sm font-semibold text-lb-ink">
								{spec.label}
								{#if !spec.required}<small class="ml-1 text-xs font-normal text-lb-muted">
										{copy.optional}
									</small>{/if}
							</span>
							<span
								class="shrink-0 text-xs {slot.state === 'unanswered'
									? 'text-lb-muted'
									: 'text-lb-ink'}"
							>
								{stateText(index, slot.state)}
							</span>
						</button>
						{#if active && editor.canEdit}
							<div id="{id}-answers" class="flex flex-col gap-2 px-3 pb-3">
								{#if slot.state === 'unanswered'}
									<p class="text-xs text-lb-muted">{copy.placeHelp}</p>
								{/if}
								<Segmented
									label={copy.answerGroup(spec.label)}
									hideLabel
									options={answers.map((answer) => ({
										value: answer,
										label: copy.stateNames[answer],
										disabled: !canAnswer(template, index, answer)
									}))}
									value={(slot.state === 'unanswered' ? '' : slot.state) as Answer}
									onValueChange={(answer: Answer) => choose(index, answer)}
								/>
								{#if spec.required && template.allowAbsent}
									<p class="text-xs text-lb-muted">{copy.requiredReason}</p>
								{/if}
								{#if slot.state !== 'unanswered'}
									<button
										type="button"
										class="focus-visible:outline-lb-focus self-start rounded-control px-2 py-1.5 text-sm font-semibold text-lb-ink underline-offset-4 outline-none hover:underline focus-visible:outline-2"
										onclick={() => editor.clearSlot(index)}
									>
										{copy.clear}
									</button>
								{/if}
							</div>
						{/if}
					</li>
				{/each}
			</ol>
			<p class="text-xs text-lb-muted">{copy.help}</p>
		</div>
	</section>
{:else if selected && !template}
	<p class={cn('text-sm text-lb-muted', className)}>{copy.templateUnavailable}</p>
{/if}

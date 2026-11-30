<script lang="ts">
	import { Field, PixelInput } from '#lib/components/ui/field/index.js';
	import { canvas as copy } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import { clampRect, type Rect, type Size } from '../../geometry.js';
	import type { BoxEditor } from './editor.svelte.js';
	import { isEditable } from './model.js';

	/**
	 * Labelled x, y, width and height of the selected box in original pixels
	 * (decision 04, CNV-06/13/32). Typing or arrow steps edit the draft; a run
	 * of changes to one box undoes as one step.
	 */
	let {
		editor,
		image,
		class: className
	}: { editor: BoxEditor; image: Size; class?: string } = $props();

	const selected = $derived(editor.selected);
	const rect = $derived(selected ? editor.rectOf(selected) : undefined);
	const disabled = $derived(!selected || !isEditable(selected) || editor.readOnly);
	const keys = ['x', 'y', 'width', 'height'] as const;

	function bounds(key: (typeof keys)[number], current: Rect): { min: number; max: number } {
		switch (key) {
			case 'x':
				return { min: 0, max: Math.floor(image.width - current.width) };
			case 'y':
				return { min: 0, max: Math.floor(image.height - current.height) };
			case 'width':
				return { min: 1, max: Math.floor(image.width - current.x) };
			case 'height':
				return { min: 1, max: Math.floor(image.height - current.y) };
		}
	}

	function change(key: (typeof keys)[number], value: number) {
		if (!selected || !rect) return;
		editor.setRect(selected.id, clampRect({ ...rect, [key]: value }, image), image);
	}
</script>

{#if selected && rect}
	<fieldset class={cn('flex min-w-0 flex-col gap-3', className)} data-testid="geometry-fields">
		<legend class="pb-2 text-sm font-semibold text-lb-ink">
			{copy.fields.legend(editor.name(selected))}
		</legend>
		<div class="grid grid-cols-2 gap-3">
			{#each keys as key (key)}
				{@const range = bounds(key, rect)}
				<Field label={copy.fields[key]}>
					{#snippet control(attrs)}
						<PixelInput
							{...attrs}
							value={Math.round(rect[key])}
							min={range.min}
							max={Math.max(range.min, range.max)}
							disabled={disabled || undefined}
							onValueChange={(value: number) => change(key, value)}
						/>
					{/snippet}
				</Field>
			{/each}
		</div>
	</fieldset>
{:else}
	<p class={cn('text-sm text-lb-muted', className)}>{copy.fields.none}</p>
{/if}

<script lang="ts">
	import ClassGlyph from '#lib/components/ui/class-chip/ClassGlyph.svelte';
	import { canvas as copy } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import type { InspectorProps } from '../../editors/module.js';
	import { pixelSize } from '../../geometry.js';
	import type { BoxEditor } from './editor.svelte.js';
	import { isEditable } from './model.js';

	let { editor, palette, class: className }: InspectorProps<BoxEditor> = $props();

	const selected = $derived(editor.selected);
	const entry = $derived(selected && palette?.byId.get(selected.classId));
</script>

{#if selected}
	{@const size = pixelSize(editor.rectOf(selected))}
	<div class={cn('flex flex-col gap-2', className)}>
		<h3 class="flex items-center gap-2 text-base font-bold text-lb-ink">
			{#if entry}
				<ClassGlyph
					shape={entry.glyph}
					color={entry.color}
					hollow={selected.role === 'suggested'}
				/>
			{/if}
			<span>{editor.name(selected)}</span>
		</h3>
		{#if !editor.pendingBoxes.includes(selected.id)}
			<p class="text-sm text-lb-ink tabular-nums">{copy.spokenSize(size.width, size.height)}</p>
			{#if !editor.readOnly && isEditable(selected)}
				<p class="text-xs text-lb-muted">{copy.keysEditable}</p>
			{/if}
		{/if}
	</div>
{/if}

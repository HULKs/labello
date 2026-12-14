<script lang="ts">
	import ClassGlyph from '#lib/components/ui/class-chip/ClassGlyph.svelte';
	import type { RendererPalette } from '#lib/design/palette.js';
	import { canvas as copy } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';
	import { pixelSize } from '../../geometry.js';
	import type { BoxEditor } from './editor.svelte.js';
	import { isEditable, selectableObjects, type BoxObject } from './model.js';

	/**
	 * The accessible object list (decision 15, Accessibility): one option per
	 * selectable object, in draft order, kept in step with the canvas. Focus
	 * moving through the list draws the canvas's dotted focus ring; Enter,
	 * Space or a click selects. Arrow keys belong to the list while it has
	 * focus, so they never reach object navigation or move a box.
	 */
	let {
		editor,
		palette,
		class: className
	}: { editor: BoxEditor; palette: RendererPalette; class?: string } = $props();

	const id = $props.id();
	const objects = $derived(selectableObjects(editor.draft));
	let list = $state<HTMLUListElement>();
	let focusIndex = $state(0);
	const current = $derived(
		Math.max(
			0,
			objects.findIndex((object) => object.id === editor.selectedId)
		)
	);

	function detail(object: BoxObject): { state: string; size: string } {
		const size = pixelSize(editor.rectOf(object));
		const editing = object.id === editor.selectedId && isEditable(object) && !editor.readOnly;
		return {
			state: editing ? copy.editingState : copy.roles[object.role],
			size: copy.size(size.width, size.height)
		};
	}

	function focusOption(index: number) {
		focusIndex = index;
		const option = list?.querySelectorAll<HTMLElement>('[role="option"]')[index];
		option?.focus();
		editor.focusedId = objects[index]?.id;
	}

	function onkeydown(event: KeyboardEvent) {
		if (!objects.length) return;
		const last = objects.length - 1;
		const at = focusIndex;
		let next: number | undefined;
		if (event.key === 'ArrowDown') next = Math.min(last, at + 1);
		else if (event.key === 'ArrowUp') next = Math.max(0, at - 1);
		else if (event.key === 'Home') next = 0;
		else if (event.key === 'End') next = last;
		else if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			editor.select(objects[at]?.id);
			return;
		}
		if (next === undefined) return;
		event.preventDefault();
		focusOption(next);
	}
</script>

{#if objects.length}
	<ul
		bind:this={list}
		role="listbox"
		aria-label={copy.objectList}
		class={cn('flex flex-col', className)}
		data-testid="object-list"
		{onkeydown}
		onfocusout={(event) => {
			if (!list?.contains(event.relatedTarget as Node | null)) editor.focusedId = undefined;
		}}
	>
		{#each objects as object, index (object.id)}
			{@const entry = palette.byId.get(object.classId)}
			{@const selected = object.id === editor.selectedId}
			{@const line = detail(object)}
			<!-- The listbox handles the keys (arrows, Home, End, Enter, Space) for all options. -->
			<!-- svelte-ignore a11y_click_events_have_key_events -->
			<li
				id="{id}-{index}"
				role="option"
				aria-selected={selected}
				tabindex={index === (editor.selectedId ? current : Math.min(focusIndex, objects.length - 1))
					? 0
					: -1}
				class="focus-visible:outline-lb-focus flex min-h-11 cursor-pointer items-center gap-3 px-4 py-2 outline-none hover:bg-lb-raised focus-visible:outline-2 focus-visible:-outline-offset-2 aria-selected:bg-lb-raised"
				data-object-id={object.id}
				onclick={() => {
					focusIndex = index;
					editor.select(object.id);
				}}
				onfocus={() => {
					focusIndex = index;
					editor.focusedId = object.id;
				}}
			>
				<span
					class="w-5 text-right font-mono text-sm text-lb-muted tabular-nums"
					aria-hidden="true"
				>
					{index + 1}
				</span>
				<ClassGlyph
					shape={entry?.glyph ?? 'circle'}
					color={entry?.color ?? '#efeaf3'}
					hollow={object.role === 'suggested'}
				/>
				<span class="flex min-w-0 flex-col">
					<span class="truncate text-sm font-semibold text-lb-ink">{editor.name(object)}</span>
					<span class="truncate text-xs text-lb-muted">
						{line.state}, <span class="font-mono tabular-nums">{line.size}</span>
					</span>
				</span>
				{#if selected}
					<span
						class="ml-auto size-2 shrink-0 rounded-pill bg-lb-ink"
						aria-hidden="true"
						data-selected-mark
					></span>
				{/if}
			</li>
		{/each}
	</ul>
{:else}
	<p class={cn('px-4 py-3 text-sm text-lb-muted', className)}>{copy.noObjects}</p>
{/if}

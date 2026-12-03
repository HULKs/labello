<script lang="ts">
	import { BoxEditor } from '#lib/canvas/tools/box/editor.svelte.js';
	import type { Snippet } from 'svelte';
	import type { AnnotationEditor, ObjectSource } from '#lib/api/contract.js';
	import type { RegisteredEditor } from '#lib/canvas/editors/module.js';
	import type { Size } from '#lib/canvas/geometry.js';
	import type { EditingTool } from '#lib/canvas/types.js';
	import { Field, Select } from '#lib/components/ui/field/index.js';
	import type { RendererPalette } from '#lib/design/palette.js';
	import { workspace as copy } from '#lib/strings/en.js';
	import { cn } from '#lib/utils.js';

	/**
	 * The Inspector: what the Objects pass is about, the kind's exact fields
	 * (box position, named points), the object list mirrored with the canvas,
	 * the class for new objects and view switches. The module supplies the
	 * kind-specific parts; nothing here names a kind.
	 */
	let {
		module,
		editor,
		image,
		palette,
		source,
		confidence,
		companions = [],
		moved = false,
		classIds,
		newClass = $bindable(),
		canCreate,
		notices,
		footer,
		class: className
	}: {
		module: RegisteredEditor;
		editor: EditingTool | undefined;
		image: Size | undefined;
		palette: RendererPalette;
		source: ObjectSource | null | undefined;
		/** The object differs from the prediction it came from. */
		moved?: boolean;
		confidence?: number;
		companions?: AnnotationEditor['companionGuides'];
		classIds: readonly string[];
		newClass: string | undefined;
		canCreate: boolean;
		notices?: Snippet;
		footer?: Snippet;
		class?: string;
	} = $props();

	const Inspector = $derived(module.Inspector);
	const ObjectList = $derived(module.ObjectList);
	const sourceLine = $derived(
		!source
			? undefined
			: source.kind === 'prelabel'
				? moved
					? copy.source.prelabelMoved
					: copy.source.prelabel
				: source.kind === 'migration'
					? copy.source.migration
					: copy.source.annotation
	);
	const classOptions = $derived(
		classIds.map((id) => ({ value: id, label: palette.byId.get(id)?.name ?? id }))
	);
</script>

<div class={cn('flex flex-col gap-4 py-4', className)} data-testid="work-inspector">
	{#if sourceLine}
		<p class="px-4 text-sm text-lb-muted" data-testid="object-source">
			{sourceLine}{#if confidence !== undefined}
				· {new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 2 }).format(
					confidence
				)} confidence{/if}
		</p>
	{/if}
	{#each companions as companion (companion.boxAnnotationId)}
		<p class="px-4 text-sm text-lb-muted">
			Source pose <code>{companion.skeletonAnnotationId}</code> · version {companion.skeletonVersion}
			<br />Box <code>{companion.boxAnnotationId}</code> · version {companion.boxVersion}
		</p>
	{/each}
	{#if companions.length && editor instanceof BoxEditor && editor.redrawBox}
		<p class="px-4 text-sm text-lb-muted">
			Drag from blank image space to redraw this box around its source points, or edit its position
			and size below.
		</p>
	{/if}
	{@render notices?.()}
	{#if editor && image && Inspector}
		<Inspector {editor} {image} {palette} class="px-4" />
	{/if}
	{#if canCreate && classOptions.length > 1}
		<div class="px-4">
			<Field label={copy.newClass}>
				{#snippet control(attrs)}
					<Select {...attrs} bind:value={newClass}>
						{#each classOptions as option (option.value)}
							<option value={option.value}>{option.label}</option>
						{/each}
					</Select>
				{/snippet}
			</Field>
		</div>
	{/if}
	{#if editor}
		<ObjectList {editor} {palette} />
	{/if}
	{@render footer?.()}
</div>

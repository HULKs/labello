<script lang="ts">
	import { classInk, glyphPaths, halo, type RendererPalette } from '#lib/design/palette.js';
	import { canvas as copy } from '#lib/strings/en.js';
	import { handlePoint, handles, pixelSize, type Rect } from '../../geometry.js';
	import { rectToScreen } from '../../transform.js';
	import type { ToolFrame } from '../../types.js';
	import type { BoxEditor } from './editor.svelte.js';
	import { isEditable, isSelectable, type BoxObject } from './model.js';
	import { dashedOutlinePath } from './outline.js';

	/**
	 * The box renderer (design-system.md, Canvas rendering). Strokes, halos,
	 * handles and tags are in screen pixels at every zoom and device pixel
	 * ratio; geometry is in original pixels through the one transform. State
	 * changes the stroke form, never the class colour, and nothing here is
	 * lilac, dimmed, glowing or shadowed.
	 */
	let {
		editor,
		frame,
		palette,
		showSuppressed = false
	}: {
		editor: BoxEditor;
		frame: ToolFrame;
		palette: RendererPalette;
		showSuppressed?: boolean;
	} = $props();

	const strokes = $derived(palette.strokes);
	const t = $derived(frame.transform);
	const matrix = $derived(`matrix(${t.scale} 0 0 ${t.scale} ${t.offsetX} ${t.offsetY})`);
	const glyphScale = 10 / 14;

	function colorOf(object: { classId: string; role?: BoxObject['role'] }): string {
		if (object.role === 'guide') return strokes.guide.color;
		if (object.role === 'suppressed') return strokes.suppressed.color;
		return palette.byId.get(object.classId)?.color ?? strokes.guide.color;
	}

	function glyphOf(classId: string) {
		return glyphPaths[palette.byId.get(classId)?.glyph ?? 'circle'];
	}

	const selectedId = $derived(editor.selectedId);
	const visible = $derived(
		editor.draft.objects.filter(
			(object) =>
				object.id !== selectedId &&
				!editor.pendingBoxes.includes(object.id) &&
				(object.role !== 'suppressed' || showSuppressed)
		)
	);
	/** Solid marks share one image-space group: panning changes one attribute, not one per box. */
	const solid = $derived(visible.filter((object) => object.role !== 'suggested'));
	const suggestions = $derived(visible.filter((object) => object.role === 'suggested'));
	const active = $derived(
		editor.selected && !editor.pendingBoxes.includes(editor.selected.id)
			? editor.selected
			: undefined
	);
	const activeRect = $derived(active ? rectToScreen(editor.rectOf(active), t) : undefined);
	const focused = $derived(
		editor.focusedId && editor.focusedId !== selectedId
			? editor.draft.objects.find((object) => object.id === editor.focusedId)
			: undefined
	);
	const gesture = $derived(editor.gesture);
	const draftRect = $derived(
		gesture?.kind === 'create' ? rectToScreen(gesture.preview, t) : undefined
	);
	const tagged = $derived<
		{ rect: Rect; original: Rect; classId: string; suggested: boolean } | undefined
	>(
		draftRect && gesture?.kind === 'create'
			? { rect: draftRect, original: gesture.preview, classId: editor.classId, suggested: false }
			: active && activeRect
				? {
						rect: activeRect,
						original: editor.rectOf(active),
						classId: active.classId,
						suggested: active.role === 'suggested'
					}
				: undefined
	);
	const showHandles = $derived(
		!!active && isEditable(active) && !editor.readOnly && gesture?.kind !== 'create'
	);

	function styleFor(object: BoxObject) {
		switch (object.role) {
			case 'context':
				return strokes.context;
			case 'guide':
				return object.superseded
					? { ...strokes.original, color: strokes.guide.color }
					: strokes.guide;
			case 'suppressed':
				return strokes.suppressed;
			default:
				return strokes.saved;
		}
	}

	const dashed = (rect: Rect, style: { dash: readonly number[] }) =>
		dashedOutlinePath(rect, { dash: style.dash[0] ?? 8, gap: style.dash[1] ?? 6, arm: 12 });

	// Keep the tag outside the box, including its 5px handles and 2px halo.
	const tagHeight = 22;
	let tagWidth = $state(0);
	const tagPosition = $derived.by(() => {
		if (!tagged) return undefined;
		const { rect } = tagged;
		const { width, height } = frame.container;
		const gap = showHandles ? 9 : 2;
		const above = rect.y - tagHeight - gap;
		const below = rect.y + rect.height + gap;
		if (above >= 0 || below + tagHeight <= height) {
			return {
				top: above >= 0 ? above : below,
				left: Math.min(Math.max(0, rect.x), Math.max(0, width - tagWidth)),
				maxWidth: width,
				side: false,
				small: rect.width < 24 || rect.height < 24
			};
		}

		// Short frames can have room only beside the selection. Constrain long
		// class names there, keeping the live dimensions and glyph intact.
		const before = rect.x - gap;
		const after = width - rect.x - rect.width - gap;
		const room = Math.max(before, after);
		// Give the handles priority when even a compact size tag cannot fit.
		if (room < 100 || height < tagHeight) return undefined;
		return {
			top: Math.min(Math.max(0, rect.y), height - tagHeight),
			left: after >= before ? width - after : Math.max(0, before - tagWidth),
			maxWidth: room,
			side: true,
			small: false
		};
	});
	const tagSize = $derived(tagged ? pixelSize(tagged.original) : undefined);
	const tagClass = $derived(tagged ? editor.className(tagged.classId) : '');
</script>

<svg
	class="absolute inset-0 h-full w-full overflow-visible"
	aria-hidden="true"
	focusable="false"
	data-testid="box-overlay"
>
	<g transform={matrix} stroke-linejoin="miter">
		{#each solid as object (object.id)}
			{@const style = styleFor(object)}
			{@const color = colorOf(object)}
			<g data-object-id={object.id} data-role={object.role}>
				<rect
					x={object.rect.x}
					y={object.rect.y}
					width={object.rect.width}
					height={object.rect.height}
					fill="none"
					stroke={halo}
					stroke-width={style.halo}
					stroke-dasharray={style.dash.length ? style.dash.join(' ') : undefined}
					stroke-linecap={object.superseded ? 'round' : undefined}
					vector-effect="non-scaling-stroke"
				/>
				<rect
					data-mark="outline"
					x={object.rect.x}
					y={object.rect.y}
					width={object.rect.width}
					height={object.rect.height}
					fill={style.fillOpacity ? color : 'none'}
					fill-opacity={style.fillOpacity || undefined}
					stroke={color}
					stroke-width={style.stroke}
					stroke-dasharray={style.dash.length ? style.dash.join(' ') : undefined}
					stroke-linecap={object.superseded ? 'round' : undefined}
					vector-effect="non-scaling-stroke"
				/>
			</g>
		{/each}
	</g>

	{#each suggestions as object (object.id)}
		{@const screen = rectToScreen(object.rect, t)}
		{@const color = colorOf(object)}
		{@const path = dashed(screen, strokes.suggested)}
		<g data-object-id={object.id} data-role={object.role}>
			<path d={path} fill="none" stroke={halo} stroke-width={strokes.suggested.halo} />
			<path
				data-mark="outline"
				d={path}
				fill="none"
				stroke={color}
				stroke-width={strokes.suggested.stroke}
			/>
		</g>
	{/each}

	<!-- Class glyphs at the top-left of every non-active selectable box; hollow for suggestions. -->
	{#each visible as object (object.id)}
		{#if isSelectable(object)}
			{@const at = rectToScreen(object.rect, t)}
			{@const color = colorOf(object)}
			{@const place = `translate(${at.x} ${at.y}) scale(${glyphScale}) translate(-7 -7)`}
			{#if object.role === 'suggested'}
				<!-- The hollow glyph's outline carries the always-black halo under its class stroke (A5). -->
				<path
					d={glyphOf(object.classId)}
					transform={place}
					fill="none"
					stroke={halo}
					stroke-width="4"
					vector-effect="non-scaling-stroke"
					data-glyph-halo={object.id}
				/>
			{/if}
			<path
				d={glyphOf(object.classId)}
				transform={place}
				fill={object.role === 'suggested' ? 'none' : color}
				stroke={object.role === 'suggested' ? color : halo}
				stroke-width={object.role === 'suggested' ? 2 : 1.4}
				paint-order="stroke"
				vector-effect="non-scaling-stroke"
				data-glyph={object.id}
			/>
		{/if}
	{/each}

	{#if focused}
		{@const ring = rectToScreen(focused.rect, t)}
		<g data-focus-ring={focused.id}>
			<rect
				x={ring.x - 4}
				y={ring.y - 4}
				width={ring.width + 8}
				height={ring.height + 8}
				fill="none"
				stroke={halo}
				stroke-width="4"
			/>
			<rect
				x={ring.x - 4}
				y={ring.y - 4}
				width={ring.width + 8}
				height={ring.height + 8}
				fill="none"
				stroke="#efeaf3"
				stroke-width="2"
				stroke-dasharray="2 3"
			/>
		</g>
	{/if}

	{#if active && activeRect}
		{@const color = colorOf(active)}
		<g data-object-id={active.id} data-role={active.role} data-active="true">
			{#if active.role === 'suggested'}
				{@const path = dashed(activeRect, strokes.suggested)}
				<path d={path} fill="none" stroke={halo} stroke-width={strokes.active.halo} />
				<path
					data-mark="outline"
					d={path}
					fill="none"
					stroke={color}
					stroke-width={strokes.active.stroke}
				/>
			{:else}
				<rect
					x={activeRect.x}
					y={activeRect.y}
					width={activeRect.width}
					height={activeRect.height}
					fill="none"
					stroke={halo}
					stroke-width={strokes.active.halo}
				/>
				<rect
					data-mark="outline"
					x={activeRect.x}
					y={activeRect.y}
					width={activeRect.width}
					height={activeRect.height}
					fill={color}
					fill-opacity={strokes.active.fillOpacity}
					stroke={color}
					stroke-width={strokes.active.stroke}
				/>
			{/if}
		</g>
	{/if}

	{#if draftRect}
		{@const color = colorOf({ classId: editor.classId })}
		{@const path = dashed(draftRect, strokes.draft)}
		<g data-draft="true">
			<path d={path} fill="none" stroke={halo} stroke-width={strokes.draft.halo} />
			<path
				data-mark="outline"
				d={path}
				fill="none"
				stroke={color}
				stroke-width={strokes.draft.stroke}
			/>
		</g>
	{/if}

	{#if tagged && tagPosition?.small}
		{@const fromY = tagPosition.top < tagged.rect.y ? tagPosition.top + tagHeight : tagPosition.top}
		{@const toY =
			tagPosition.top < tagged.rect.y ? tagged.rect.y : tagged.rect.y + tagged.rect.height}
		<line
			x1={tagged.rect.x + 0.5}
			x2={tagged.rect.x + 0.5}
			y1={fromY}
			y2={toY}
			stroke={colorOf({ classId: tagged.classId })}
			stroke-width="1"
		/>
	{/if}
</svg>

<!-- The handles are the one overlay part with meaning beyond the object list: each is
     named, so a screen reader or voice control can find the selected box's edges. -->
{#if showHandles && active && activeRect}
	{@const color = colorOf(active)}
	<svg
		class="absolute inset-0 h-full w-full overflow-visible"
		focusable="false"
		role="group"
		aria-label={copy.handles(editor.name(active))}
		data-testid="box-handles"
	>
		{#each handles as handle (handle)}
			{@const at = handlePoint(activeRect, handle)}
			<g role="img" aria-label={copy.handleNames[handle]}>
				<rect
					x={at.x - 5}
					y={at.y - 5}
					width="10"
					height="10"
					fill="none"
					stroke={halo}
					stroke-width="4"
				/>
				<rect
					data-handle={handle}
					x={at.x - 5}
					y={at.y - 5}
					width="10"
					height="10"
					fill="#ffffff"
					stroke={color}
					stroke-width="2"
				/>
			</g>
		{/each}
	</svg>
{/if}

<!-- The current box is named above its top edge, the earlier one below its bottom edge,
     so the two never cover each other when they share a corner. -->
{#each visible as object (object.id)}
	{#if object.tag}
		{@const at = rectToScreen(object.rect, t)}
		<div
			class="absolute flex h-[22px] items-center rounded-mark border border-black px-1.5 text-xs leading-none font-bold whitespace-nowrap"
			style:top="{object.superseded
				? Math.min(at.y + at.height + 2, frame.container.height - tagHeight)
				: Math.max(0, at.y - tagHeight - 2)}px"
			style:left="{Math.max(0, at.x)}px"
			style:background-color={strokes.guide.color}
			style:color={classInk}
			data-testid="guide-tag"
		>
			{object.tag}
		</div>
	{/if}
{/each}

{#if tagged && tagPosition && tagSize}
	{@const color = colorOf({ classId: tagged.classId })}
	<div
		bind:offsetWidth={tagWidth}
		class="absolute flex h-[22px] items-center overflow-hidden rounded-mark border border-black text-xs leading-none font-bold whitespace-nowrap {tagPosition.side
			? 'gap-1 px-1'
			: 'gap-1.5 px-1.5'}"
		style:max-width="{tagPosition.maxWidth}px"
		style:top="{tagPosition.top}px"
		style:left="{tagPosition.left}px"
		style:background-color={color}
		style:color={classInk}
		data-testid="active-tag"
		aria-hidden="true"
	>
		<svg class="shrink-0" width="10" height="10" viewBox="0 0 14 14" aria-hidden="true">
			<path d={glyphOf(tagged.classId)} fill={classInk} />
		</svg>
		<span class="truncate">{tagged.suggested ? copy.suggested(tagClass) : tagClass}</span>
		<span class="shrink-0 font-mono font-medium tabular-nums" data-testid="active-size">
			{copy.size(tagSize.width, tagSize.height)}
		</span>
	</div>
{/if}

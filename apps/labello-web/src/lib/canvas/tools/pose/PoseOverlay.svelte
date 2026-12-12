<script lang="ts">
	import { classInk, glyphPaths, halo, type RendererPalette } from '#lib/design/palette.js';
	import { pose as copy } from '#lib/strings/en.js';
	import type { Point } from '../../geometry.js';
	import { imageToScreen } from '../../transform.js';
	import type { ToolFrame } from '../../types.js';
	import type { PoseEditor } from './editor.svelte.js';
	import type { PoseObject } from './model.js';
	import PoseMarks from './PoseMarks.svelte';
	import type { PoseForm } from './pose-forms.js';
	import { poseProgress } from './template.js';

	/**
	 * The pose renderer (design-system.md, Skeletons). Each pose is drawn with
	 * the template revision it pinned. The selected pose's active keypoint is
	 * the one enlarged mark, with its name; the skeleton tag names the pose at
	 * its head keypoint. Nothing here is dimmed, glowing or lilac.
	 */
	let {
		editor,
		frame,
		palette
	}: { editor: PoseEditor; frame: ToolFrame; palette: RendererPalette } = $props();

	// The editor answers list choices without a pointer, in the middle of this view.
	$effect(() => {
		editor.image = frame.image;
		editor.visible = frame.visible;
	});

	const t = $derived(frame.transform);
	const colorOf = (classId: string) =>
		palette.byId.get(classId)?.color ?? palette.strokes.guide.color;
	const glyphOf = (classId: string) => glyphPaths[palette.byId.get(classId)?.glyph ?? 'circle'];

	function formOf(object: PoseObject, active = false): PoseForm {
		if (object.role === 'suggested') return 'suggested';
		if (object.role === 'context') return 'context';
		return active ? 'active' : 'saved';
	}

	const selected = $derived(editor.selected);
	const others = $derived(
		editor.draft.objects.flatMap((object) => {
			if (object.id === editor.selectedId) return [];
			const template = editor.templateOf(object);
			return template ? [{ object, template }] : [];
		})
	);
	const selectedTemplate = $derived(selected ? editor.templateOf(selected) : undefined);
	const activeIndex = $derived(editor.activeSlot);
	const activePoint = $derived(
		selected && activeIndex !== undefined ? editor.pointOf(selected, activeIndex) : undefined
	);
	const activeScreen = $derived(activePoint ? imageToScreen(activePoint, t) : undefined);
	const activeLabel = $derived(
		activeIndex !== undefined ? editor.activeTemplate?.slots[activeIndex]?.label : undefined
	);
	const gesture = $derived(editor.gesture);
	const placing = $derived(
		gesture?.kind === 'place' ? imageToScreen(gesture.preview, t) : undefined
	);

	function screenPoints(object: PoseObject): Point[] {
		return object.slots.flatMap((_, index) => {
			const at = editor.pointOf(object, index);
			return at ? [imageToScreen(at, t)] : [];
		});
	}

	const focused = $derived(
		editor.focusedId && editor.focusedId !== editor.selectedId
			? editor.draft.objects.find((object) => object.id === editor.focusedId)
			: undefined
	);
	const focusRing = $derived.by(() => {
		if (!focused) return undefined;
		const points = screenPoints(focused);
		if (!points.length) return undefined;
		const xs = points.map((point) => point.x);
		const ys = points.map((point) => point.y);
		const x = Math.min(...xs) - 10;
		const y = Math.min(...ys) - 10;
		return { x, y, width: Math.max(...xs) + 10 - x, height: Math.max(...ys) + 10 - y };
	});

	/** The skeleton tag sits above the head keypoint: the first placed slot in template order. */
	const head = $derived.by(() => {
		if (!selected) return undefined;
		const index = selected.slots.findIndex((_, slot) => !!editor.pointOf(selected, slot));
		const at = index === -1 ? undefined : editor.pointOf(selected, index);
		return at ? imageToScreen(at, t) : undefined;
	});
	const progress = $derived(
		selected && selectedTemplate ? poseProgress(selectedTemplate, selected.slots) : undefined
	);

	const tagHeight = 22;
	let skeletonTagWidth = $state(0);
	let pointTagWidth = $state(0);
	const clampLeft = (left: number, width: number) =>
		Math.min(Math.max(0, left), Math.max(0, frame.container.width - width));
	const clampTop = (top: number) =>
		Math.min(Math.max(0, top), Math.max(0, frame.container.height - tagHeight));

	const skeletonTag = $derived.by(() => {
		if (!head) return undefined;
		// Above the head, clear of the active keypoint's own tag.
		const top = head.y - tagHeight - 14;
		return {
			top: clampTop(top < 0 ? head.y + 14 : top),
			left: clampLeft(head.x - 10, skeletonTagWidth)
		};
	});

	/** The active keypoint's name tag, or the "Place …" hint while its slot is open. */
	const pointTag = $derived.by(() => {
		if (!activeLabel || editor.readOnly || (!selected && !editor.creating)) return undefined;
		if (activeScreen)
			return {
				text: activeLabel,
				top: clampTop(activeScreen.y - tagHeight / 2),
				left: clampLeft(activeScreen.x + 12, pointTagWidth)
			};
		if (!editor.canEdit) return undefined;
		// Open slot: the hint follows the placement preview, else sits beside the pose.
		const anchor = placing ?? head;
		const text = editor.placeOccluded
			? `${copy.placingOccluded}: ${activeLabel}`
			: `${copy.placingNext}: ${activeLabel}`;
		if (anchor)
			return {
				text,
				top: clampTop(anchor.y + 14),
				left: clampLeft(anchor.x + 12, pointTagWidth)
			};
		return { text, top: 8, left: 8 };
	});
</script>

<svg
	class="absolute inset-0 h-full w-full overflow-visible"
	aria-hidden="true"
	focusable="false"
	data-testid="pose-overlay"
	stroke-linejoin="round"
>
	{#each others as { object, template } (object.id)}
		<PoseMarks
			id={object.id}
			slots={object.slots}
			{template}
			transform={t}
			color={colorOf(object.classId)}
			form={formOf(object)}
		/>
	{/each}

	{#if focusRing && focused}
		<g data-focus-ring={focused.id}>
			<rect
				x={focusRing.x}
				y={focusRing.y}
				width={focusRing.width}
				height={focusRing.height}
				fill="none"
				stroke={halo}
				stroke-width="4"
			/>
			<rect
				x={focusRing.x}
				y={focusRing.y}
				width={focusRing.width}
				height={focusRing.height}
				fill="none"
				stroke="#efeaf3"
				stroke-width="2"
				stroke-dasharray="2 3"
			/>
		</g>
	{/if}

	{#if selected && selectedTemplate}
		{@const color = colorOf(selected.classId)}
		<g data-active="true">
			<PoseMarks
				id={selected.id}
				slots={selected.slots}
				template={selectedTemplate}
				transform={t}
				{color}
				form={formOf(selected, true)}
				pointOf={(index: number) => editor.pointOf(selected, index)}
				skip={activeScreen ? activeIndex : undefined}
			/>
			{#if activeScreen && activeIndex !== undefined}
				{@const occluded = selected.slots[activeIndex]?.state === 'occluded'}
				<g data-active-point={activeIndex}>
					{#if occluded}
						<path
							d="M{activeScreen.x},{activeScreen.y - 8}L{activeScreen.x +
								8},{activeScreen.y}L{activeScreen.x},{activeScreen.y + 8}L{activeScreen.x -
								8},{activeScreen.y}Z"
							fill="#ffffff"
							stroke={halo}
							stroke-width="5"
							paint-order="stroke"
						/>
						<path
							data-mark="point"
							data-slot={activeIndex}
							data-state="occluded"
							d="M{activeScreen.x},{activeScreen.y - 8}L{activeScreen.x +
								8},{activeScreen.y}L{activeScreen.x},{activeScreen.y + 8}L{activeScreen.x -
								8},{activeScreen.y}Z"
							fill="#ffffff"
							stroke={color}
							stroke-width="2.5"
						/>
					{:else}
						<circle
							cx={activeScreen.x}
							cy={activeScreen.y}
							r="7"
							fill="none"
							stroke={halo}
							stroke-width="5"
						/>
						<circle
							data-mark="point"
							data-slot={activeIndex}
							data-state={selected.slots[activeIndex]?.state}
							cx={activeScreen.x}
							cy={activeScreen.y}
							r="7"
							fill="#ffffff"
							stroke={color}
							stroke-width="2.5"
						/>
					{/if}
				</g>
			{/if}
		</g>
	{/if}

	{#if placing}
		{@const color = colorOf(selected?.classId ?? editor.classId)}
		<g data-draft="true">
			<circle
				cx={placing.x}
				cy={placing.y}
				r="7"
				fill="none"
				stroke={halo}
				stroke-width="4.5"
				stroke-dasharray="4 3"
			/>
			<circle
				data-mark="point"
				cx={placing.x}
				cy={placing.y}
				r="7"
				fill="none"
				stroke={color}
				stroke-width="2.5"
				stroke-dasharray="4 3"
			/>
		</g>
	{/if}
</svg>

{#if selected && skeletonTag && progress}
	{@const color = colorOf(selected.classId)}
	<div
		bind:offsetWidth={skeletonTagWidth}
		class="absolute flex h-[22px] items-center gap-1.5 rounded-mark border border-black px-1.5 text-xs leading-none font-bold whitespace-nowrap"
		style:top="{skeletonTag.top}px"
		style:left="{skeletonTag.left}px"
		style:background-color={color}
		style:color={classInk}
		data-testid="skeleton-tag"
		aria-hidden="true"
	>
		<svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true">
			<path d={glyphOf(selected.classId)} fill={classInk} />
		</svg>
		<span>{editor.name(selected)}</span>
		<span class="font-mono font-medium tabular-nums">{progress.answered}/{progress.total}</span>
	</div>
{/if}

{#if pointTag}
	<div
		bind:offsetWidth={pointTagWidth}
		class="absolute flex h-[22px] items-center rounded-mark border border-black px-1.5 text-xs leading-none font-bold whitespace-nowrap text-lb-class-ink"
		style:background-color={palette.strokes.guide.color}
		style:top="{pointTag.top}px"
		style:left="{pointTag.left}px"
		data-testid="point-tag"
		aria-hidden="true"
	>
		{pointTag.text}
	</div>
{/if}

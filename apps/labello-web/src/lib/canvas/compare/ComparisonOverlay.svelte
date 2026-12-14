<script lang="ts">
	import { halo, type RendererPalette } from '#lib/design/palette.js';
	import { rectToScreen } from '../transform.js';
	import type { ToolFrame } from '../types.js';
	import PoseMarks from '../tools/pose/PoseMarks.svelte';
	import type { DrawableGeometry } from './kinds.js';
	import type { ComparisonScene, SceneObject } from './scene.js';
	import type { ComparisonMode } from './state.svelte.js';

	/**
	 * The read-only comparison renderer (A5): proposed geometry in the class
	 * colour with the saved stroke, and the original as the dotted "Original"
	 * stroke behind changed objects. State is carried by the stroke form,
	 * never by a state colour on the image (A3).
	 */
	let {
		scene,
		mode,
		frame,
		palette
	}: {
		scene: ComparisonScene;
		mode: ComparisonMode;
		frame: ToolFrame;
		palette: RendererPalette;
	} = $props();

	const t = $derived(frame.transform);
	const colorOf = (classId: string) =>
		palette.byId.get(classId)?.color ?? palette.strokes.guide.color;

	type Layer = { object: SceneObject; geometry: DrawableGeometry; layer: 'original' | 'proposed' };

	const layers = $derived.by(() => {
		const behind: Layer[] = [];
		const front: Layer[] = [];
		for (const object of scene.objects) {
			if (mode === 'original') {
				if (object.original) front.push({ object, geometry: object.original, layer: 'original' });
				continue;
			}
			if (
				mode === 'overlay' &&
				object.original &&
				(object.status === 'edited' || object.status === 'removed')
			)
				behind.push({ object, geometry: object.original, layer: 'original' });
			if (object.proposed) front.push({ object, geometry: object.proposed, layer: 'proposed' });
		}
		return [...behind, ...front];
	});

	/** In Original view the submission is drawn as saved geometry; dotted only as a ghost. */
	const ghost = (layer: Layer) => layer.layer === 'original' && mode === 'overlay';
	const saved = $derived(palette.strokes.saved);
	const dotted = $derived(palette.strokes.original);
</script>

<svg
	class="absolute inset-0 h-full w-full overflow-visible"
	aria-hidden="true"
	focusable="false"
	data-testid="comparison-overlay"
	data-mode={mode}
	stroke-linejoin="round"
>
	{#each layers as layer (`${layer.layer}:${layer.object.id}`)}
		{@const color = colorOf(layer.object.classId)}
		<g
			data-compare-id={layer.object.id}
			data-layer={layer.layer}
			data-status={layer.object.status}
			data-ghost={ghost(layer)}
		>
			{#if layer.geometry.kind === 'box'}
				{@const rect = rectToScreen(layer.geometry.rect, t)}
				{#if ghost(layer)}
					<rect
						x={rect.x}
						y={rect.y}
						width={rect.width}
						height={rect.height}
						fill="none"
						stroke={halo}
						stroke-width={dotted.halo}
						stroke-dasharray="0.1 5"
						stroke-linecap="round"
					/>
					<rect
						data-mark="outline"
						x={rect.x}
						y={rect.y}
						width={rect.width}
						height={rect.height}
						fill="none"
						stroke={color}
						stroke-width={dotted.stroke}
						stroke-dasharray="0.1 5"
						stroke-linecap="round"
					/>
				{:else}
					<rect
						x={rect.x}
						y={rect.y}
						width={rect.width}
						height={rect.height}
						fill="none"
						stroke={halo}
						stroke-width={saved.halo}
					/>
					<rect
						data-mark="outline"
						x={rect.x}
						y={rect.y}
						width={rect.width}
						height={rect.height}
						fill={color}
						fill-opacity={saved.fillOpacity}
						stroke={color}
						stroke-width={saved.stroke}
					/>
				{/if}
			{:else}
				<PoseMarks
					id={layer.object.id}
					slots={layer.geometry.slots}
					template={layer.geometry.template}
					transform={t}
					{color}
					form={ghost(layer) ? 'original' : 'saved'}
				/>
			{/if}
		</g>
	{/each}
</svg>

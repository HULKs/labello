<script lang="ts" module>
	/**
	 * Stroke forms for poses (design-system.md, Skeletons and Strokes). Sizes
	 * are screen pixels at every zoom. The form carries the state; the class
	 * colour never changes, and every mark sits on the always-black halo (A3).
	 */
	export type PoseForm = 'saved' | 'active' | 'context' | 'suggested' | 'original';

	export const poseForms = {
		saved: { edge: 2.5, edgeHalo: 4.5, radius: 5, diamond: 10, dash: undefined },
		active: { edge: 2.5, edgeHalo: 4.5, radius: 5, diamond: 10, dash: undefined },
		context: { edge: 1.5, edgeHalo: 3.5, radius: 3.5, diamond: 8, dash: undefined },
		suggested: { edge: 2.5, edgeHalo: 4.5, radius: 5, diamond: 10, dash: '6 4' },
		original: { edge: 1.5, edgeHalo: 3.5, radius: 3.5, diamond: 8, dash: '0 5' }
	} as const satisfies Record<
		PoseForm,
		{ edge: number; edgeHalo: number; radius: number; diamond: number; dash: string | undefined }
	>;

	export function diamondPath(x: number, y: number, size: number): string {
		const h = size / 2;
		const f = (value: number) => Number(value.toFixed(2));
		return `M${f(x)},${f(y - h)}L${f(x + h)},${f(y)}L${f(x)},${f(y + h)}L${f(x - h)},${f(y)}Z`;
	}
</script>

<script lang="ts">
	import { halo } from '#lib/design/palette.js';
	import type { Point } from '../../geometry.js';
	import { imageToScreen, type Transform } from '../../transform.js';
	import { hasPoint, type PoseSlot } from './model.js';
	import type { PoseTemplate } from './template.js';

	/**
	 * One pose's bones and keypoints, read-only, in screen pixels. Edges join
	 * only two placed points; Not present and unanswered slots draw nothing
	 * and take their edges with them. Visible points are filled circles,
	 * occluded points hollow diamonds. Suggested and original forms are
	 * hollow, with dashed or dotted bones.
	 */
	let {
		id,
		slots,
		template,
		transform,
		color,
		form = 'saved',
		pointOf,
		skip
	}: {
		id: string;
		slots: readonly PoseSlot[];
		template: Pick<PoseTemplate, 'edges'>;
		transform: Transform;
		color: string;
		form?: PoseForm;
		/** Override a slot's point (a drag preview). */
		pointOf?: (index: number) => Point | undefined;
		/** A slot the caller draws itself (the active keypoint). */
		skip?: number;
	} = $props();

	const style = $derived(poseForms[form]);
	const hollow = $derived(form === 'suggested' || form === 'original');
	const points = $derived(
		slots.map((slot, index) => {
			const at = pointOf?.(index) ?? (hasPoint(slot) ? slot.point : undefined);
			return at ? imageToScreen(at, transform) : undefined;
		})
	);
	const edges = $derived(
		template.edges.flatMap(([from, to]) => {
			const a = points[from];
			const b = points[to];
			return a && b ? [{ key: `${from}-${to}`, a, b }] : [];
		})
	);
	const linecap = $derived(form === 'original' ? 'round' : 'butt');
</script>

<g data-pose-id={id} data-form={form}>
	{#each edges as edge (edge.key)}
		<line
			x1={edge.a.x}
			y1={edge.a.y}
			x2={edge.b.x}
			y2={edge.b.y}
			stroke={halo}
			stroke-width={style.edgeHalo}
			stroke-dasharray={style.dash}
			stroke-linecap={linecap}
		/>
		<line
			data-mark="edge"
			data-edge={edge.key}
			x1={edge.a.x}
			y1={edge.a.y}
			x2={edge.b.x}
			y2={edge.b.y}
			stroke={color}
			stroke-width={style.edge}
			stroke-dasharray={style.dash}
			stroke-linecap={linecap}
		/>
	{/each}
	{#each slots as slot, index (index)}
		{@const at = points[index]}
		{#if at && index !== skip}
			{#if slot.state === 'occluded'}
				{@const d = diamondPath(at.x, at.y, style.diamond)}
				<path {d} fill="none" stroke={halo} stroke-width="4" />
				<path
					data-mark="point"
					data-slot={index}
					data-state="occluded"
					{d}
					fill="none"
					stroke={color}
					stroke-width="2"
				/>
			{:else if hollow}
				<circle cx={at.x} cy={at.y} r={style.radius} fill="none" stroke={halo} stroke-width="4" />
				<circle
					data-mark="point"
					data-slot={index}
					data-state={slot.state}
					cx={at.x}
					cy={at.y}
					r={style.radius}
					fill="none"
					stroke={color}
					stroke-width="2"
				/>
			{:else}
				<circle
					data-mark="point"
					data-slot={index}
					data-state={slot.state}
					cx={at.x}
					cy={at.y}
					r={style.radius}
					fill={color}
					stroke={halo}
					stroke-width="3"
					paint-order="stroke"
				/>
			{/if}
		{/if}
	{/each}
</g>

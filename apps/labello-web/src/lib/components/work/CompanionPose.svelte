<script lang="ts">
	import type { AnnotationEditor } from '#lib/api/contract.js';
	import type { ToolFrame } from '#lib/canvas/types.js';
	import PoseMarks from '#lib/canvas/tools/pose/PoseMarks.svelte';
	import { slotFromWire } from '#lib/canvas/tools/pose/codec.js';

	let {
		guide,
		frame,
		color
	}: {
		guide: NonNullable<AnnotationEditor['companionGuides']>[number];
		frame: ToolFrame;
		color: string;
	} = $props();
	const slots = $derived(
		guide.keypoints.map(
			({ slot }) => slotFromWire(slot, frame.image) ?? { state: 'unanswered' as const }
		)
	);
	const edges = $derived.by(() => {
		const byName = new Map(guide.keypoints.map(({ name }, index) => [name, index]));
		return guide.edges.flatMap(([a, b]) => {
			if (!a || !b) return [];
			const from = byName.get(a),
				to = byName.get(b);
			return from !== undefined && to !== undefined ? [[from, to] as const] : [];
		});
	});
</script>

<svg
	class="pointer-events-none absolute inset-0 h-full w-full"
	aria-hidden="true"
	focusable="false"
	data-testid="companion-pose"
>
	<PoseMarks
		id={guide.skeletonAnnotationId}
		{slots}
		template={{ edges }}
		transform={frame.transform}
		{color}
		form="context"
	/>
</svg>

<script lang="ts">
	import type { RendererPalette } from '#lib/design/palette.js';
	import type { ToolFrame } from '#lib/canvas/types.js';
	import type { PolylineEditor } from './editor.js';

	let {
		editor,
		frame,
		palette
	}: { editor: PolylineEditor; frame: ToolFrame; palette: RendererPalette } = $props();
	const t = $derived(frame.transform);
</script>

<svg class="absolute inset-0 h-full w-full" aria-hidden="true" data-testid="polyline-overlay">
	{#each editor.draft.lines as line (line.id)}
		<polyline
			data-line={line.id}
			points={line.points
				.map((point) => `${point.x * t.scale + t.offsetX},${point.y * t.scale + t.offsetY}`)
				.join(' ')}
			fill="none"
			stroke={palette.byId.get(line.classId)?.color ?? palette.strokes.guide.color}
		/>
	{/each}
</svg>

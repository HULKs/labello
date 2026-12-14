<script lang="ts">
	import type { RendererPalette } from '#lib/design/palette.js';
	import type { PolylineEditor } from './editor.js';

	let {
		editor,
		palette,
		class: className
	}: { editor: PolylineEditor; palette: RendererPalette; class?: string } = $props();
</script>

<ul aria-label="Polylines" class={className}>
	{#each editor.draft.lines as line (line.id)}
		<li>{palette.byId.get(line.classId)?.name ?? line.id}</li>
	{/each}
</ul>

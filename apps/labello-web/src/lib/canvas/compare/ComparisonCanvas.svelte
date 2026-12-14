<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { RendererPalette } from '#lib/design/palette.js';
	import { comparison as copy } from '#lib/strings/en.js';
	import type { Picture } from '../image-source.svelte.js';
	import Viewport from '../Viewport.svelte';
	import type { ViewportController } from '../viewport.svelte.js';
	import ComparisonOverlay from './ComparisonOverlay.svelte';
	import type { ComparisonScene } from './scene.js';
	import type { ComparisonMode } from './state.svelte.js';
	import { comparisonTool } from './tool.js';

	type Phase = 'idle' | 'loading' | 'ready' | 'failed';

	/**
	 * Original and proposed geometry on the shared viewport, read-only. The
	 * canvas's accessible description states the view and every change, so
	 * the comparison never depends on seeing the strokes. Navigation works
	 * as everywhere; nothing on the image can be edited here.
	 */
	let {
		scene,
		mode,
		controller,
		picture,
		phase = 'ready',
		palette,
		focusId,
		status,
		class: className = ''
	}: {
		scene: ComparisonScene;
		mode: ComparisonMode;
		controller: ViewportController;
		picture: Picture | undefined;
		phase?: Phase;
		palette: RendererPalette;
		/** The object Refocus brings into view. */
		focusId?: string;
		status?: Snippet<[{ phase: Phase }]>;
		class?: string;
	} = $props();

	const tool = comparisonTool(() => ({ scene, mode, focusId }));
</script>

<Viewport {controller} {picture} {phase} {tool} label={copy.canvasLabel} {status} class={className}>
	{#snippet overlay(frame)}
		<ComparisonOverlay {scene} {mode} {frame} {palette} />
	{/snippet}
</Viewport>

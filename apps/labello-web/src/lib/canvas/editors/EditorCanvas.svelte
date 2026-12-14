<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { RendererPalette } from '#lib/design/palette.js';
	import type { Picture } from '../image-source.svelte.js';
	import type { EditingTool } from '../types.js';
	import Viewport from '../Viewport.svelte';
	import type { ViewportController } from '../viewport.svelte.js';
	import type { RegisteredEditor } from './module.js';

	type Phase = 'idle' | 'loading' | 'ready' | 'failed';

	/**
	 * One kind's editor on the viewport: the module's overlay drawn under the
	 * shared transform, with the editor as the viewport's tool. The host names
	 * no kind; `editor` must be the one `module.create` returned.
	 */
	let {
		module,
		editor,
		controller,
		picture,
		phase = 'ready',
		palette,
		interactive = true,
		label,
		status,
		class: className = ''
	}: {
		module: RegisteredEditor;
		editor: EditingTool;
		controller: ViewportController;
		picture: Picture | undefined;
		phase?: Phase;
		palette: RendererPalette;
		interactive?: boolean;
		label?: string;
		status?: Snippet<[{ phase: Phase }]>;
		class?: string;
	} = $props();

	const Overlay = $derived(module.Overlay);
</script>

<Viewport
	{controller}
	{picture}
	{phase}
	tool={editor}
	{interactive}
	{label}
	{status}
	class={className}
>
	{#snippet overlay(frame)}
		<Overlay {editor} {frame} {palette} />
	{/snippet}
</Viewport>

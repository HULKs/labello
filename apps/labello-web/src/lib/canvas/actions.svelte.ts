/**
 * Catalogue actions a workspace offers for the viewport and the box editor.
 * Every button, shortcut and command search row reaches the same handlers
 * through `ActionRegistry.activate`, so the canvas has no shortcut of its own
 * beyond the focused-canvas keys (arrows, Alt+arrows, Enter, Escape).
 */
import { offerAction } from '#lib/actions/registry.svelte.js';
import type { ImageSource } from './image-source.svelte.js';
import type { BoxEditor } from './tools/box/editor.svelte.js';
import type { CanvasTool } from './types.js';
import type { ViewportController } from './viewport.svelte.js';

/** Fit, zoom, pan, refocus and original detail. Call during component initialisation. */
export function offerViewportActions(
	controller: ViewportController,
	options: { tool?: () => CanvasTool | undefined; source?: () => ImageSource | undefined } = {}
): void {
	const ready = () => !!controller.frame;
	offerAction('fit', { run: () => controller.fit(), enabled: ready });
	offerAction('zoomIn', { run: () => controller.zoomIn(), enabled: ready });
	offerAction('zoomOut', { run: () => controller.zoomOut(), enabled: ready });
	offerAction('togglePan', {
		run: () => controller.togglePan(),
		enabled: () => ready() && controller.zoomed
	});
	offerAction('refocus', {
		run: () => controller.focus(options.tool?.()?.focusTarget),
		enabled: () => ready() && !!options.tool?.()?.focusTarget
	});
	if (options.source)
		offerAction('loadOriginalDetail', {
			run: () => void options.source?.()?.loadOriginalDetail(),
			enabled: () => {
				const source = options.source?.();
				return (
					source?.phase === 'ready' &&
					source.detail !== 'loaded' &&
					source.detail !== 'loading' &&
					source.detail !== 'tooLarge'
				);
			}
		});
}

/** Undo, redo, delete and object navigation for a box editor. */
export function offerBoxEditingActions(editor: () => BoxEditor | undefined): void {
	offerAction('undo', { run: () => editor()?.undo(), enabled: () => !!editor()?.canUndo });
	offerAction('redo', { run: () => editor()?.redo(), enabled: () => !!editor()?.canRedo });
	offerAction('deleteObject', {
		run: () => editor()?.deleteSelected(),
		enabled: () => !!editor()?.canDelete
	});
	offerAction('previousObject', {
		run: () => editor()?.selectAdjacent(-1),
		enabled: () => !!editor()?.draft.objects.length
	});
	offerAction('nextObject', {
		run: () => editor()?.selectAdjacent(1),
		enabled: () => !!editor()?.draft.objects.length
	});
}

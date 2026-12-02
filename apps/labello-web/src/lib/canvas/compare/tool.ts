/**
 * The comparison's canvas tool: read-only. No press ever starts a gesture;
 * it describes the view and every change for the viewport's accessible
 * description, and names what Refocus brings into view.
 */
import type { CanvasTool } from '../types.js';
import { describeComparison, objectBounds, type ComparisonScene } from './scene.js';
import type { ComparisonMode } from './state.svelte.js';

export function comparisonTool(
	read: () => { scene: ComparisonScene; mode: ComparisonMode; focusId?: string }
): CanvasTool {
	return {
		hover: () => 'default',
		pointerDown: () => false,
		pointerMove: () => {},
		pointerUp: () => {},
		cancel: () => {},
		keydown: () => false,
		active: false,
		gestureCursor: 'default',
		get description() {
			const { scene, mode } = read();
			return describeComparison(scene, mode);
		},
		get focusTarget() {
			const { scene, focusId } = read();
			const object = scene.objects.find((candidate) => candidate.id === focusId);
			return object ? objectBounds(object) : undefined;
		}
	};
}

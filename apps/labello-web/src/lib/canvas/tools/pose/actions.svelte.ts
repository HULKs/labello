/**
 * Catalogue actions the pose editor answers (decision 05): H switches the
 * active point between Visible and Occluded, N marks an optional point Not
 * present. Buttons, shortcuts and command search reach the same handlers.
 * Call during component initialisation, beside `offerEditingActions`.
 */
import { offerAction } from '#lib/actions/registry.svelte.js';
import type { PoseEditor } from './editor.svelte.js';

export function offerPoseActions(editor: () => PoseEditor | undefined): void {
	offerAction('toggleOccluded', {
		run: () => editor()?.toggleOccluded(),
		enabled: () => !!editor()?.canToggleOccluded
	});
	offerAction('markNotPresent', {
		run: () => editor()?.markNotPresent(),
		enabled: () => !!editor()?.canMarkNotPresent,
		disabledReason: () => editor()?.absenceDisabledReason
	});
}

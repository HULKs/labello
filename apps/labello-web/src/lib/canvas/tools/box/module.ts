/**
 * The box tool's registry entry: the first editor (F9). Its key and draft
 * fields must match the server's `bounding_box` descriptor; the registry
 * makes the kind read-only if they drift.
 */
import type { EditorModule } from '../../editors/registry.js';

export const boxEditorModule = {
	key: { id: 'bounding_box', revision: 1 },
	draftFields: ['x', 'y', 'width', 'height'],
	geometry: 'box'
} as const satisfies EditorModule;

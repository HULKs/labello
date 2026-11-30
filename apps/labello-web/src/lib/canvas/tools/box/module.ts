/**
 * The box tool's registry entry: the first editor (F9). Its key and draft
 * fields must match the server's `bounding_box` descriptor; the registry
 * makes the kind read-only if they drift.
 */
import { defineEditorModule } from '../../editors/module.js';
import BoxGeometryFields from './BoxGeometryFields.svelte';
import BoxObjectList from './BoxObjectList.svelte';
import BoxOverlay from './BoxOverlay.svelte';
import { BoxEditor } from './editor.svelte.js';
import type { BoxDraft } from './model.js';

export const boxEditorModule = defineEditorModule<BoxDraft, BoxEditor>({
	key: { id: 'bounding_box', revision: 1 },
	draftFields: ['x', 'y', 'width', 'height'],
	geometry: 'box',
	create: (init) => new BoxEditor(init),
	Overlay: BoxOverlay,
	ObjectList: BoxObjectList,
	Inspector: BoxGeometryFields
});

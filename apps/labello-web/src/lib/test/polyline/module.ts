import { defineEditorModule, type EditorModule } from '#lib/canvas/editors/module.js';
import { PolylineEditor, type PolylineDraft } from './editor.js';
import PolylineList from './PolylineList.svelte';
import PolylineOverlay from './PolylineOverlay.svelte';

/** The typed module, before registration erases it. */
export const polylineModuleTyped = {
	key: { id: 'polyline', revision: 1 },
	draftFields: ['points'],
	geometry: 'polyline',
	create: (init) => new PolylineEditor(init),
	Overlay: PolylineOverlay,
	ObjectList: PolylineList
} satisfies EditorModule<PolylineDraft, PolylineEditor>;

export const polylineModule = defineEditorModule(polylineModuleTyped);

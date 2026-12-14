/**
 * The pose tool's registry entry (F9). Its key and draft fields must match
 * the server's `skeleton` descriptor; the registry makes the kind read-only
 * if they drift. The overlay draws poses with their pinned templates, the
 * object list mirrors them and the inspector is the named point list.
 */
import { defineEditorModule } from '../../editors/module.js';
import { PoseEditor } from './editor.svelte.js';
import type { PoseDraft } from './model.js';
import PoseObjectList from './PoseObjectList.svelte';
import PoseOverlay from './PoseOverlay.svelte';
import PosePointList from './PosePointList.svelte';

export const poseEditorModule = defineEditorModule<PoseDraft, PoseEditor>({
	key: { id: 'skeleton', revision: 1 },
	draftFields: ['keypoints'],
	geometry: 'pose',
	create: (init) => new PoseEditor(init),
	Overlay: PoseOverlay,
	ObjectList: PoseObjectList,
	Inspector: PosePointList
});

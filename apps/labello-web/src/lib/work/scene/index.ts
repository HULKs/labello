import { boxScene } from './box.js';
import { poseScene } from './pose.js';
import type { SceneAdapter } from './types.js';

export * from './types.js';

/** Scene adapters bundled with this build, keyed like the editor registry. */
export const sceneAdapters: readonly SceneAdapter[] = [boxScene, poseScene];

export function sceneFor(kindId: string | undefined): SceneAdapter | undefined {
	return sceneAdapters.find((adapter) => adapter.kindId === kindId);
}

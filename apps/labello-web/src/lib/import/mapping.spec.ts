import { describe, expect, it } from 'vitest';
import { recordedImportDraft, type ImportDraft } from '#lib/api/contract.js';
import { buildMappings, choiceOf, editsOf, sourcesFor } from './mapping.js';

const draft = recordedImportDraft.draft as unknown as ImportDraft;

describe('import mappings', () => {
	it('keeps the folder’s own mapping when nothing was chosen', () => {
		expect(sourcesFor(draft, '0')).toEqual({
			boxes: ['direct', 'omit'],
			keypoints: ['guide', 'template', 'omit']
		});
		const { taskMappings, geometryMappings, skeletonMappings } = buildMappings(draft, {})!;
		expect(geometryMappings).toEqual(draft.mappings.geometryMappings);
		expect(taskMappings[0]?.task).toMatchObject({ taskId: 'bounding_box:person' });
		expect(skeletonMappings).toEqual([]);
	});

	it('drops every workflow of a class that is left out, and restores them', () => {
		const without = buildMappings(draft, { '0': { selected: false } })!;
		expect(without.taskMappings).toEqual([]);
		expect(without.geometryMappings).toEqual([]);
		const saved = { ...draft, mappings: { ...draft.mappings, ...without } };
		expect(editsOf(saved)['0']).toMatchObject({ selected: false });
		const again = buildMappings(saved, { '0': { selected: true } })!;
		expect(again.geometryMappings).toEqual(draft.mappings.geometryMappings);
		expect(again.taskMappings[0]?.task.classIds).toEqual(['person']);
	});

	it('links guided keypoints to their boxes and places template points', () => {
		const points = [
			{ name: 'head', x: 0.5, y: 0.1 },
			{ name: 'foot', x: 0.5, y: 0.9 }
		];
		const guided = buildMappings(draft, { '0': { keypoints: 'guide', points } })!;
		expect(guided.geometryMappings[1]).toMatchObject({ policy: 'manual_box_guide_v1' });
		expect(guided.taskMappings[1]?.task).toMatchObject({
			annotationType: 'skeleton',
			review: { workflow: 'approval' },
			manualBoxGuideMigration: { guideTaskId: 'bounding_box:person' }
		});
		expect(guided.skeletonMappings[0]?.sourceKeypointNames).toEqual([]);

		const placed = buildMappings(draft, { '0': { keypoints: 'template', points } })!;
		expect(placed.geometryMappings[1]?.parameters).toEqual(
			points.map((point) => ({ ...point, state: 'visible' }))
		);
		// A saved draft gives the same choices back.
		const saved = { ...draft, mappings: { ...draft.mappings, ...placed } };
		expect(choiceOf(saved, '0')).toMatchObject({ keypoints: 'template', points });
	});

	it('asks for the source keypoints again when the draft no longer names them', () => {
		const pose = {
			...draft,
			transformations: { '0': [{ policy: 'direct' as const, geometry: 'skeleton' as const }] }
		};
		expect(buildMappings(pose, { '0': { boxes: 'omit', keypoints: 'direct' } })).toBeNull();
	});
});

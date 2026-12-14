import { describe, expect, it } from 'vitest';
import { recordedImportDraft, type ImportDraft } from '#lib/api/contract.js';
import { buildMappings, choiceOf, editsOf, mappingIssues, sourcesFor } from './mapping.js';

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

	it('keeps task, guide, skeleton and class references together on reload', () => {
		const edits = {
			'0': {
				classId: 'actor',
				boxesId: 'bounds',
				keypointsId: 'landmarks',
				keypoints: 'guide' as const,
				points: [{ name: 'head', x: 0.5, y: 0.5 }]
			}
		};
		const mappings = buildMappings(draft, edits)!;
		expect(mappings.taskMappings.map((r) => [r.task.taskId, r.task.classIds])).toEqual([
			['bounds', ['actor']],
			['landmarks', ['actor']]
		]);
		expect(mappings.taskMappings[1]?.task.manualBoxGuideMigration?.guideTaskId).toBe('bounds');
		expect(mappings.skeletonMappings[0]?.targetTaskId).toBe('landmarks');
		const saved = { ...draft, mappings: { ...draft.mappings, ...mappings } };
		expect(buildMappings(saved, editsOf(saved))).toEqual(mappings);
		expect(mappingIssues(saved, { '0': { keypointsId: 'bounds' } })['0']).toContain('used twice');
		expect(mappingIssues(saved, { '0': { classId: '../actor' } })['0']).toContain('safe class ID');
	});

	it('preserves envelope parameters across edits and rejects fractional minimum size', () => {
		const mappings = buildMappings(draft, {
			'0': { boxes: 'keypoints', paddingRatio: 0.125, minimumPixels: 7, includeHidden: true }
		})!;
		const saved = { ...draft, mappings: { ...draft.mappings, ...mappings } };
		expect(choiceOf(saved, '0')).toMatchObject({
			paddingRatio: 0.125,
			minimumPixels: 7,
			includeHidden: true
		});
		expect(buildMappings(saved, { '0': { className: 'Changed' } })?.geometryMappings).toEqual(
			mappings.geometryMappings
		);
		expect(mappingIssues(saved, { '0': { minimumPixels: 1.5 } })['0']).toContain('whole number');
		expect(mappingIssues(saved, { '0': { paddingRatio: NaN } })['0']).toContain('padding');
	});

	it.each([
		['padding_ratio', 'min_pixels', 'hidden'],
		['padding', 'minimum_pixels', 'include_hidden'],
		['paddingRatio', 'minPixels', 'includeHidden']
	])('retains envelope values stored under %s, %s and %s', (padding, minimum, hidden) => {
		const mappings = buildMappings(draft, { '0': { boxes: 'keypoints' } })!;
		mappings.geometryMappings[0]!.parameters = [
			{ name: padding, value: 0.1 },
			{ name: minimum, value: 8 },
			{ name: hidden, value: true }
		];
		const saved = { ...draft, mappings: { ...draft.mappings, ...mappings } };
		expect(editsOf(saved)['0']).toMatchObject({
			paddingRatio: 0.1,
			minimumPixels: 8,
			includeHidden: true
		});
		expect(
			buildMappings(saved, { '0': { className: 'Changed' } })?.geometryMappings[0]?.parameters
		).toEqual([
			{ name: 'paddingRatio', value: 0.1 },
			{ name: 'minimumPixels', value: 8 },
			{ name: 'includeHidden', value: true }
		]);
	});

	it('preserves saved skeleton policy, required slots and edges when editing template coordinates', () => {
		const points = [
			{ name: 'head', x: 0.2, y: 0.3, state: 'visible' as const },
			{ name: 'foot', x: 0.7, y: 0.8, state: 'absent' as const }
		];
		const mappings = buildMappings(draft, { '0': { keypoints: 'template', points } })!;
		const layout = mappings.skeletonMappings[0]!.skeleton;
		layout.allowHidden = false;
		layout.keypoints[0]!.required = true;
		layout.edges = [{ from: 'head', to: 'foot' }];
		const saved = { ...draft, mappings: { ...draft.mappings, ...mappings } };
		expect(buildMappings(saved, { '0': { points } })?.skeletonMappings[0]?.skeleton).toEqual(
			layout
		);
		expect(choiceOf(saved, '0').points).toEqual(points);
		expect(
			mappingIssues(saved, { '0': { points: points.map((p) => ({ ...p, state: 'absent' })) } })['0']
		).toContain('at least one');
	});
	it('asks for the source keypoints again when the draft no longer names them', () => {
		const pose = {
			...draft,
			transformations: { '0': [{ policy: 'direct' as const, geometry: 'skeleton' as const }] }
		};
		expect(buildMappings(pose, { '0': { boxes: 'omit', keypoints: 'direct' } })).toBeNull();
	});
});

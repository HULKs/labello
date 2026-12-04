import { expect, it } from 'vitest';
import type { PoseTemplateRead } from '#lib/api/contract.js';
import { pointEnds, renamePoint, removePoint } from './configuration.js';
import { editableLayout, templateChange } from './template.js';
function template(): PoseTemplateRead {
	const layout = {
		keypoints: [
			{ name: 'head', required: true },
			{ name: 'tail', required: false }
		],
		edges: [{ from: 'head', to: 'tail' }],
		allowHidden: false,
		allowAbsent: true
	};
	return {
		expectedRevision: 'config',
		currentPin: { templateId: 'pose', revision: 'pin' },
		history: {
			revisions: [{ templateId: 'pose', layout }],
			mappings: [],
			presentation: { head: { label: 'Head', color: '#abcdef', description: 'Original' } }
		}
	};
}
it('renames edge endpoints, carries metadata by landmark and explicitly accounts for additions and drops', () => {
	const source = template(),
		draft = editableLayout(source)!;
	expect(templateChange(source, draft)).toEqual({});
	renamePoint(draft, 0, 'nose', pointEnds(draft, 0));
	expect(draft.edges).toEqual([{ from: 'nose', to: 'tail' }]);
	removePoint(draft, 1);
	draft.keypoints.unshift({ name: 'ear', required: false });
	draft.allowHidden = true;
	expect(templateChange(source, draft).change).toMatchObject({
		kind: 'revision',
		added: ['ear'],
		previous: { head: { kind: 'keep', slot: 'nose' }, tail: { kind: 'drop' } },
		layout: {
			edges: [],
			allowHidden: true,
			keypoints: [
				{ name: 'ear', required: false },
				{ name: 'nose', required: true }
			]
		},
		presentation: { nose: { label: 'Head', color: '#abcdef', description: 'Original' } }
	});
	expect(source.history.revisions[0]!.layout.edges[0]?.from).toBe('head');
});
it('keeps presentation independent of layout and refuses duplicate, retired and reassigned IDs', () => {
	const source = template(),
		draft = editableLayout(source)!;
	draft.keypoints[0]!.description = 'Changed';
	expect(templateChange(source, draft).change?.kind).toBe('presentation');
	draft.keypoints[1]!.name = 'head';
	expect(templateChange(source, draft).problem).toContain('unique');
	draft.keypoints[1]!.name = 'retired';
	source.history.mappings.push({
		from: source.currentPin,
		to: source.currentPin,
		previous: { retired: { kind: 'drop' } },
		added: []
	});
	expect(templateChange(source, draft).problem).toContain('retired');
});

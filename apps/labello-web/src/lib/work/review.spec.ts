import { describe, expect, it } from 'vitest';
import { recordedReviewWorkspace, type ReviewWorkspace } from '#lib/api/contract.js';
import { workspace } from '#lib/strings/en.js';
import {
	commentLimit,
	hasCorrection,
	localProposal,
	reviewBlock,
	utf8Length,
	withDisposition
} from './review.js';

const recorded = recordedReviewWorkspace as unknown as ReviewWorkspace;
const box = (x: number) => ({ kind: 'box', x, y: 0.1, width: 0.2, height: 0.2 }) as const;

describe('review rules', () => {
	it('count the comment budget in UTF-8 bytes, not characters', () => {
		expect(commentLimit).toBe(2000);
		expect(utf8Length('abc')).toBe(3);
		expect(utf8Length('Größe')).toBe(7);
		expect(utf8Length('🤖')).toBe(4);
	});

	it('treat only changes as a correction: a comment alone never rejects', () => {
		expect(hasCorrection({ kind: 'review', changes: [], comment: 'Looks off' })).toBe(false);
		expect(
			hasCorrection({
				kind: 'review',
				changes: [
					{
						kind: 'annotation',
						change: { kind: 'remove', annotationId: 'a', expectedVersion: 1 }
					}
				],
				comment: null
			})
		).toBe(true);
		expect(hasCorrection(undefined)).toBe(false);
	});

	it('report the server’s blocker, but leave draft-derived ones to the local draft', () => {
		expect(reviewBlock(recorded, 'approveUnchanged')).toBeUndefined();
		// Recorded: noSubstantiveChanges for an unchanged draft; the local draft may be newer.
		expect(reviewBlock(recorded, 'submitCorrection')).toBeUndefined();
		const blocked: ReviewWorkspace = {
			...recorded,
			operations: [{ action: 'approveUnchanged', blocked: 'independentReviewerRequired' }]
		};
		expect(reviewBlock(blocked, 'approveUnchanged')).toBe('independentReviewerRequired');
		expect(workspace.review.blocked[reviewBlock(blocked, 'approveUnchanged')!]).toContain(
			'Another reviewer'
		);
		expect(reviewBlock(undefined, 'approveUnchanged')).toBeUndefined();
	});

	it('compare against the local draft: edits, removals and additions become the proposal', () => {
		const annotations = [
			{ annotationId: 'a', classId: 'robot', geometry: box(0.1), version: 2 },
			{ annotationId: 'b', classId: 'robot', geometry: box(0.5), version: 1 }
		];
		const proposal = localProposal(annotations, recorded, {
			kind: 'review',
			comment: null,
			changes: [
				{
					kind: 'annotation',
					change: { kind: 'edit', annotationId: 'a', expectedVersion: 2, geometry: box(0.2) }
				},
				{ kind: 'annotation', change: { kind: 'remove', annotationId: 'b', expectedVersion: 1 } },
				{
					kind: 'annotation',
					change: { kind: 'add', annotationId: 'c', classId: 'robot', geometry: box(0.7) }
				}
			]
		});
		expect(proposal.proposal).toEqual([
			{ annotationId: 'a', classId: 'robot', geometry: box(0.2) },
			{ annotationId: 'c', classId: 'robot', geometry: box(0.7) }
		]);
		expect(proposal.changes).toHaveLength(3);
		expect(localProposal(annotations, recorded, undefined).proposal).toEqual(recorded.proposal);
	});

	it('replace a converted box’s disposition and drop the excluded pose’s other change', () => {
		const annotated = {
			objectGroupId: 'g',
			version: 3,
			status: { kind: 'annotated' as const, annotationId: 'a', version: 1 }
		};
		const local = {
			kind: 'review' as const,
			comment: 'why',
			changes: [
				{
					kind: 'annotation' as const,
					change: {
						kind: 'edit' as const,
						annotationId: 'a',
						expectedVersion: 1,
						geometry: box(0.2)
					}
				}
			]
		};
		const exclude = { kind: 'exclude' as const, reason: 'other' as const, note: 'Mirror image' };
		const excluded = withDisposition(local, annotated, exclude);
		expect(excluded.changes).toEqual([
			{ kind: 'disposition', objectGroupId: 'g', expectedVersion: 3, replacement: exclude }
		]);
		expect(excluded.comment).toBe('why');
		expect(
			localProposal(
				[{ annotationId: 'a', classId: 'robot', geometry: box(0.1), version: 1 }],
				{ ...recorded, dispositions: [annotated] },
				excluded
			).proposal
		).toEqual([]);
		expect(withDisposition(excluded, annotated, undefined).changes).toEqual([]);
	});

	it('show return times in UTC', () => {
		expect(workspace.review.returned.at('2026-01-02T10:30:00+01:00')).toBe('2026-01-02 09:30 UTC');
		expect(workspace.review.returned.at('later')).toBe('later');
	});
});

import { expect, it } from 'vitest';
import type { InspectionAnnotations } from '#lib/api/contract.js';
import type { ApiResult } from '#lib/api/client.js';
import { readAnnotations } from './annotations.js';
import type { RevisionQuery } from '#lib/api/resources.js';

it('discards the first cut and its statuses when the continuation is stale', async () => {
	const requests: RevisionQuery[] = [];
	const page = (revision: string, nextAfter: string | null): ApiResult<InspectionAnnotations> => ({
		ok: true,
		value: {
			sequence: '8',
			revision,
			items: [
				{
					annotationId: revision,
					workflowId: 'w',
					classId: 'ball',
					geometry: { type: 'bounding_box', geometry: { x: 0, y: 0, width: 1, height: 1 } }
				}
			],
			workflowStatus: { w: revision },
			nextAfter
		}
	});
	const results = [
		page('old', 'a'),
		{
			ok: false as const,
			failure: {
				kind: 'rejected' as const,
				status: 409,
				envelope: {
					code: 'staleInspectionCursor' as const,
					fieldErrors: [],
					message: 'changed',
					requestId: 'test'
				}
			}
		},
		page('fresh', null)
	];
	const answer = await readAnnotations((q) => {
		requests.push(q);
		return Promise.resolve(results.shift()!);
	}, new AbortController().signal);
	expect(requests).toEqual([
		{ limit: 100 },
		{ after: 'a', revision: 'old', limit: 100 },
		{ limit: 100 }
	]);
	expect(answer.items.map((a) => a.annotationId)).toEqual(['fresh']);
	expect(answer.workflowStatus).toEqual({ w: 'fresh' });
});

it('rejects a continuation from another annotation revision and ignores a final response after closing', async () => {
	const page = (revision: string, nextAfter: string | null): ApiResult<InspectionAnnotations> => ({
		ok: true,
		value: { sequence: '2', revision, nextAfter, items: [] }
	});
	const ctl = new AbortController();
	const pages = [page('one', 'anchor'), page('two', null)];
	await expect(readAnnotations(() => Promise.resolve(pages.shift()!), ctl.signal)).rejects.toThrow(
		'revision changed'
	);
	await expect(
		readAnnotations(() => {
			ctl.abort();
			return Promise.resolve(page('one', null));
		}, ctl.signal)
	).rejects.toThrow();
});

it.each(['cursor', 'annotation'] as const)(
	'rejects a repeated %s across pages',
	async (duplicate) => {
		const mark = {
			annotationId: 'box-1',
			classId: 'ball',
			workflowId: 'boxes',
			geometry: { type: 'bounding_box' as const, geometry: { x: 0, y: 0, width: 1, height: 1 } }
		};
		const pages: InspectionAnnotations[] = [
			{ revision: 'r', sequence: '1', nextAfter: 'anchor', items: [mark] },
			{
				revision: 'r',
				sequence: '1',
				nextAfter: duplicate === 'cursor' ? 'anchor' : null,
				items: duplicate === 'annotation' ? [mark] : []
			}
		];
		await expect(
			readAnnotations(
				() => Promise.resolve({ ok: true, value: pages.shift()! }),
				new AbortController().signal
			)
		).rejects.toThrow('Repeated inspection ' + duplicate);
		expect(pages).toHaveLength(0);
	}
);

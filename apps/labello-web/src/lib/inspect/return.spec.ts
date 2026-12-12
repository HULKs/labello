import { describe, expect, it } from 'vitest';
import type { ApiResult } from '#lib/api/client.js';
import type { InspectionReturn, InspectionReturnResult } from '#lib/api/contract.js';
import { ReturnFlow, returnProblems } from './return.svelte.js';

function memoryStore() {
	const values = new Map<string, string>();
	return {
		values,
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => void values.set(key, value),
		removeItem: (key: string) => void values.delete(key)
	};
}

const scope = { userId: 'u1', datasetId: 'ds', imageId: 'img-1' };
const ok = (sequence: string): ApiResult<InspectionReturnResult> => ({
	ok: true,
	value: { sequence }
});
const rejected = (
	code: 'staleInspectionSequence' | 'conflict',
	status = 409
): ApiResult<InspectionReturnResult> => ({
	ok: false,
	failure: {
		kind: 'rejected',
		status,
		envelope: { code, message: '', fieldErrors: [], requestId: 'r' }
	}
});

function flowWith(answers: ApiResult<InspectionReturnResult>[]) {
	const sent: InspectionReturn[] = [];
	const store = memoryStore();
	let ids = 0;
	const flow = new ReturnFlow(
		scope,
		(body) => {
			sent.push(body);
			return Promise.resolve(answers.shift() ?? ok('99'));
		},
		{ newId: () => `request-${++ids}`, store }
	);
	flow.draft = { workflows: ['bounding_box:robot'], reason: ' Wrong class ' };
	return { flow, sent, store };
}

describe('return to review', () => {
	it('checks the selection, the reason and the 100-workflow cap locally', () => {
		expect(returnProblems({ workflows: [], reason: '' })).toEqual(['noWorkflow', 'noReason']);
		const many = Array.from({ length: 101 }, (_, index) => `w${index}`);
		expect(returnProblems({ workflows: many, reason: 'x' })).toEqual(['tooManyWorkflows']);
		expect(returnProblems({ workflows: ['w'], reason: 'é'.repeat(1001) })).toEqual([
			'reasonTooLong'
		]);
	});

	it('sends a trimmed reason with the expected sequence and clears the kept draft', async () => {
		const { flow, sent, store } = flowWith([ok('8')]);
		await flow.submit('7');
		expect(sent).toEqual([
			{
				requestId: 'request-1',
				expectedSequence: '7',
				taskIds: ['bounding_box:robot'],
				reason: 'Wrong class'
			}
		]);
		expect(flow.phase).toEqual({ kind: 'done', sequence: '8' });
		expect(store.values.size).toBe(0);
	});

	it('keeps the reason on a stale image and reconfirms with a new request ID and sequence', async () => {
		const { flow, sent } = flowWith([rejected('staleInspectionSequence'), ok('10')]);
		await flow.submit('7');
		expect(flow.phase.kind).toBe('stale');
		expect(flow.draft.reason).toBe(' Wrong class ');
		await flow.submit('9');
		expect(sent.map((body) => [body.requestId, body.expectedSequence])).toEqual([
			['request-1', '7'],
			['request-2', '9']
		]);
		expect(flow.phase.kind).toBe('done');
	});

	it('retries an unknown outcome with the identical body', async () => {
		const { flow, sent } = flowWith([{ ok: false, failure: { kind: 'unreachable' } }, ok('8')]);
		await flow.submit('7');
		expect(flow.phase.kind).toBe('unknown');
		await flow.retry();
		expect(sent[1]).toEqual(sent[0]);
		expect(flow.phase.kind).toBe('done');
	});

	it('reports a refused selection and lets the user edit it', async () => {
		const { flow } = flowWith([rejected('conflict')]);
		await flow.submit('7');
		expect(flow.phase.kind).toBe('rejected');
		flow.edit();
		expect(flow.phase.kind).toBe('editing');
	});

	it('restores the typed draft after a reload, never from the URL', () => {
		const store = memoryStore();
		const first = new ReturnFlow(scope, () => Promise.resolve(ok('1')), { store });
		first.draft = { workflows: ['w'], reason: 'Keep me' };
		first.keep();
		const reloaded = new ReturnFlow(scope, () => Promise.resolve(ok('1')), { store });
		expect(reloaded.draft).toEqual({ workflows: ['w'], reason: 'Keep me' });
		// Another account in the same tab never sees it.
		const other = { ...scope, userId: 'u2' };
		const theirs = new ReturnFlow(other, () => Promise.resolve(ok('1')), { store });
		expect(theirs.draft).toEqual({ workflows: [], reason: '' });
	});

	it('repeats the identical return after a reload that lost the answer', async () => {
		const store = memoryStore();
		const sent: InspectionReturn[] = [];
		const first = new ReturnFlow(
			scope,
			(body) => {
				sent.push(body);
				return new Promise(() => {});
			},
			{ store }
		);
		first.draft = { workflows: ['w'], reason: 'Clipped' };
		void first.submit('7');
		const reloaded = new ReturnFlow(
			scope,
			(body) => {
				sent.push(body);
				return Promise.resolve(ok('8'));
			},
			{ store }
		);
		expect(reloaded.phase.kind).toBe('unknown');
		await reloaded.retry();
		expect(sent[1]).toEqual(sent[0]);
		expect(store.values.size).toBe(0);
	});
});

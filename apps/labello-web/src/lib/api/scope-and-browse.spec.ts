import { expect, it } from 'vitest';
import { createLabelloApi } from './client.js';

function respondingWith(value: unknown) {
	return createLabelloApi({
		baseUrl: 'http://fixture.invalid/api',
		fetch: () => Promise.resolve(Response.json(value))
	});
}

const pair = { workflowId: 'boxes', configId: 'balls', paused: false };
const scope = { revision: 'r', scopes: [pair], retainedResults: 1, affectedRuns: 1 };
const signal = new AbortController().signal;

it.each([
	{ ...scope, retainedResults: -1 },
	{ ...scope, affectedRuns: 0x100000000 },
	{ ...scope, scopes: [pair, pair] },
	{ ...scope, scopes: [{ ...pair, workflowId: 'other' }] }
])('refuses inconsistent counts or identities before a reset can be confirmed', async (value) => {
	const api = respondingWith(value);
	expect(
		await api.predictions.scope(
			'ds',
			{
				action: 'reset',
				scope: { kind: 'workflow', workflowId: 'boxes' }
			},
			signal
		)
	).toEqual({ ok: false, failure: { kind: 'unexpected', status: 200 } });
});

it('refuses reset consequences attached to a resume', async () => {
	const api = respondingWith(scope);
	expect(
		await api.predictions.scope('ds', { action: 'resume', scope: { kind: 'dataset' } }, signal)
	).toEqual({ ok: false, failure: { kind: 'unexpected', status: 200 } });
});

const file = {
	name: 'labels.json',
	relativePath: 'source/labels.json',
	kind: 'file',
	fileId: 'file-1'
};
it.each([
	[{ ...file, relativePath: 'other/labels.json' }],
	[{ ...file, fileId: null }],
	[file, file]
])(
	'rejects source pages that cannot identify an entry in the opened folder',
	async (...entries) => {
		const api = respondingWith({ relativePath: 'source', nextOffset: null, entries });
		expect(
			await api.imports.browseSource('job', { relativePath: 'source', mode: 'descriptors' }, signal)
		).toEqual({ ok: false, failure: { kind: 'unexpected', status: 200 } });
	}
);

it('rejects import occurrences belonging to another finding or repeated in one page', async () => {
	const example = {
		code: 'duplicate',
		diagnosticId: 'duplicate:1',
		severity: 'warning',
		safeSummary: 'Duplicate row'
	};
	for (const entries of [[{ ...example, code: 'other' }], [example, example]]) {
		const api = respondingWith({ diagnostics: entries, total: 4, nextCursor: '2' });
		expect(await api.imports.diagnostics('job', 'duplicate', undefined, signal)).toEqual({
			ok: false,
			failure: { kind: 'unexpected', status: 200 }
		});
	}
});

it('rejects a page with occurrences outside the selected severity', async () => {
	const api = respondingWith({
		diagnostics: [
			{
				code: 'duplicate',
				diagnosticId: 'duplicate:1',
				severity: 'warning',
				safeSummary: 'Duplicate row'
			}
		],
		total: 1
	});
	expect(await api.imports.diagnostics('job', 'duplicate', undefined, signal, 'error')).toEqual({
		ok: false,
		failure: { kind: 'unexpected', status: 200 }
	});
});

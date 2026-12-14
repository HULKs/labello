import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { recorded, recordedWork } from '#lib/dev/fixtures.js';
import { scenarioCsrfToken, scenarioHandlers, scenarioSelection } from '#lib/dev/scenarios.js';
import type { WorkspaceTarget } from './contract.js';
import { createLabelloApi, githubSignInHref } from './client.js';
import { decodeSessionEvent } from './decode.js';

const server = setupServer();
const baseUrl = 'http://labello.test/api';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const api = () => createLabelloApi({ baseUrl, csrfToken: () => scenarioCsrfToken });

const selection = (workspaceToken: string) =>
	({
		selection: { ...scenarioSelection, kind: 'annotation', variant: 'objects', workspaceToken }
	}) as const;

it('keeps unmodelled scenario requests away from the live API', async () => {
	server.use(...scenarioHandlers('workbench'));
	for (const method of ['GET', 'POST']) {
		const response = await fetch(`${baseUrl}/unmodelled/resource`, { method });
		expect(response.status).toBe(501);
	}
});

describe('generated workspace operations', () => {
	it.each(['empty', 'blocked', 'retryLater'] as const)(
		'decode the recorded %s acquisition outcome',
		async (scenario) => {
			server.use(...scenarioHandlers(scenario));
			const result = await api().acquireWork(selection('tab'));
			expect(result).toEqual({ ok: true, value: recorded[scenario] });
		}
	);

	it('open a workspace, acquire, display, save a draft and confirm with the session CSRF token', async () => {
		server.use(...scenarioHandlers('claimed'));
		const client = api();
		const opened = await client.openWorkspace();
		if (!opened.ok) throw new Error('expected a workspace');
		const token = opened.value.workspaceToken;
		const acquired = await client.acquireWork(selection(token));
		if (!acquired.ok || acquired.value.outcome !== 'claimed') throw new Error('expected a claim');
		const { item } = acquired.value;
		expect(item).toMatchObject({
			assignmentId: recordedWork.claimed.item.assignmentId,
			writable: true
		});
		const target: WorkspaceTarget = {
			workspaceToken: token,
			generation: item.generation,
			kind: 'annotation',
			item: {
				datasetId: scenarioSelection.datasetId,
				taskId: item.taskId,
				imageId: item.imageId,
				assignmentId: item.assignmentId
			}
		};
		const displayed = await client.displayWork(target);
		if (!displayed.ok) throw new Error('expected a display');
		expect(displayed.value.revision).not.toBe(item.revision);
		const geometry = { kind: 'box', x: 0.2, y: 0.2, width: 0.4, height: 0.4 } as const;
		const saved = await client.workCommand({
			target,
			expectedRevision: displayed.value.revision,
			operationId: 'save-1',
			intent: { kind: 'saveDraft', draft: { kind: 'object', geometry } }
		});
		expect(saved).toMatchObject({ ok: true, value: { outcome: 'committed' } });
		const redisplayed = await client.displayWork(target);
		if (!redisplayed.ok) throw new Error('expected a display');
		expect(redisplayed.value.editor?.draft).toEqual({ kind: 'object', geometry });
		const confirmed = await client.workCommand({
			target,
			expectedRevision: redisplayed.value.revision,
			operationId: 'confirm-1',
			intent: { kind: 'confirm', changes: [] }
		});
		expect(confirmed).toMatchObject({
			ok: true,
			value: {
				outcome: 'confirmed',
				receipt: { operationId: 'confirm-1' },
				next: { outcome: 'empty' }
			}
		});
		expect(await client.leaveWork({ ...selection(token).selection, transferred: {} })).toEqual({
			ok: true,
			value: null
		});
	});

	it('take over another workspace’s lease with the observed generation', async () => {
		server.use(...scenarioHandlers('otherTab'));
		const client = api();
		const opened = await client.openWorkspace();
		if (!opened.ok) throw new Error('expected a workspace');
		const acquired = await client.acquireWork(selection(opened.value.workspaceToken));
		if (!acquired.ok || acquired.value.outcome !== 'claimed') throw new Error('expected a claim');
		expect(acquired.value.item.writable).toBe(false);
		expect(acquired.value.item.editor?.blocked).toEqual(['ownedByAnotherWorkspace']);
		const { item } = acquired.value;
		const result = await client.takeOverWork({
			workspaceToken: opened.value.workspaceToken,
			generation: item.generation,
			kind: 'annotation',
			item: { ...scenarioSelection, imageId: item.imageId, assignmentId: item.assignmentId }
		});
		expect(result).toEqual({
			ok: true,
			// The legacy assignment moves to a fenced replacement, as on the server.
			value: { assignmentId: 'tab_scenario-1', generation: recordedWork.takeover.generation }
		});
	});

	it('map the recorded error envelope to a rejected failure with its request ID', async () => {
		server.use(...scenarioHandlers('errorEnvelope'));
		const denied: string[] = [];
		const client = createLabelloApi({ baseUrl, onWorkDenied: (token) => denied.push(token) });
		const result = await client.acquireWork(selection('tab'));
		expect(denied).toEqual(['tab']);
		expect(result).toEqual({
			ok: false,
			failure: { kind: 'rejected', status: 403, envelope: recorded.errorEnvelope }
		});
	});

	it('binds membership reads to the matching visit at dispatch, excluding other scopes and cancellations', async () => {
		const denied: string[] = [];
		let current = 'first';
		const client = createLabelloApi({
			baseUrl,
			workspaceFor: (id, kind) => (id === 'active' && kind !== 'review' ? current : undefined),
			onWorkDenied: (token) => denied.push(token),
			fetch: () => Promise.resolve(new Response(null, { status: 403 }))
		});
		const signal = new AbortController();
		const cancelled = client.stats.progress('active', signal.signal);
		signal.abort();
		const requests = [
			client.stats.header('active'),
			client.stats.progress('active'),
			client.stats.images('active', {}),
			client.stats.summary('active'),
			client.stats.chart({ datasetId: 'active', start: '2026-01-01', end: '2026-01-01' }),
			client.stats.rankings({
				datasetId: 'active',
				metric: 'score',
				period: 'overall',
				offset: 0,
				limit: 1
			}),
			client.datasetSchema('active'),
			client.workflowReasons('active', 'item'),
			client.reviewSubmitters('active', 'item', new AbortController().signal),
			client.workAvailability('active', 'annotation')
		];
		current = 'next';
		await Promise.all([
			...requests,
			cancelled,
			client.stats.summary(null),
			client.stats.progress('other'),
			client.workAvailability('active', 'review')
		]);
		expect(denied).toEqual(requests.map(() => 'first'));
	});

	it('omit the CSRF header without a session and surface the rejection', async () => {
		server.use(...scenarioHandlers('claimed'));
		const denied: string[] = [];
		const client = createLabelloApi({
			baseUrl,
			onWorkDenied: (token) => denied.push(token),
			onUnauthorized: () => denied.push('unbound')
		});
		const result = await client.workCommand({
			operationId: 'operation-1',
			expectedRevision: recordedWork.claimed.item.revision,
			intent: { kind: 'confirm', changes: [] },
			target: {
				workspaceToken: 'tab',
				generation: '1',
				kind: 'annotation',
				item: { ...scenarioSelection, imageId: 'img', assignmentId: 'a' }
			}
		});
		expect(denied).toEqual(['tab']);
		expect(result.ok).toBe(false);
		expect(!result.ok && result.failure.kind === 'rejected' && result.failure.envelope.code).toBe(
			'csrfFailure'
		);
	});

	it('report a lost connection as unreachable', async () => {
		server.use(http.post('*/api/work/acquire', () => HttpResponse.error()));
		expect(await api().acquireWork(selection('tab'))).toEqual({
			ok: false,
			failure: { kind: 'unreachable' }
		});
	});

	it.each([
		['an unknown outcome', 200, { outcome: 'somethingNew' }],
		[
			'an unsafe lease generation',
			200,
			{ ...recordedWork.claimed, item: { ...recordedWork.claimed.item, generation: '1e3' } }
		],
		['a legacy error body', 500, { error: 'safe public message' }],
		['a non-JSON body', 502, 'Bad Gateway']
	])('report %s as unexpected', async (_label, status, body) => {
		server.use(
			http.post('*/api/work/acquire', () =>
				typeof body === 'string'
					? new HttpResponse(body, { status })
					: HttpResponse.json(body, { status })
			)
		);
		expect(await api().acquireWork(selection('tab'))).toEqual({
			ok: false,
			failure: { kind: 'unexpected', status }
		});
	});
});

describe('generated session operations', () => {
	it('read the session, the dataset list and the build through the contract', async () => {
		server.use(...scenarioHandlers('claimed'));
		const client = api();
		const session = await client.session();
		expect(session.ok && session.value.account.userId).toBe('scenario-annotator');
		const datasets = await client.datasets();
		expect(datasets.ok && datasets.value.map((dataset) => dataset.datasetId)).toEqual([
			'ds',
			'archive'
		]);
		expect(await client.buildInformation()).toEqual({
			ok: true,
			value: { releaseTag: null, sourceCommit: null }
		});
	});

	it('answer a signed-out session read with the unauthenticated envelope and no 401 hook', async () => {
		server.use(...scenarioHandlers('signedOut'));
		const unauthorized: unknown[] = [];
		const client = createLabelloApi({ baseUrl, onUnauthorized: (f) => unauthorized.push(f) });
		const result = await client.session();
		expect(result.ok || result.failure).toMatchObject({
			kind: 'rejected',
			status: 401,
			envelope: { code: 'unauthenticated' }
		});
		expect(unauthorized).toEqual([]);
		// Any other 401 tells the shell to revalidate the session.
		await client.datasets();
		expect(unauthorized).toHaveLength(1);
	});

	it('sign out with the session CSRF token', async () => {
		server.use(...scenarioHandlers('claimed'));
		expect(await createLabelloApi({ baseUrl }).logout()).toMatchObject({
			ok: false,
			failure: { status: 401, envelope: { code: 'csrfFailure' } }
		});
		expect(await api().logout()).toEqual({ ok: true, value: undefined });
	});

	it('point GitHub sign-in back at an in-app path on this origin', () => {
		expect(githubSignInHref('/datasets/ds/annotate?workflow=w', 'http://app.test')).toBe(
			'/api/auth/github/login?returnTo=http%3A%2F%2Fapp.test%2Fdatasets%2Fds%2Fannotate%3Fworkflow%3Dw'
		);
	});
});

describe('stream frames', () => {
	it('decode known events and reject anything else', () => {
		expect(decodeSessionEvent('{"type":"datasetChanged","datasetId":"ds"}')).toEqual({
			type: 'datasetChanged',
			datasetId: 'ds'
		});
		expect(decodeSessionEvent('{"type":"datasetChanged"}')).toBeUndefined();
		expect(decodeSessionEvent('{"type":"somethingNew"}')).toBeUndefined();
		expect(decodeSessionEvent('not json')).toBeUndefined();
	});
});

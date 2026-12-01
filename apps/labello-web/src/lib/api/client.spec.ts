import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { recorded } from '#lib/dev/fixtures.js';
import { scenarioCsrfToken, scenarioHandlers, scenarioSelection } from '#lib/dev/scenarios.js';
import { createLabelloApi, githubSignInHref } from './client.js';
import { decodeSessionEvent } from './decode.js';

const server = setupServer();
const baseUrl = 'http://labello.test/api';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const api = () => createLabelloApi({ baseUrl, csrfToken: () => scenarioCsrfToken });

describe('generated box-object operations', () => {
	it.each(['empty', 'blocked', 'retryLater'] as const)(
		'decode the recorded %s acquisition outcome',
		async (scenario) => {
			server.use(...scenarioHandlers(scenario));
			const result = await api().acquireBoxObject(scenarioSelection);
			expect(result).toEqual({ ok: true, value: recorded[scenario] });
		}
	);

	it('acquire, display and confirm a claimed object with the session CSRF token', async () => {
		server.use(...scenarioHandlers('claimed'));
		const client = api();
		const acquired = await client.acquireBoxObject(scenarioSelection);
		expect(acquired).toEqual({ ok: true, value: recorded.claimed });
		const { outcome: _claimed, ...item } = recorded.claimed;
		const target = { datasetId: scenarioSelection.datasetId, ...item };
		const displayed = await client.displayBoxObject({
			datasetId: target.datasetId,
			taskId: item.taskId,
			imageId: item.imageId,
			assignmentId: item.assignmentId
		});
		expect(displayed).toEqual({ ok: true, value: item });
		const receipt = await client.confirmBoxObject({
			operationId: 'operation-1',
			expectedRevision: item.revision,
			target: {
				datasetId: target.datasetId,
				taskId: item.taskId,
				imageId: item.imageId,
				assignmentId: item.assignmentId
			}
		});
		expect(receipt).toEqual({
			ok: true,
			value: { eventId: recorded.duplicateReceipt.eventId, operationId: 'operation-1' }
		});
	});

	it('map the recorded error envelope to a rejected failure with its request ID', async () => {
		server.use(...scenarioHandlers('errorEnvelope'));
		const result = await api().acquireBoxObject(scenarioSelection);
		expect(result).toEqual({
			ok: false,
			failure: { kind: 'rejected', status: 403, envelope: recorded.errorEnvelope }
		});
	});

	it('omit the CSRF header without a session and surface the rejection', async () => {
		server.use(...scenarioHandlers('claimed'));
		const result = await createLabelloApi({ baseUrl }).confirmBoxObject({
			operationId: 'operation-1',
			expectedRevision: recorded.claimed.revision,
			target: { ...scenarioSelection, imageId: 'img', assignmentId: 'a' }
		});
		expect(result.ok).toBe(false);
		expect(!result.ok && result.failure.kind === 'rejected' && result.failure.envelope.code).toBe(
			'csrfFailure'
		);
	});

	it('report a lost connection as unreachable', async () => {
		server.use(http.post('*/api/work/box-objects/acquire', () => HttpResponse.error()));
		expect(await api().acquireBoxObject(scenarioSelection)).toEqual({
			ok: false,
			failure: { kind: 'unreachable' }
		});
	});

	it.each([
		['an unknown outcome', 200, { outcome: 'somethingNew' }],
		['a legacy error body', 500, { error: 'safe public message' }],
		['a non-JSON body', 502, 'Bad Gateway']
	])('report %s as unexpected', async (_label, status, body) => {
		server.use(
			http.post('*/api/work/box-objects/acquire', () =>
				typeof body === 'string'
					? new HttpResponse(body, { status })
					: HttpResponse.json(body, { status })
			)
		);
		expect(await api().acquireBoxObject(scenarioSelection)).toEqual({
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

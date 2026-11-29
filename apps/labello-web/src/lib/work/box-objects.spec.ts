import { describe, expect, it, vi } from 'vitest';
import { createLabelloApi, type ApiResult, type LabelloApi } from '#lib/api/client.js';
import type { AcquireOutcome } from '#lib/api/contract.js';
import { recorded } from '#lib/dev/fixtures.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken, scenarioSelection, type ScenarioName } from '#lib/dev/scenarios.js';
import { work as copy } from '#lib/strings/en.js';
import { BoxObjectsWork, retryDelay, type Scheduler } from './box-objects.svelte.js';

function scenarioApi(name: ScenarioName, seen: Request[] = []): LabelloApi {
	const fetch = scenarioFetch(name);
	return createLabelloApi({
		baseUrl: 'http://labello.test/api',
		csrfToken: () => scenarioCsrfToken,
		fetch: (request) => {
			seen.push(request.clone());
			return fetch(request);
		}
	});
}

async function settled(work: BoxObjectsWork, kind: string) {
	await vi.waitFor(() => expect(work.view.kind).toBe(kind));
}

async function displayed(work: BoxObjectsWork) {
	await vi.waitFor(() => {
		expect(work.view.kind === 'claimed' && work.view.displayed).toBe(true);
	});
}

async function confirmations(seen: Request[]) {
	const bodies = await Promise.all(
		seen
			.filter((request) => request.url.endsWith('/confirm'))
			.map(
				(request) => request.json() as Promise<{ operationId: string; expectedRevision: string }>
			)
	);
	return bodies;
}

describe('box-object work coordinator', () => {
	it('displays a claimed object, confirms it once and moves on to the next outcome', async () => {
		const seen: Request[] = [];
		const work = new BoxObjectsWork(scenarioApi('claimed', seen), { operationId: () => 'op-1' });
		work.open(scenarioSelection);
		await displayed(work);
		work.confirm();
		work.confirm();
		await settled(work, 'empty');
		expect(work.status).toBe(copy.confirmed);
		const sent = await confirmations(seen);
		expect(
			sent.map(({ operationId, expectedRevision }) => [operationId, expectedRevision])
		).toEqual([['op-1', recorded.claimed.revision]]);
	});

	it('requires a reload after a stale revision and confirms with the fresh one', async () => {
		const seen: Request[] = [];
		const ids = ['op-stale', 'op-fresh'];
		const work = new BoxObjectsWork(scenarioApi('conflict', seen), {
			operationId: () => ids.shift() ?? 'unexpected'
		});
		work.open(scenarioSelection);
		await displayed(work);
		work.confirm();
		await vi.waitFor(() =>
			expect(work.view.kind === 'claimed' && work.view.confirmation.kind).toBe('conflict')
		);
		work.confirm();
		work.reload();
		await vi.waitFor(() =>
			expect(work.view.kind === 'claimed' && work.view.confirmation.kind).toBe('idle')
		);
		work.confirm();
		await settled(work, 'empty');
		const sent = await confirmations(seen);
		expect(sent.map((body) => body.operationId)).toEqual(['op-stale', 'op-fresh']);
		expect(sent[0]?.expectedRevision).toBe(recorded.claimed.revision);
		expect(sent[1]?.expectedRevision).not.toBe(recorded.claimed.revision);
	});

	it('retries a confirmation whose response was lost with the same operation ID', async () => {
		const seen: Request[] = [];
		const ids = ['op-1', 'op-never'];
		const work = new BoxObjectsWork(scenarioApi('duplicateReceipt', seen), {
			operationId: () => ids.shift() ?? 'unexpected'
		});
		work.open(scenarioSelection);
		await displayed(work);
		work.confirm();
		await vi.waitFor(() =>
			expect(work.view.kind === 'claimed' && work.view.confirmation.kind).toBe('unreachable')
		);
		work.confirm();
		await settled(work, 'empty');
		expect((await confirmations(seen)).map((body) => body.operationId)).toEqual(['op-1', 'op-1']);
	});

	it('shows typed blocked reasons and rejected requests', async () => {
		const blocked = new BoxObjectsWork(scenarioApi('blocked'));
		blocked.open(scenarioSelection);
		await settled(blocked, 'blocked');
		expect(blocked.view).toEqual({ kind: 'blocked', reason: 'imbalanceLimit' });

		const denied = new BoxObjectsWork(scenarioApi('errorEnvelope'));
		denied.open(scenarioSelection);
		await settled(denied, 'failed');
		expect(denied.view).toEqual({
			kind: 'failed',
			failure: { kind: 'rejected', status: 403, envelope: recorded.errorEnvelope }
		});
	});

	it('checks again after retryLater with a growing delay', async () => {
		const timers: { ms: number; run: () => void }[] = [];
		const scheduler: Scheduler = {
			after: (ms, run) => {
				timers.push({ ms, run });
				return () => {};
			}
		};
		const work = new BoxObjectsWork(scenarioApi('retryLater'), { scheduler });
		work.open(scenarioSelection);
		await settled(work, 'retryLater');
		expect(timers.map((timer) => timer.ms)).toEqual([retryDelay(0)]);
		timers[0]?.run();
		await vi.waitFor(() => expect(timers.length).toBe(2));
		expect(timers[1]?.ms).toBe(retryDelay(1));
		expect(retryDelay(10)).toBe(30_000);
	});

	it('ignores a slow answer for a workflow the user already left', async () => {
		let release: (value: ApiResult<AcquireOutcome>) => void = () => {};
		const slow = new Promise<ApiResult<AcquireOutcome>>((resolve) => (release = resolve));
		const fast = scenarioApi('empty');
		const api: LabelloApi = {
			...fast,
			acquireBoxObject: (body) => (body.taskId === 'slow' ? slow : fast.acquireBoxObject(body))
		};
		const work = new BoxObjectsWork(api);
		work.open({ datasetId: 'ds', taskId: 'slow' });
		work.open({ datasetId: 'ds', taskId: 'other' });
		await settled(work, 'empty');
		release({ ok: true, value: recorded.claimed });
		await Promise.resolve();
		expect(work.view.kind).toBe('empty');
	});

	it('keeps the current item when the same workflow is opened again', async () => {
		const seen: Request[] = [];
		const work = new BoxObjectsWork(scenarioApi('claimed', seen));
		work.open(scenarioSelection);
		await displayed(work);
		work.open({ ...scenarioSelection });
		expect(seen.filter((request) => request.url.endsWith('/acquire'))).toHaveLength(1);
	});
});

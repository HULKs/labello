import { describe, expect, it, vi } from 'vitest';
import { createLabelloApi, type ApiResult, type LabelloApi } from '#lib/api/client.js';
import type { AcquireOutcome, BoxObjectItem } from '#lib/api/contract.js';
import { recorded } from '#lib/dev/fixtures.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken, scenarioSelection, type ScenarioName } from '#lib/dev/scenarios.js';
import { work as copy } from '#lib/strings/en.js';
import {
	BoxObjectsWork,
	retryDelay,
	type ItemIdentity,
	type Scheduler,
	type WorkflowSelection
} from './box-objects.svelte.js';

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

/** Arrive on the workflow's route and ask to label it, as the user does. */
function begin(work: BoxObjectsWork, selection: WorkflowSelection = scenarioSelection) {
	work.follow(selection);
	work.start(selection);
}

/** The object on screen, as the workspace passes it to decisions. */
function shown(work: BoxObjectsWork): ItemIdentity | undefined {
	const view = work.view;
	const selection = work.selection;
	if (view.kind !== 'claimed' || !selection) return undefined;
	return { selection, imageId: view.item.imageId, assignmentId: view.item.assignmentId };
}

function acquires(seen: Request[]) {
	return seen.filter((request) => request.url.endsWith('/acquire')).length;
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
		begin(work);
		await displayed(work);
		work.confirm(shown(work));
		work.confirm(shown(work));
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
		begin(work);
		await displayed(work);
		work.confirm(shown(work));
		await vi.waitFor(() =>
			expect(work.view.kind === 'claimed' && work.view.confirmation.kind).toBe('conflict')
		);
		work.confirm(shown(work));
		const stale = shown(work);
		if (stale) work.reload(stale);
		await vi.waitFor(() =>
			expect(work.view.kind === 'claimed' && work.view.confirmation.kind).toBe('idle')
		);
		work.confirm(shown(work));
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
		begin(work);
		await displayed(work);
		work.confirm(shown(work));
		await vi.waitFor(() =>
			expect(work.view.kind === 'claimed' && work.view.confirmation.kind).toBe('unreachable')
		);
		work.confirm(shown(work));
		await settled(work, 'empty');
		expect((await confirmations(seen)).map((body) => body.operationId)).toEqual(['op-1', 'op-1']);
	});

	it('shows typed blocked reasons and rejected requests', async () => {
		const blocked = new BoxObjectsWork(scenarioApi('blocked'));
		begin(blocked);
		await settled(blocked, 'blocked');
		expect(blocked.view).toEqual({ kind: 'blocked', reason: 'workflowDisabled' });

		const denied = new BoxObjectsWork(scenarioApi('errorEnvelope'));
		begin(denied);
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
		begin(work);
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
		begin(work, { datasetId: 'ds', taskId: 'slow' });
		begin(work, { datasetId: 'ds', taskId: 'other' });
		await settled(work, 'empty');
		release({ ok: true, value: recorded.claimed });
		await Promise.resolve();
		expect(work.view.kind).toBe('empty');
	});

	it('keeps the current item when the same workflow is opened again', async () => {
		const seen: Request[] = [];
		const work = new BoxObjectsWork(scenarioApi('claimed', seen));
		begin(work);
		await displayed(work);
		begin(work, { ...scenarioSelection });
		expect(acquires(seen)).toBe(1);
	});

	it('issues no acquire for a work URL until the visitor asks to start', async () => {
		const seen: Request[] = [];
		const work = new BoxObjectsWork(scenarioApi('claimed', seen));
		work.follow(scenarioSelection);
		work.follow({ ...scenarioSelection });
		await new Promise((done) => setTimeout(done, 20));
		expect(acquires(seen)).toBe(0);
		expect(work.view.kind).toBe('idle');
		expect(work.isActive(scenarioSelection)).toBe(false);
		work.start(scenarioSelection);
		await displayed(work);
		expect(acquires(seen)).toBe(1);
	});

	it('waits for the route before acting on intent and drops it for another route', async () => {
		const seen: Request[] = [];
		const work = new BoxObjectsWork(scenarioApi('claimed', seen));
		work.start(scenarioSelection);
		expect(acquires(seen)).toBe(0);
		work.follow({ datasetId: 'ds', taskId: 'elsewhere' });
		work.follow(scenarioSelection);
		await new Promise((done) => setTimeout(done, 20));
		expect(acquires(seen)).toBe(0);
		work.start(scenarioSelection);
		work.follow(scenarioSelection);
		await displayed(work);
		expect(acquires(seen)).toBe(1);
	});

	it('stops checking automatically once the visitor leaves during retryLater', async () => {
		const seen: Request[] = [];
		const timers: { ms: number; run: () => void; cancelled: boolean }[] = [];
		const scheduler: Scheduler = {
			after: (ms, run) => {
				const timer = { ms, run, cancelled: false };
				timers.push(timer);
				return () => (timer.cancelled = true);
			}
		};
		const work = new BoxObjectsWork(scenarioApi('retryLater', seen), { scheduler });
		begin(work);
		await settled(work, 'retryLater');
		work.follow(undefined);
		expect(timers.map((timer) => timer.cancelled)).toEqual([true]);
		// Even a timer that fires after cancellation must not claim.
		timers[0]?.run();
		await new Promise((done) => setTimeout(done, 20));
		expect(acquires(seen)).toBe(1);
		expect(work.view.kind).toBe('idle');
	});

	it('ignores a late acquire answer after the visitor left', async () => {
		let release: (value: ApiResult<AcquireOutcome>) => void = () => {};
		const pending = new Promise<ApiResult<AcquireOutcome>>((resolve) => (release = resolve));
		const fast = scenarioApi('claimed');
		const display = vi.fn((body: Parameters<LabelloApi['displayBoxObject']>[0]) =>
			fast.displayBoxObject(body)
		);
		const work = new BoxObjectsWork({
			...fast,
			acquireBoxObject: () => pending,
			displayBoxObject: display
		});
		begin(work);
		expect(work.view.kind).toBe('acquiring');
		work.follow(undefined);
		release({ ok: true, value: recorded.claimed });
		await new Promise((done) => setTimeout(done, 20));
		expect(work.view.kind).toBe('idle');
		expect(display).not.toHaveBeenCalled();
		work.follow(scenarioSelection);
		expect(work.viewFor(scenarioSelection).kind).toBe('idle');
	});

	it.each([
		['returns to the same workflow', scenarioSelection],
		['moves to a different workflow', { datasetId: 'ds', taskId: 'elsewhere' }]
	] as const)(
		'announces nothing when the next acquire answers after the visitor left and %s',
		async (_where, destination) => {
			let answer: (value: ApiResult<AcquireOutcome>) => void = () => {};
			const fast = scenarioApi('claimed');
			let calls = 0;
			const work = new BoxObjectsWork({
				...fast,
				acquireBoxObject: (body) =>
					++calls === 1 ? fast.acquireBoxObject(body) : new Promise((resolve) => (answer = resolve))
			});
			begin(work);
			await displayed(work);
			work.confirm(shown(work));
			await vi.waitFor(() => expect(calls).toBe(2));
			expect(work.status).toBe(copy.confirmedNext);

			// Follow the Labello link home, then go Back or open another workflow.
			work.follow(undefined);
			work.follow({ ...destination });
			expect(work.status).toBe('');
			answer({ ok: true, value: recorded.empty });
			await new Promise((done) => setTimeout(done, 20));
			expect(work.status).toBe('');
			expect(work.viewFor(destination).kind).toBe('idle');
		}
	);

	it('announces the confirmation once the next acquire settles in the same visit', async () => {
		let answer: (value: ApiResult<AcquireOutcome>) => void = () => {};
		const fast = scenarioApi('claimed');
		let calls = 0;
		const work = new BoxObjectsWork({
			...fast,
			acquireBoxObject: (body) =>
				++calls === 1 ? fast.acquireBoxObject(body) : new Promise((resolve) => (answer = resolve))
		});
		begin(work);
		await displayed(work);
		work.confirm(shown(work));
		await vi.waitFor(() => expect(calls).toBe(2));
		expect(work.status).toBe(copy.confirmedNext);
		answer({ ok: true, value: recorded.empty });
		await settled(work, 'empty');
		expect(work.status).toBe(copy.confirmed);
	});

	it('keeps only the revision of the latest reload', async () => {
		const answers: ((item: BoxObjectItem) => void)[] = [];
		const fast = scenarioApi('conflict');
		let displays = 0;
		const work = new BoxObjectsWork({
			...fast,
			displayBoxObject: (body) =>
				++displays === 1
					? fast.displayBoxObject(body)
					: new Promise((resolve) => answers.push((item) => resolve({ ok: true, value: item })))
		});
		begin(work);
		await displayed(work);
		work.confirm(shown(work));
		await vi.waitFor(() =>
			expect(work.view.kind === 'claimed' && work.view.confirmation.kind).toBe('conflict')
		);
		const target = shown(work);
		if (!target || work.view.kind !== 'claimed') throw new Error('expected a claimed object');
		const item = work.view.item;
		work.reload(target);
		work.reload(target);
		expect(answers.length).toBe(2);
		answers[1]?.({ ...item, revision: 'newer' });
		answers[0]?.({ ...item, revision: 'older' });
		await new Promise((done) => setTimeout(done, 20));
		expect(work.view.kind === 'claimed' && work.view.item.revision).toBe('newer');
	});

	it('confirms only the displayed object of the workflow on the current route', async () => {
		const seen: Request[] = [];
		const work = new BoxObjectsWork(scenarioApi('claimed', seen));
		begin(work);
		await displayed(work);
		const target = shown(work);
		expect(target).toBeDefined();
		if (!target) return;
		work.confirm({ ...target, assignmentId: 'another-assignment' });
		work.confirm({ ...target, selection: { datasetId: 'ds', taskId: 'other' } });
		work.follow(undefined);
		work.confirm(target);
		expect(work.viewFor(scenarioSelection).kind).toBe('idle');
		await new Promise((done) => setTimeout(done, 20));
		expect(await confirmations(seen)).toEqual([]);
	});
});

import { describe, expect, it, vi } from 'vitest';
import { createLabelloApi, type ApiResult, type LabelloApi } from '#lib/api/client.js';
import type {
	AcquireWorkspaceItem,
	AnnotationCommand,
	BoxGeometry,
	WorkspaceDeparture,
	WorkspaceItem,
	WorkspaceOutcome,
	WorkspaceTarget
} from '#lib/api/contract.js';
import {
	draftKey,
	draftSchema,
	legacyDraftKey,
	objectIdentity,
	payloadContent,
	type DraftRecord
} from '#lib/drafts/record.js';

/** The content a stored record holds, or undefined. */
const contentOf = (record: DraftRecord | undefined) => record && payloadContent(record.payload);
import { recorded, recordedWork } from '#lib/dev/fixtures.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import {
	createScenarioControls,
	scenarioCsrfToken,
	scenarioSelection,
	type ScenarioControls,
	type ScenarioName
} from '#lib/dev/scenarios.js';
import { work as copy } from '#lib/strings/en.js';
import { MemoryDrafts } from '#lib/test/memory-drafts.js';
import { baselineOf } from './content.js';
import { workSessionGuard } from './session-barrier.js';
import { sessionGuardContract } from './session-guard.contract.js';
import {
	WorkCoordinator,
	retryDelay,
	saveState,
	serverSaveDelay,
	type DisplayedItem,
	type LeaseChannel,
	type Scheduler,
	type WorkCoordinatorOptions,
	type WorkflowSelection
} from './coordinator.svelte.js';

const owner = 'scenario-annotator';
const origin = 'http://labello.test';
const item = recordedWork.claimed.item;
const original = item.editor?.annotations[0]?.geometry as BoxGeometry;
const moved: BoxGeometry = { kind: 'box', x: 0.2, y: 0.2, width: 0.4, height: 0.4 };
const movedAgain: BoxGeometry = { kind: 'box', x: 0.3, y: 0.2, width: 0.4, height: 0.4 };

function scenarioApi(
	name: ScenarioName,
	seen: Request[] = [],
	controls: ScenarioControls = createScenarioControls()
): LabelloApi {
	const fetch = scenarioFetch(name, controls);
	return createLabelloApi({
		baseUrl: `${origin}/api`,
		csrfToken: () => scenarioCsrfToken,
		fetch: async (request) => {
			// Reservations ahead are covered by queue.spec.ts.
			const acquiring = new URL(request.url).pathname === '/api/work/acquire';
			const ahead =
				acquiring && ((await request.clone().json()) as AcquireWorkspaceItem).prefetch === true;
			if (!ahead) seen.push(request.clone());
			return fetch(request);
		}
	});
}

interface Timer {
	ms: number;
	run: () => void;
	cancelled: boolean;
}

function manualTime() {
	const timers: Timer[] = [];
	const scheduler: Scheduler = {
		after(ms, run) {
			const timer = { ms, run, cancelled: false };
			timers.push(timer);
			return () => (timer.cancelled = true);
		}
	};
	/** Fire every live timer of `ms` (or all), once. */
	const fire = (ms?: number) => {
		const due = timers.filter((timer) => !timer.cancelled && (ms === undefined || timer.ms === ms));
		for (const timer of due) {
			timer.cancelled = true;
			timer.run();
		}
		return due.length;
	};
	return { timers, scheduler, fire };
}

const realTime: Scheduler = {
	after(ms, run) {
		const handle = setTimeout(run, ms);
		return () => clearTimeout(handle);
	}
};

function coordinator(
	api: LabelloApi,
	options: WorkCoordinatorOptions & { store?: MemoryDrafts } = {}
): { work: WorkCoordinator; store: MemoryDrafts } {
	const store = options.store ?? new MemoryDrafts();
	const work = new WorkCoordinator(api, {
		origin,
		channel: () => undefined,
		scheduler: manualTime().scheduler,
		...options,
		drafts: () => store
	});
	return { work, store };
}

/** Arrive on the workflow's route and ask to label it, as the user does. */
function begin(work: WorkCoordinator, selection: WorkflowSelection = scenarioSelection) {
	work.follow(selection, owner);
	work.start(selection);
}

/** The object on screen, as the workspace passes it to decisions. */
function shown(work: WorkCoordinator): DisplayedItem | undefined {
	const view = work.view;
	const selection = work.selection;
	if ((view.kind !== 'claimed' && view.kind !== 'readOnly') || !selection) return undefined;
	return {
		selection,
		imageId: view.item.imageId,
		assignmentId: view.item.assignmentId,
		baseline: baselineOf(view.item)
	};
}

function sent(seen: Request[], path: string) {
	return seen.filter((request) => new URL(request.url).pathname === `/api${path}`);
}

async function bodies<T>(seen: Request[], path: string): Promise<T[]> {
	return Promise.all(sent(seen, path).map((request) => request.clone().json() as Promise<T>));
}

async function commands(seen: Request[]) {
	return bodies<AnnotationCommand>(seen, '/work/command');
}

async function settled(work: WorkCoordinator, kind: string) {
	await vi.waitFor(() => expect(work.view.kind).toBe(kind));
}

async function displayed(work: WorkCoordinator) {
	await vi.waitFor(() => {
		expect(work.view.kind === 'claimed' && work.view.displayed).toBe(true);
	});
}

/** Displayed, and the device record read: edits are accepted. */
async function ready(work: WorkCoordinator) {
	await displayed(work);
	await vi.waitFor(() => expect(work.draft?.protection).toBe('ready'));
	await vi.waitFor(() => expect(work.draft?.recovery).not.toBe('scanning'));
}

const wait = (ms = 20) => new Promise((done) => setTimeout(done, ms));

const object = item.source ? objectIdentity(item.source) : 'none';

/** The device key of one lease of the object: owner, object, assignment and generation. */
function key(
	imageId = item.imageId,
	assignmentId = item.assignmentId,
	generation = item.generation
) {
	return draftKey(
		{ origin, userId: owner },
		{
			datasetId: scenarioSelection.datasetId,
			taskId: item.taskId,
			imageId,
			object,
			assignmentId,
			generation,
			kind: 'annotation',
			variant: 'objects'
		}
	);
}

/** A device record as an earlier visit of this browser left it. */
function stored(
	geometry: BoxGeometry,
	options: {
		generation?: string;
		base?: string;
		updatedAt?: number;
		assignmentId?: string;
		imageId?: string;
		revision?: string;
	} = {}
): DraftRecord {
	const assignmentId = options.assignmentId ?? item.assignmentId;
	const imageId = options.imageId ?? item.imageId;
	const generation = options.generation ?? item.generation;
	return {
		schema: draftSchema,
		key: key(imageId, assignmentId, generation),
		owner: { origin, userId: owner },
		target: {
			datasetId: scenarioSelection.datasetId,
			taskId: item.taskId,
			imageId,
			object,
			assignmentId,
			generation,
			kind: 'annotation',
			variant: 'objects'
		},
		base:
			options.base ??
			JSON.stringify([item.source, 1, [original.x, original.y, original.width, original.height]]),
		revision: options.revision ?? 'earlier-visit:1',
		updatedAt: options.updatedAt ?? Date.now(),
		payload: { kind: 'objectBox', geometry }
	};
}

describe('work coordinator: acquisition and confirmation', () => {
	it('displays a claimed object, confirms it once and moves on to the next outcome', async () => {
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen), { operationId: () => 'op-1' });
		begin(work);
		await ready(work);
		work.confirm(shown(work));
		work.confirm(shown(work));
		await settled(work, 'empty');
		expect(work.status).toBe(copy.confirmed);
		const confirms = await commands(seen);
		expect(confirms).toHaveLength(1);
		expect(confirms[0]).toMatchObject({
			operationId: 'op-1',
			intent: { kind: 'confirm', changes: [] },
			target: { generation: '1', item: { assignmentId: item.assignmentId } }
		});
		const [display] = await bodies<WorkspaceItem>(seen, '/work/display');
		expect(display).toBeDefined();
	});

	it('opens one workspace per visit and leaves it on departure', async () => {
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen));
		begin(work);
		await ready(work);
		const [first] = await bodies<{ selection: { workspaceToken: string } }>(seen, '/work/acquire');
		work.follow(undefined, owner);
		await vi.waitFor(() => expect(sent(seen, '/work/leave')).toHaveLength(1));
		const [departure] = await bodies<WorkspaceDeparture>(seen, '/work/leave');
		expect(departure).toEqual({
			datasetId: 'ds',
			taskId: item.taskId,
			kind: 'annotation',
			variant: 'objects',
			workspaceToken: first?.selection.workspaceToken,
			transferred: {}
		});
		begin(work);
		await ready(work);
		const tokens = (
			await bodies<{ selection: { workspaceToken: string } }>(seen, '/work/acquire')
		).map((body) => body.selection.workspaceToken);
		expect(sent(seen, '/workspaces')).toHaveLength(2);
		expect(new Set(tokens).size).toBe(2);
	});

	it('confirms with the fresh revision when only the rest of the image changed', async () => {
		const seen: Request[] = [];
		const ids = ['op-stale', 'op-fresh'];
		const { work } = coordinator(scenarioApi('conflict', seen), {
			operationId: () => ids.shift() ?? 'unexpected'
		});
		begin(work);
		await ready(work);
		work.confirm(shown(work));
		await settled(work, 'empty');
		const confirms = await commands(seen);
		expect(confirms.map((body) => body.operationId)).toEqual(['op-stale', 'op-fresh']);
		expect(confirms[0]?.expectedRevision).not.toBe(confirms[1]?.expectedRevision);
	});

	it('resends a confirmation whose answer was lost unchanged, with its operation ID', async () => {
		const seen: Request[] = [];
		const ids = ['op-1', 'op-never'];
		const { work } = coordinator(scenarioApi('duplicateReceipt', seen), {
			operationId: () => ids.shift() ?? 'unexpected'
		});
		begin(work);
		await ready(work);
		work.confirm(shown(work));
		await vi.waitFor(() =>
			expect(work.view.kind === 'claimed' && work.view.confirmation.kind).toBe('unreachable')
		);
		work.retryDecision(shown(work));
		// The replay returns the original receipt; the next claim is reconciled later.
		await settled(work, 'retryLater');
		const texts = await Promise.all(
			sent(seen, '/work/command').map((request) => request.clone().text())
		);
		expect(texts).toHaveLength(2);
		expect(texts[1]).toBe(texts[0]);
		expect(JSON.parse(texts[0] ?? '{}')).toMatchObject({ operationId: 'op-1' });
	});

	it('shows typed blocked reasons and rejected requests', async () => {
		const blocked = coordinator(scenarioApi('blocked')).work;
		begin(blocked);
		await settled(blocked, 'blocked');
		expect(blocked.view).toEqual({ kind: 'blocked', reason: 'workflowDisabled' });

		const denied = coordinator(scenarioApi('errorEnvelope')).work;
		begin(denied);
		await settled(denied, 'failed');
		expect(denied.view).toEqual({
			kind: 'failed',
			failure: { kind: 'rejected', status: 403, envelope: recorded.errorEnvelope }
		});
	});

	it('checks again after retryLater with a growing delay', async () => {
		const time = manualTime();
		const { work } = coordinator(scenarioApi('retryLater'), { scheduler: time.scheduler });
		begin(work);
		await settled(work, 'retryLater');
		expect(time.timers.map((timer) => timer.ms)).toEqual([retryDelay(0)]);
		time.fire();
		await vi.waitFor(() => expect(time.timers.length).toBe(2));
		expect(time.timers[1]?.ms).toBe(retryDelay(1));
		expect(retryDelay(10)).toBe(30_000);
	});

	it('issues no acquire for a work URL until the visitor asks to start', async () => {
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen));
		work.follow(scenarioSelection, owner);
		work.follow({ ...scenarioSelection }, owner);
		await wait();
		expect(sent(seen, '/work/acquire')).toHaveLength(0);
		expect(sent(seen, '/workspaces')).toHaveLength(0);
		expect(work.view.kind).toBe('idle');
		work.start(scenarioSelection);
		await ready(work);
		expect(sent(seen, '/work/acquire')).toHaveLength(1);
	});

	it('waits for the route before acting on intent and drops it for another route', async () => {
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen));
		work.start(scenarioSelection);
		work.follow({ datasetId: 'ds', taskId: 'elsewhere' }, owner);
		work.follow(scenarioSelection, owner);
		await wait();
		expect(sent(seen, '/work/acquire')).toHaveLength(0);
		work.start(scenarioSelection);
		work.follow(scenarioSelection, owner);
		await displayed(work);
		expect(sent(seen, '/work/acquire')).toHaveLength(1);
	});

	it('keeps the current item when the same workflow is opened again', async () => {
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen));
		begin(work);
		await ready(work);
		begin(work, { ...scenarioSelection });
		expect(sent(seen, '/work/acquire')).toHaveLength(1);
	});

	it('stops checking automatically once the visitor leaves during retryLater', async () => {
		const seen: Request[] = [];
		const time = manualTime();
		const { work } = coordinator(scenarioApi('retryLater', seen), { scheduler: time.scheduler });
		begin(work);
		await settled(work, 'retryLater');
		work.follow(undefined, owner);
		expect(time.timers.map((timer) => timer.cancelled)).toEqual([true]);
		// Even a timer that fires after cancellation must not claim.
		time.timers[0]?.run();
		await wait();
		expect(sent(seen, '/work/acquire')).toHaveLength(1);
		expect(work.view.kind).toBe('idle');
	});

	it('ignores a slow answer for a workflow the user left, without blocking the next one', async () => {
		let release: (value: ApiResult<WorkspaceOutcome>) => void = () => {};
		const slow = new Promise<ApiResult<WorkspaceOutcome>>((resolve) => (release = resolve));
		const fast = scenarioApi('empty');
		const api: LabelloApi = {
			...fast,
			acquireWork: (body) => (body.selection.taskId === 'slow' ? slow : fast.acquireWork(body))
		};
		const { work } = coordinator(api);
		begin(work, { datasetId: 'ds', taskId: 'slow' });
		begin(work, { datasetId: 'ds', taskId: 'other' });
		await settled(work, 'empty');
		release({ ok: true, value: recordedWork.claimed });
		await wait();
		expect(work.view.kind).toBe('empty');
	});

	it('releases a claim answered after the visitor left, by leaving behind it', async () => {
		const seen: Request[] = [];
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => (release = resolve));
		const fast = scenarioApi('claimed', seen);
		const display = vi.fn((target: WorkspaceTarget) => fast.displayWork(target));
		const { work } = coordinator({
			...fast,
			acquireWork: async (body) => {
				const answer = fast.acquireWork(body);
				await gate;
				return answer;
			},
			displayWork: display
		});
		begin(work);
		await vi.waitFor(() => expect(sent(seen, '/work/acquire')).toHaveLength(1));
		work.follow(undefined, owner);
		await wait();
		expect(sent(seen, '/work/leave')).toHaveLength(0);
		release();
		await vi.waitFor(() => expect(sent(seen, '/work/leave')).toHaveLength(1));
		expect(display).not.toHaveBeenCalled();
		expect(work.view.kind).toBe('idle');
		work.follow(scenarioSelection, owner);
		expect(work.viewFor(scenarioSelection).kind).toBe('idle');
	});

	it.each([
		['returns to the same workflow', scenarioSelection],
		['moves to a different workflow', { datasetId: 'ds', taskId: 'elsewhere' }]
	] as const)(
		'announces nothing when the next claim answers after the visitor left and %s',
		async (_where, destination) => {
			let answer: (value: ApiResult<WorkspaceOutcome>) => void = () => {};
			const fast = scenarioApi('claimed');
			let calls = 0;
			const { work } = coordinator({
				...fast,
				acquireWork: (body) =>
					++calls === 1 ? fast.acquireWork(body) : new Promise((resolve) => (answer = resolve))
			});
			begin(work);
			await ready(work);
			work.confirm(shown(work));
			await settled(work, 'empty');
			work.checkAgain(scenarioSelection);
			await vi.waitFor(() => expect(calls).toBe(2));

			work.follow(undefined, owner);
			work.follow({ ...destination }, owner);
			expect(work.status).toBe('');
			answer({ ok: true, value: recorded.empty });
			await wait();
			expect(work.status).toBe('');
			expect(work.viewFor(destination).kind).toBe('idle');
		}
	);

	it('confirms only the displayed object of the workflow on the current route', async () => {
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen));
		begin(work);
		await ready(work);
		const target = shown(work);
		if (!target) throw new Error('expected an object');
		work.confirm({ ...target, assignmentId: 'another-assignment' });
		work.confirm({ ...target, selection: { datasetId: 'ds', taskId: 'other' } });
		work.follow(undefined, owner);
		work.confirm(target);
		expect(work.viewFor(scenarioSelection).kind).toBe('idle');
		await wait();
		expect((await commands(seen)).filter((body) => body.intent.kind === 'confirm')).toEqual([]);
	});
});

describe('work coordinator: tab leases', () => {
	it('shows another tab’s object read-only and takes it over explicitly', async () => {
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('otherTab', seen));
		begin(work);
		await settled(work, 'readOnly');
		expect(sent(seen, '/work/display')).toHaveLength(0);
		expect(work.editable(shown(work))).toBe(false);
		work.confirm(shown(work));
		const target = shown(work);
		if (!target) throw new Error('expected an object');
		work.takeOver(target);
		await ready(work);
		expect(work.status).toBe(copy.takeover.done);
		const [takeover] = await bodies<{ generation: string }>(seen, '/work/takeover');
		expect(takeover?.generation).toBe('1');
		expect(work.view.kind === 'claimed' && work.view.item.generation).toBe('2');
		work.follow(undefined, owner);
		await vi.waitFor(() => expect(sent(seen, '/work/leave')).toHaveLength(1));
		const [departure] = await bodies<WorkspaceDeparture>(seen, '/work/leave');
		expect(departure?.transferred).toEqual({ 'tab_scenario-1': '2' });
	});

	it('moves to the read-only view when another tab of this account takes the lease', async () => {
		let receive: (notice: Parameters<Parameters<LeaseChannel['listen']>[0]>[0]) => void = () => {};
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen), {
			channel: () => ({ post: () => {}, listen: (listener) => (receive = listener) })
		});
		begin(work);
		await ready(work);
		receive({
			type: 'leaseTaken',
			origin,
			userId: owner,
			assignmentId: item.assignmentId,
			generation: '1',
			previousAssignmentId: item.assignmentId
		});
		expect(work.view.kind).toBe('claimed');
		receive({
			type: 'leaseTaken',
			origin,
			userId: 'someone-else',
			assignmentId: item.assignmentId,
			generation: '2',
			previousAssignmentId: item.assignmentId
		});
		expect(work.view.kind).toBe('claimed');
		receive({
			type: 'leaseTaken',
			origin,
			userId: owner,
			assignmentId: item.assignmentId,
			generation: '2',
			previousAssignmentId: item.assignmentId
		});
		expect(work.draft).toBeUndefined();
		expect(work.status).toBe(copy.takeover.movedAway);
		await vi.waitFor(() => expect(sent(seen, '/work/acquire')).toHaveLength(2));
	});

	it('offers the old tab’s unsaved edit to the tab that takes over, never applying it', async () => {
		// Two tabs of one browser: one server, one device store.
		const fetch = scenarioFetch('claimed');
		const api = () =>
			createLabelloApi({ baseUrl: `${origin}/api`, csrfToken: () => scenarioCsrfToken, fetch });
		const store = new MemoryDrafts();
		const time = manualTime();
		const first = coordinator(api(), { store, scheduler: time.scheduler }).work;
		begin(first);
		await ready(first);
		first.edit(shown(first), moved);
		await vi.waitFor(() => expect(saveState(first.draft)).toBe('device'));

		const second = coordinator(api(), { store }).work;
		begin(second);
		await settled(second, 'readOnly');
		const target = shown(second);
		if (!target) throw new Error('expected an object');
		second.takeOver(target);
		await ready(second);
		// The new lease opens at the server value; the first tab's edit is offered, not applied.
		expect(second.draft?.local).toEqual(original);
		expect(second.draft?.restored).toBe(0);
		expect(second.stranded).toEqual([
			expect.objectContaining({
				origin: 'earlierSession',
				geometry: moved,
				assignmentId: item.assignmentId,
				device: { key: key(), revision: expect.any(String) as string }
			})
		]);
		expect(second.leavingLosesInput).toBe(true);

		// The first tab does not know yet. It still writes its own lease's record,
		// which nobody applies; its save is refused by the server, and it moves on.
		first.edit(shown(first), movedAgain);
		await vi.waitFor(() => expect(contentOf(store.get(key()))).toEqual(movedAgain));
		time.fire(serverSaveDelay);
		await settled(first, 'readOnly');
		expect(first.status).toBe(copy.takeover.movedAway);
		expect(second.draft?.local).toEqual(original);
		expect(store.get(key(item.imageId, 'tab_scenario-1', '2'))).toBeUndefined();
	});

	it('never applies a record of another generation of the same assignment', async () => {
		const store = new MemoryDrafts();
		const other = stored(moved, { generation: '7' });
		store.records.set(other.key, other);
		const { work } = coordinator(scenarioApi('claimed'), { store });
		begin(work);
		await ready(work);
		expect(work.draft?.local).toEqual(original);
		expect(work.draft?.restored).toBe(0);
		expect(work.stranded.map((entry) => [entry.origin, entry.generation])).toEqual([
			['earlierSession', '7']
		]);
		expect(store.get(other.key)).toEqual(other);
	});
});

describe('work coordinator: device drafts and saves', () => {
	it('says "Saved on this device" only after the device commit, then "Saved to server"', async () => {
		const seen: Request[] = [];
		const time = manualTime();
		const { work, store } = coordinator(scenarioApi('claimed', seen), {
			scheduler: time.scheduler
		});
		begin(work);
		await ready(work);
		store.hold();
		work.edit(shown(work), moved);
		expect(saveState(work.draft)).toBe('deviceSaving');
		expect(work.hasUnsavedInput).toBe(true);
		await wait();
		expect(saveState(work.draft)).toBe('deviceSaving');
		store.release();
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('device'));
		expect(work.hasUnsavedInput).toBe(false);
		expect(contentOf(store.get(key()))).toEqual(moved);
		expect(sent(seen, '/work/command')).toHaveLength(0);
		expect(time.fire(serverSaveDelay)).toBe(1);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('server'));
		const [save] = await commands(seen);
		expect(save?.intent).toEqual({ kind: 'saveDraft', draft: { kind: 'object', geometry: moved } });
	});

	it('keeps the active edit when a receipt names a different save', async () => {
		const api = scenarioApi('claimed');
		const time = manualTime();
		const { work, store } = coordinator(
			{
				...api,
				async workCommand(body) {
					const result = await api.workCommand(body);
					if (result.ok && result.value.outcome === 'committed')
						result.value.receipt.operationId = 'another-save';
					return result;
				}
			},
			{ scheduler: time.scheduler }
		);
		begin(work);
		await ready(work);
		work.edit(shown(work), moved);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('device'));
		time.fire(serverSaveDelay);
		await vi.waitFor(() => expect(work.draft?.serverStatus).toBe('failed'));
		expect(work.draft?.serverSequence).toBe(0);
		expect(contentOf(store.get(key()))).toEqual(moved);
		expect(work.leavingLosesInput).toBe(true);
	});

	it('records a late acknowledgement without replacing newer edits', async () => {
		const seen: Request[] = [];
		const controls = createScenarioControls();
		const time = manualTime();
		const post = vi.fn<LeaseChannel['post']>();
		const { work, store } = coordinator(scenarioApi('claimed', seen, controls), {
			channel: () => ({ post, listen: vi.fn() }),
			scheduler: time.scheduler
		});
		begin(work);
		await ready(work);
		controls.holdSaves = true;
		work.edit(shown(work), moved);
		time.fire(serverSaveDelay);
		await vi.waitFor(() => expect(controls.committedSaves()).toBe(1));
		const firstWrite = store.get(key())!;
		work.edit(shown(work), movedAgain);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('device'));
		const secondWrite = store.get(key())!;
		expect(secondWrite.revision).not.toBe(firstWrite.revision);
		controls.holdSaves = false;
		controls.releaseSaves();
		await vi.waitFor(() => expect(work.draft?.serverSequence).toBe(1));
		// A sibling can still be showing the earlier write after this slot was replaced.
		expect(post).toHaveBeenCalledWith({
			type: 'draftRemoved',
			...firstWrite.owner,
			key: firstWrite.key,
			revision: firstWrite.revision
		});
		expect(store.get(key())).toEqual(secondWrite);
		expect(work.draft?.local).toEqual(movedAgain);
		expect(saveState(work.draft)).toBe('device');
		expect(time.fire(serverSaveDelay)).toBeGreaterThan(0);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('server'));
		const saves = (await commands(seen)).map((body) => body.intent);
		expect(saves).toEqual([
			{ kind: 'saveDraft', draft: { kind: 'object', geometry: moved } },
			{ kind: 'saveDraft', draft: { kind: 'object', geometry: movedAgain } }
		]);
		// The second save waited for a fresh revision after the first commit.
		const [first, second] = await commands(seen);
		expect(second?.expectedRevision).not.toBe(first?.expectedRevision);
	});

	it('resends a draft save whose answer was lost unchanged, before anything newer', async () => {
		const seen: Request[] = [];
		const time = manualTime();
		const { work } = coordinator(scenarioApi('lostSave', seen), { scheduler: time.scheduler });
		begin(work);
		await ready(work);
		work.edit(shown(work), moved);
		time.fire(serverSaveDelay);
		await vi.waitFor(() => expect(work.draft?.serverStatus).toBe('unreachable'));
		expect(saveState(work.draft)).toBe('device');
		work.edit(shown(work), movedAgain);
		time.fire(serverSaveDelay);
		time.fire();
		await vi.waitFor(() => expect(sent(seen, '/work/command').length).toBeGreaterThanOrEqual(2));
		const texts = await Promise.all(
			sent(seen, '/work/command').map((request) => request.clone().text())
		);
		expect(texts[1]).toBe(texts[0]);
		await vi.waitFor(() => expect(work.draft?.serverSequence).toBe(1));
		time.fire();
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('server'));
		const last = (await commands(seen)).at(-1);
		expect(last?.intent).toEqual({
			kind: 'saveDraft',
			draft: { kind: 'object', geometry: movedAgain }
		});
	});

	it('sends unsaved edits before leaving, then leaves', async () => {
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen));
		begin(work);
		await ready(work);
		work.edit(shown(work), moved);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('device'));
		work.follow(undefined, owner);
		await vi.waitFor(() => expect(sent(seen, '/work/leave')).toHaveLength(1));
		const order = seen
			.map((request) => new URL(request.url).pathname)
			.filter((path) => path !== '/api/work/acquire');
		expect(order.slice(-2)).toEqual(['/api/work/command', '/api/work/leave']);
		expect((await commands(seen))[0]?.intent.kind).toBe('saveDraft');
	});

	it('confirms the edited box relative to the committed version and drops the device record', async () => {
		const seen: Request[] = [];
		const { work, store } = coordinator(scenarioApi('claimed', seen));
		begin(work);
		await ready(work);
		work.edit(shown(work), moved);
		await vi.waitFor(() => expect(store.get(key())).toBeDefined());
		work.confirm(shown(work));
		await settled(work, 'empty');
		const confirm = (await commands(seen)).find((body) => body.intent.kind === 'confirm');
		expect(confirm?.intent).toEqual({
			kind: 'confirm',
			changes: [{ kind: 'edit', annotationId: 'box', expectedVersion: 1, geometry: moved }]
		});
		await vi.waitFor(() => expect(store.get(key())).toBeUndefined());
	});

	it('waits in settle for the command in flight and reports whether input is safe', async () => {
		const controls = createScenarioControls();
		const time = manualTime();
		const { work, store } = coordinator(scenarioApi('claimed', [], controls), {
			scheduler: time.scheduler
		});
		begin(work);
		await ready(work);
		controls.holdSaves = true;
		work.edit(shown(work), moved);
		time.fire(serverSaveDelay);
		await vi.waitFor(() => expect(controls.committedSaves()).toBe(1));
		expect(work.busy).toBe(true);
		let resolved = false;
		const settling = work.settle().then((safe) => {
			resolved = true;
			return safe;
		});
		await wait();
		expect(resolved).toBe(false);
		controls.releaseSaves();
		expect(await settling).toBe(true);
		// The server has the edit: its device record is synced and deleted.
		await vi.waitFor(() => expect(store.get(key())).toBeUndefined());
	});

	it.each(['server', 'device', 'both'])(
		'retires only the acknowledged revision across suspension (delayed response from %s)',
		async (last) => {
			const controls = createScenarioControls();
			const time = manualTime();
			const { work, store } = coordinator(scenarioApi('claimed', [], controls), {
				scheduler: time.scheduler
			});
			begin(work);
			await ready(work);
			controls.holdSaves = last !== 'device';
			if (last !== 'server') store.hold();
			work.edit(shown(work), moved);
			time.fire(serverSaveDelay);
			await vi.waitFor(() => expect(controls.committedSaves()).toBe(1));
			if (last === 'device') await vi.waitFor(() => expect(saveState(work.draft)).toBe('server'));
			work.suspend();
			work.follow(scenarioSelection, owner);
			store.release();
			controls.releaseSaves();
			await vi.waitFor(() => expect(store.calls).toContain('remove'));
			expect(store.get(key())).toBeUndefined();
			expect(work.stranded).toHaveLength(0);
			expect(work.hasUnsavedInput).toBe(false);
			expect(work.view.kind).toBe('idle');
		}
	);

	it.each(['keep', 'discard', 'discard early', 'edit again'])(
		'reconciles an unacknowledged write across access loss and takeover (%s)',
		async (action) => {
			const { work, store } = coordinator(scenarioApi('claimed'));
			begin(work);
			await ready(work);
			store.hold();
			work.edit(shown(work), moved);
			if (action === 'edit again') work.edit(shown(work), movedAgain);
			work.follow(scenarioSelection, owner, false);
			expect(work.stranded).toHaveLength(0);
			work.follow(scenarioSelection, owner);
			const [entry] = work.stranded;
			expect(entry?.geometry).toEqual(action === 'edit again' ? movedAgain : moved);
			expect(work.hasUnsavedInput).toBe(true);
			if (action === 'discard early') work.discardStranded([entry!.id]);
			store.release();
			await vi.waitFor(() => expect(work.busy).toBe(false));
			if (action === 'discard') work.discardStranded([entry!.id]);
			work.start(scenarioSelection);
			await settled(work, 'readOnly');
			work.takeOver(shown(work)!);
			await ready(work);
			if (action === 'edit again') {
				expect(work.stranded.map((e) => e.geometry)).toEqual([movedAgain, moved]);
				expect(work.hasUnsavedInput).toBe(true);
			} else {
				expect(work.stranded.map((e) => e.geometry)).toEqual(action === 'keep' ? [moved] : []);
				expect(work.hasUnsavedInput).toBe(false);
			}
			expect(contentOf(store.get(key()))).toEqual(action.startsWith('discard') ? undefined : moved);
		}
	);

	it('does not recreate a synced record when an overdue device retry fires', async () => {
		const time = manualTime();
		const { work, store } = coordinator(scenarioApi('claimed'), { scheduler: time.scheduler });
		begin(work);
		await ready(work);
		store.fail('write', 'quota');
		work.edit(shown(work), moved);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('deviceFailed'));
		expect(time.fire(serverSaveDelay)).toBe(1);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('server'));
		time.fire(retryDelay(1));
		await wait();
		expect(store.calls.filter((call) => call === 'write')).toHaveLength(1);
		expect(store.get(key())).toBeUndefined();
		work.edit(shown(work), movedAgain);
		await vi.waitFor(() => expect(contentOf(store.get(key()))).toEqual(movedAgain));
	});

	it('retries a failed device write and reports it until it commits', async () => {
		const time = manualTime();
		const store = new MemoryDrafts();
		const { work } = coordinator(scenarioApi('claimed'), { scheduler: time.scheduler, store });
		begin(work);
		await ready(work);
		store.fail('write', 'quota');
		work.edit(shown(work), moved);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('deviceFailed'));
		expect(work.hasUnsavedInput).toBe(true);
		expect(work.status).toBe(copy.device.failedStatus);
		work.retryDeviceSave(shown(work));
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('device'));
		expect(work.hasUnsavedInput).toBe(false);
	});
});

describe('work coordinator: draft protection (D12) and recovery', () => {
	it('never edits after a failed device read until the user retries', async () => {
		const store = new MemoryDrafts();
		store.fail('read');
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen), { store });
		begin(work);
		await displayed(work);
		await vi.waitFor(() => expect(work.draft?.protection).toBe('readFailed'));
		expect(work.status).toBe(copy.protection.title);
		work.edit(shown(work), moved);
		work.confirm(shown(work));
		expect(work.draft?.local).toEqual(original);
		expect(work.editable(shown(work))).toBe(false);
		work.retryProtection(shown(work));
		await vi.waitFor(() => expect(work.draft?.protection).toBe('ready'));
		expect(store.calls.filter((call) => call === 'read')).toHaveLength(2);
		work.edit(shown(work), moved);
		await vi.waitFor(() => expect(contentOf(store.get(key()))).toEqual(moved));
		expect(saveState(work.draft)).toBe('device');
		expect(await commands(seen)).toEqual([]);
	});

	it('continues without local protection only by explicit choice', async () => {
		const store = new MemoryDrafts();
		store.fail('read');
		const time = manualTime();
		const { work } = coordinator(scenarioApi('claimed'), { store, scheduler: time.scheduler });
		begin(work);
		await vi.waitFor(() => expect(work.draft?.protection).toBe('readFailed'));
		work.continueWithoutProtection(shown(work));
		expect(work.draft?.protection).toBe('declined');
		work.edit(shown(work), moved);
		expect(saveState(work.draft)).toBe('unprotected');
		expect(work.hasUnsavedInput).toBe(true);
		await wait();
		// The unreadable record is never overwritten.
		expect(store.calls.filter((call) => call === 'write')).toHaveLength(0);
		time.fire(serverSaveDelay);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('server'));
		expect(work.hasUnsavedInput).toBe(false);
	});

	it('restores a device draft for the exact item automatically and saves it to the server', async () => {
		const store = new MemoryDrafts();
		store.records.set(key(), stored(moved));
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen), { store, scheduler: realTime });
		begin(work);
		await ready(work);
		expect(work.draft?.local).toEqual(moved);
		expect(work.draft?.restored).toBe(1);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('server'));
		expect((await commands(seen))[0]?.intent).toEqual({
			kind: 'saveDraft',
			draft: { kind: 'object', geometry: moved }
		});
	});

	it('discards restored changes as a new edit that reaches the server too', async () => {
		const store = new MemoryDrafts();
		store.records.set(key(), stored(moved));
		const seen: Request[] = [];
		const time = manualTime();
		const { work } = coordinator(scenarioApi('claimed', seen), {
			store,
			scheduler: time.scheduler
		});
		begin(work);
		await ready(work);
		work.discardRestored(shown(work));
		expect(work.draft?.local).toEqual(original);
		time.fire();
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('server'));
		expect((await commands(seen)).at(-1)?.intent).toEqual({
			kind: 'saveDraft',
			draft: { kind: 'object', geometry: original }
		});
	});

	it('asks before using a device draft whose server content moved on', async () => {
		const store = new MemoryDrafts();
		store.records.set(key(), stored(moved, { base: 'older server content' }));
		const time = manualTime();
		const { work } = coordinator(scenarioApi('claimed'), { store, scheduler: time.scheduler });
		begin(work);
		await ready(work);
		expect(work.draft?.conflict).toEqual(moved);
		expect(work.draft?.local).toEqual(original);
		expect(work.editable(shown(work))).toBe(false);
		work.confirm(shown(work));
		expect(work.view.kind === 'claimed' && work.view.confirmation.kind).toBe('idle');
		work.resolveConflict(shown(work), 'keepMine');
		expect(work.draft?.local).toEqual(moved);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('device'));
	});

	it('drops a conflicting device draft when the user keeps the current version', async () => {
		const store = new MemoryDrafts();
		store.records.set(key(), stored(moved, { base: 'older server content' }));
		const { work } = coordinator(scenarioApi('claimed'), { store });
		begin(work);
		await ready(work);
		work.resolveConflict(shown(work), 'useCurrent');
		expect(work.draft?.conflict).toBeUndefined();
		await vi.waitFor(() => expect(store.get(key())).toBeUndefined());
	});

	it('forgets the previous account without sending anything and keeps its drafts', async () => {
		const seen: Request[] = [];
		const { work, store } = coordinator(scenarioApi('claimed', seen));
		begin(work);
		await ready(work);
		work.edit(shown(work), moved);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('device'));
		const before = seen.length;
		work.follow(scenarioSelection, 'another-account');
		expect(work.view.kind).toBe('idle');
		expect(work.draft).toBeUndefined();
		await wait();
		expect(seen.slice(before).map((request) => new URL(request.url).pathname)).toEqual([]);
		expect(contentOf(store.get(key()))).toEqual(moved);
	});

	it('keeps unsaved and stranded edits hidden through repeated checks until the same owner and workflow return', async () => {
		const seen: Request[] = [];
		const time = manualTime();
		const { work, store } = coordinator(scenarioApi('claimed', seen), {
			scheduler: time.scheduler
		});
		const previous = stored(moved, { generation: '9' });
		store.records.set(previous.key, previous);
		begin(work);
		await ready(work);
		expect(work.stranded.map((entry) => entry.geometry)).toEqual([moved]);
		store.fail('write', 'quota');
		work.edit(shown(work), movedAgain);
		await vi.waitFor(() => expect(work.draft?.device).toBe('failed'));
		const before = seen.length;
		work.suspend();
		work.suspend();
		work.start(scenarioSelection);
		expect(work.selection).toBeUndefined();
		expect(work.draft).toBeUndefined();
		expect(work.strandedText()).toBeUndefined();
		expect(work.barrierState).toBe('unsaved');
		expect(time.fire()).toBe(0);
		work.follow(undefined, owner);
		expect(work.stranded).toEqual([]);
		work.follow(scenarioSelection, owner);
		expect(work.view.kind).toBe('idle');
		expect(work.stranded.map((entry) => entry.geometry)).toEqual([moved, movedAgain]);
		// Role-specific availability still protects exposed recovery before Start.
		const dataset = scenarioSelection.datasetId;
		const read = work.workspaceFor(owner, dataset, 'annotation');
		expect(read).toBeDefined();
		expect(work.ownsWorkspace(read!)).toBe(true);
		work.start(scenarioSelection);
		// The panel remains visible while the workspace is opening.
		expect(work.workspaceFor(owner, dataset, 'annotation')).toBe(read);
		expect(work.workspaceFor('someone-else', dataset, 'annotation')).toBeUndefined();
		expect(work.workspaceFor(owner, 'different', 'annotation')).toBeUndefined();
		expect(work.workspaceFor(owner, dataset, 'review')).toBeUndefined();
		work.suspend();
		work.follow(scenarioSelection, owner);
		expect(work.ownsWorkspace(read!)).toBe(false);
		const restored = work.workspaceFor(owner, dataset, 'annotation');
		expect(restored).toBeDefined();
		expect(work.ownsWorkspace(restored!)).toBe(true);
		expect(await work.saveBarrier()).toEqual({ ok: false, reason: 'unsaved' });
		expect(seen).toHaveLength(before);
		store.hold();
		work.discardStranded(work.stranded.map((entry) => entry.id));
		expect(work.hasUnsavedInput).toBe(false);
		expect(work.ownsWorkspace(restored!)).toBe(true);
		expect(work.stranded.map((entry) => entry.discard)).toEqual(['pending']);
		store.release();
		await vi.waitFor(() => expect(work.ownsWorkspace(restored!)).toBe(false));
		expect(store.get(previous.key)).toBeUndefined();
	});

	it('drops interrupted input for a different account and skips commands queued before suspension', async () => {
		const seen: Request[] = [];
		const { work, store } = coordinator(scenarioApi('claimed', seen));
		begin(work);
		await ready(work);
		store.fail('write', 'quota');
		work.edit(shown(work), moved);
		work.confirm(shown(work));
		work.suspend();
		expect(work.hasUnsavedInput).toBe(true);
		work.follow(scenarioSelection, 'another-account');
		expect(await work.saveBarrier()).toEqual({ ok: true });
		expect(work.strandedText()).toBeUndefined();
		expect(work.view.kind).toBe('idle');
		expect(sent(seen, '/work/command')).toEqual([]);
		expect(sent(seen, '/work/leave')).toEqual([]);
	});

	it('keeps revoked work private until the same selection is allowed, then honors a confirmed leave', async () => {
		const seen: Request[] = [];
		const time = manualTime();
		const { work, store } = coordinator(scenarioApi('claimed', seen), {
			scheduler: time.scheduler
		});
		begin(work);
		await ready(work);
		store.fail('write', 'quota');
		work.edit(shown(work), moved);
		await vi.waitFor(() => expect(work.draft?.device).toBe('failed'));
		work.follow(scenarioSelection, owner, false);
		work.follow(scenarioSelection, owner, false);
		work.start(scenarioSelection);
		expect(work.draft).toBeUndefined();
		expect(work.strandedText()).toBeUndefined();
		expect(time.fire()).toBe(0);
		work.follow({ ...scenarioSelection, variant: 'overview' }, owner);
		expect(work.strandedText()).toBeUndefined();
		expect(await work.saveBarrier()).toEqual({ ok: false, reason: 'unsaved' });
		work.follow(scenarioSelection, owner);
		expect(work.view.kind).toBe('idle');
		expect(work.stranded.map((entry) => entry.geometry)).toEqual([moved]);
		expect(sent(seen, '/work/acquire')).toHaveLength(1);
		expect(sent(seen, '/work/command')).toEqual([]);
		expect(sent(seen, '/work/leave')).toEqual([]);
		work.follow(undefined, owner);
		work.follow(scenarioSelection, owner);
		expect(work.stranded).toEqual([]);
		expect(work.hasUnsavedInput).toBe(false);
	});

	it('never broadcasts a late takeover as the next account or displays its item', async () => {
		const seen: Request[] = [];
		const api = scenarioApi('otherTab', seen);
		const post = vi.fn();
		let release!: () => void;
		const held = new Promise<void>((done) => (release = done));
		const { work } = coordinator(
			{
				...api,
				takeOverWork: async (target) => {
					const result = await api.takeOverWork(target);
					await held;
					return result;
				}
			},
			{ channel: () => ({ post, listen: () => {} }) }
		);
		begin(work);
		await settled(work, 'readOnly');
		work.takeOver(shown(work)!);
		await vi.waitFor(() => expect(sent(seen, '/work/takeover')).toHaveLength(1));
		work.suspend();
		work.follow(scenarioSelection, 'another-account');
		release();
		await work.prepareSessionChange();
		expect(post).not.toHaveBeenCalled();
		expect(sent(seen, '/work/display')).toEqual([]);
		expect(work.view.kind).toBe('idle');
	});

	it('leaves on prepareSessionChange while the session still exists', async () => {
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen));
		begin(work);
		await ready(work);
		expect(await work.prepareSessionChange()).toEqual({ ok: true });
		expect(sent(seen, '/work/leave')).toHaveLength(1);
		expect(work.view.kind).toBe('idle');
	});

	it('a leave reply cannot authorize signing out of a replacement visit', async () => {
		const seen: Request[] = [];
		const api = scenarioApi('claimed', seen);
		let release!: () => void;
		const held = new Promise<void>((done) => (release = done));
		const { work } = coordinator({
			...api,
			leaveWork: async (target) => {
				const result = await api.leaveWork(target);
				await held;
				return result;
			}
		});
		begin(work);
		await ready(work);
		const pending = work.prepareSessionChange();
		await vi.waitFor(() => expect(sent(seen, '/work/leave')).toHaveLength(1));
		work.start(scenarioSelection);
		await ready(work);
		work.edit(shown(work), moved);
		release();
		await expect(pending).resolves.toEqual({ ok: false, reason: 'failed' });
		expect(work.draft?.local).toEqual(moved);
		expect(sent(seen, '/work/leave')).toHaveLength(1);
	});

	it('never deletes a device record on its own, however old or unreadable', async () => {
		const store = new MemoryDrafts();
		const old = stored(moved, {
			generation: '9',
			updatedAt: Date.now() - 400 * 24 * 60 * 60 * 1000
		});
		store.records.set(old.key, old);
		store.records.set('garbage', { schema: 1, nonsense: true });
		const { work } = coordinator(scenarioApi('claimed'), { store });
		begin(work);
		await ready(work);
		await wait();
		expect([...store.records.keys()].sort()).toEqual([old.key, 'garbage'].sort());
		expect(store.calls).not.toContain('remove');
	});
});

/** Tabs of one browser: one scenario server, one device store, one broadcast bus. */
function browser(name: ScenarioName = 'claimed', options: { broadcast?: boolean } = {}) {
	const controls = createScenarioControls();
	const fetch = scenarioFetch(name, controls);
	const store = new MemoryDrafts();
	const listeners: ((notice: Parameters<Parameters<LeaseChannel['listen']>[0]>[0]) => void)[] = [];
	const seen: Request[] = [];
	function tab(): WorkCoordinator {
		let mine: (typeof listeners)[number] | undefined;
		const channel: LeaseChannel = {
			// Like BroadcastChannel: every other tab hears it, the sender does not.
			post: (notice) => {
				for (const listener of listeners) if (listener !== mine) listener(notice);
			},
			listen: (receive) => {
				mine = receive;
				listeners.push(receive);
			}
		};
		const api = createLabelloApi({
			baseUrl: `${origin}/api`,
			csrfToken: () => scenarioCsrfToken,
			fetch: (request) => {
				seen.push(request.clone());
				return fetch(request);
			}
		});
		return coordinator(api, {
			store,
			// Suppressed: the tab learns about a takeover only from the device fence or the server.
			channel: () => (options.broadcast ? channel : undefined)
		}).work;
	}
	return { controls, store, seen, tab };
}

const twenty: BoxGeometry = { kind: 'box', x: 0.2, y: 0.1, width: 0.4, height: 0.4 };
const thirtyFive: BoxGeometry = { kind: 'box', x: 0.35, y: 0.1, width: 0.4, height: 0.4 };
const thirtyEight: BoxGeometry = { kind: 'box', x: 0.38, y: 0.1, width: 0.4, height: 0.4 };
const thirtyNine: BoxGeometry = { kind: 'box', x: 0.39, y: 0.1, width: 0.4, height: 0.4 };
const fortyOne: BoxGeometry = { kind: 'box', x: 0.41, y: 0.1, width: 0.4, height: 0.4 };

/** Every box held in the device store, whatever its key. */
function deviceBoxes(store: MemoryDrafts): unknown[] {
	return [...store.records.values()].map(
		(value) => (value as { payload?: { geometry?: unknown } }).payload?.geometry
	);
}

/** Take the object over in `tab` and wait until it accepts edits. */
async function takeOverIn(tab: WorkCoordinator) {
	begin(tab);
	await settled(tab, 'readOnly');
	const target = shown(tab);
	if (!target) throw new Error('expected an object');
	tab.takeOver(target);
	await ready(tab);
}

describe('work coordinator: no edit is lost or silently overwritten (review regressions)', () => {
	it('locks editing while a confirmation’s outcome is unknown, and its retry deletes only the record it covers', async () => {
		const { store, seen, tab } = browser('duplicateReceipt');
		const work = tab();
		begin(work);
		await ready(work);
		work.edit(shown(work), twenty);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('device'));
		const covered = store.get(key())?.revision;
		work.confirm(shown(work));
		await vi.waitFor(() =>
			expect(work.view.kind === 'claimed' && work.view.confirmation.kind).toBe('unreachable')
		);
		// The server may already have committed 20 %: a new edit is not accepted.
		expect(work.editable(shown(work))).toBe(false);
		work.edit(shown(work), thirtyFive);
		expect(work.draft?.local).toEqual(twenty);
		expect(store.get(key())?.revision).toBe(covered);
		work.retryDecision(shown(work));
		await settled(work, 'retryLater');
		const confirms = (await commands(seen)).filter((body) => body.intent.kind === 'confirm');
		expect(confirms.map((body) => body.intent)).toEqual([
			{
				kind: 'confirm',
				changes: [{ kind: 'edit', annotationId: 'box', expectedVersion: 1, geometry: twenty }]
			},
			{
				kind: 'confirm',
				changes: [{ kind: 'edit', annotationId: 'box', expectedVersion: 1, geometry: twenty }]
			}
		]);
		await vi.waitFor(() => expect(store.get(key())).toBeUndefined());
	});

	it('keeps a newer device record when the replayed confirmation’s receipt arrives', async () => {
		const { store, tab } = browser('duplicateReceipt');
		const work = tab();
		begin(work);
		await ready(work);
		work.edit(shown(work), twenty);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('device'));
		work.confirm(shown(work));
		await vi.waitFor(() =>
			expect(work.view.kind === 'claimed' && work.view.confirmation.kind).toBe('unreachable')
		);
		// A newer revision reaches this item's record meanwhile (35 %).
		const newer = { ...stored(thirtyFive), revision: 'newer-edit:1' };
		store.records.set(key(), newer);
		work.retryDecision(shown(work));
		await settled(work, 'retryLater');
		await wait();
		expect(store.get(key())).toEqual(newer);
	});

	it.each(['reading', 'visible', 'failed'])(
		'checks a sibling’s late device commit while recovery is %s',
		async (phase) => {
			let receive!: Parameters<LeaseChannel['listen']>[0];
			const { work, store } = coordinator(scenarioApi('claimed'), {
				channel: () => ({ post: vi.fn(), listen: (listener) => (receive = listener) })
			});
			const earlier = stored(thirtyEight, { generation: '7' });
			const notice = {
				type: 'draftStored' as const,
				origin,
				userId: owner,
				key: earlier.key,
				revision: earlier.revision
			};
			const publish = () => {
				store.records.set(earlier.key, earlier);
				receive(notice);
			};
			if (phase === 'reading') {
				const scan = store.others.bind(store);
				vi.spyOn(store, 'others').mockImplementationOnce(async (slot) => {
					const found = await scan(slot);
					publish();
					return found;
				});
			}
			begin(work);
			await ready(work);
			if (phase !== 'reading') {
				receive({ ...notice, origin: 'https://other.invalid' });
				receive({ ...notice, userId: 'other' });
				receive({ ...notice, key: key('another-image') });
				receive({ ...notice, key: key() });
				expect(work.draft?.recovery).toBe('done');
				if (phase === 'failed') store.fail('others');
				publish();
				expect(work.draft?.recovery).toBe('scanning');
				if (phase === 'failed') {
					await vi.waitFor(() => expect(work.draft?.recovery).toBe('failed'));
					expect(work.leavingLosesInput).toBe(true);
					work.retryRecovery(shown(work));
				}
				await ready(work);
			}
			expect(work.stranded.map((entry) => entry.geometry)).toEqual([thirtyEight]);
			expect(work.draft?.local).toEqual(original);
			expect(store.calls.filter((call) => call === 'others')).toHaveLength(
				phase === 'failed' ? 3 : 2
			);
			expect(work.leavingLosesInput).toBe(true);
			expect(work.hasUnsavedInput).toBe(false);
		}
	);

	it('never adopts a device draft another assignment of the same object left behind', async () => {
		const store = new MemoryDrafts();
		// Saved on the device (38 %) under an assignment that was released since.
		const earlier = stored(thirtyEight, { assignmentId: 'released-assignment' });
		store.records.set(earlier.key, earlier);
		const { work } = coordinator(scenarioApi('claimed'), { store });
		begin(work);
		await ready(work);
		// The object opens at the server value; the earlier record is offered, never applied.
		expect(work.draft?.local).toEqual(original);
		expect(work.draft?.conflict).toBeUndefined();
		expect(work.draft?.restored).toBe(0);
		expect(work.editable(shown(work))).toBe(true);
		expect(work.stranded).toEqual([
			expect.objectContaining({
				origin: 'earlierSession',
				assignmentId: 'released-assignment',
				geometry: thirtyEight
			})
		]);
		// Editing writes this assignment's own record and leaves the other untouched.
		work.edit(shown(work), twenty);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('device'));
		expect(contentOf(store.get(key()))).toEqual(twenty);
		expect(store.get(earlier.key)).toEqual(earlier);
		// Confirming deletes only this assignment's record.
		work.confirm(shown(work));
		await settled(work, 'empty');
		await vi.waitFor(() => expect(store.get(key())).toBeUndefined());
		expect(store.get(earlier.key)).toEqual(earlier);
	});

	it.each(['save', 'discard'])('retries one aborted device deletion after %s', async (reason) => {
		const time = manualTime();
		const { work, store } = coordinator(scenarioApi('claimed'), { scheduler: time.scheduler });
		const old = stored(thirtyEight, { generation: '7' });
		store.records.set(old.key, old);
		begin(work);
		await ready(work);
		store.fail('remove');
		if (reason === 'save') {
			work.edit(shown(work), moved);
			await vi.waitFor(() => expect(store.get(key())).toBeDefined());
			time.fire(serverSaveDelay);
		} else {
			work.discardStranded(work.stranded.map((entry) => entry.id));
		}
		await vi.waitFor(() => expect(store.calls.filter((call) => call === 'remove')).toHaveLength(2));
		expect(store.get(key())).toBeUndefined();
		expect(store.get(old.key)).toEqual(reason === 'save' ? old : undefined);
		expect(work.stranded).toHaveLength(reason === 'save' ? 1 : 0);
	});

	it('keeps failed discards actionable and clears only a confirmed revision', async () => {
		const { work, store } = coordinator(scenarioApi('claimed'));
		const old = stored(thirtyEight, { generation: '7' });
		store.records.set(old.key, old);
		begin(work);
		await ready(work);
		const ids = work.stranded.map((entry) => entry.id);
		store.fail('remove', 'failed', 2);
		work.discardStranded(ids);
		await vi.waitFor(() => expect(work.stranded[0]?.discard).toBe('failed'));
		expect(store.get(old.key)).toEqual(old);
		expect(work.leavingLosesInput).toBe(true);
		store.hold();
		work.discardStranded(ids);
		expect(work.stranded[0]?.discard).toBe('pending');
		const newer = stored(thirtyNine, { generation: '7', revision: 'newer' });
		store.records.set(old.key, newer);
		store.release();
		await vi.waitFor(() => expect(work.stranded).toHaveLength(0));
		expect(store.get(old.key)).toEqual(newer);
	});

	it('retries a saved revision in the background without deleting a later edit', async () => {
		const time = manualTime();
		const { work, store } = coordinator(scenarioApi('claimed'), { scheduler: time.scheduler });
		begin(work);
		await ready(work);
		work.edit(shown(work), moved);
		await vi.waitFor(() => expect(store.get(key())).toBeDefined());
		store.fail('remove', 'failed', 2);
		time.fire(serverSaveDelay);
		await vi.waitFor(() => expect(work.cleanupPending).toBe(true));
		expect(saveState(work.draft)).toBe('server');
		expect(contentOf(store.get(key()))).toEqual(moved);
		work.edit(shown(work), movedAgain);
		await vi.waitFor(() => expect(contentOf(store.get(key()))).toEqual(movedAgain));
		time.fire(retryDelay(1));
		await vi.waitFor(() => expect(work.cleanupPending).toBe(false));
		expect(contentOf(store.get(key()))).toEqual(movedAgain);
	});

	it.each(['reading', 'visible', 'suspended'])(
		'retires a sibling’s exact saved revision while recovery is %s',
		async (phase) => {
			let receive!: Parameters<LeaseChannel['listen']>[0];
			const { work, store } = coordinator(scenarioApi('claimed'), {
				channel: () => ({ post: vi.fn(), listen: (listener) => (receive = listener) })
			});
			const earlier = stored(thirtyEight, { generation: '7' });
			const other = stored(thirtyNine, { generation: '8' });
			store.records.set(earlier.key, earlier);
			store.records.set(other.key, other);
			const removed = {
				type: 'draftRemoved' as const,
				origin,
				userId: owner,
				key: earlier.key,
				revision: earlier.revision
			};
			const retire = async () => {
				await store.remove(earlier.key, earlier.revision);
				receive(removed);
			};
			if (phase === 'reading') {
				const scan = store.others.bind(store);
				vi.spyOn(store, 'others').mockImplementationOnce(async (slot) => {
					const found = await scan(slot);
					await retire();
					return found;
				});
			}
			begin(work);
			await ready(work);
			if (phase !== 'reading') {
				receive({ ...removed, origin: 'https://other.invalid' });
				receive({ ...removed, userId: 'other' });
				receive({ ...removed, revision: 'older' });
				expect(work.stranded).toHaveLength(2);
				if (phase === 'suspended') work.suspend();
				await retire();
				if (phase === 'suspended') work.follow(scenarioSelection, owner);
			}
			expect(work.stranded.map((entry) => entry.geometry)).toEqual([thirtyNine]);
			expect(store.get(other.key)).toEqual(other);
			expect(work.hasUnsavedInput).toBe(false);
		}
	);

	it('never adopts a device draft of another object on the same image', async () => {
		const store = new MemoryDrafts();
		const other = stored(thirtyEight);
		const elsewhere: DraftRecord = {
			...other,
			target: { ...other.target, object: 'annotation:another-object' }
		};
		elsewhere.key = draftKey(elsewhere.owner, elsewhere.target);
		store.records.set(elsewhere.key, elsewhere);
		const { work } = coordinator(scenarioApi('claimed'), { store });
		begin(work);
		await ready(work);
		expect(work.draft?.local).toEqual(original);
		expect(work.draft?.restored).toBe(0);
		// Another object's record is not this object's to recover.
		expect(work.stranded).toEqual([]);
		expect(store.get(elsewhere.key)).toEqual(elsewhere);
	});

	it('keeps a device-only edit across leaving while commands fail, and offers it on reopening', async () => {
		const { controls, store, seen, tab } = browser();
		const work = tab();
		begin(work);
		await ready(work);
		controls.commandsOffline = true;
		work.edit(shown(work), thirtyEight);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('device'));
		work.follow(undefined, owner);
		await vi.waitFor(() => expect(sent(seen, '/work/leave')).toHaveLength(1));
		expect(deviceBoxes(store)).toEqual([thirtyEight]);
		begin(work);
		await ready(work);
		expect(work.draft?.local).toEqual(thirtyEight);
		expect(work.draft?.restored).toBe(1);
	});

	it('lets a tab that missed the takeover write only its own lease, which nobody applies (no broadcast)', async () => {
		const { store, tab } = browser();
		const first = tab();
		begin(first);
		await ready(first);

		const second = tab();
		await takeOverIn(second);

		// The first tab never heard of the takeover. Its 41 % lands under its own,
		// now stale, lease: harmless, because the server refuses its commands.
		first.edit(shown(first), fortyOne);
		await vi.waitFor(() => expect(saveState(first.draft)).toBe('device'));
		expect(contentOf(store.get(key()))).toEqual(fortyOne);
		expect(second.draft?.local).toEqual(original);

		// A third tab that takes over later opens at the server value and offers it.
		const third = tab();
		await takeOverIn(third);
		expect(third.draft?.local).toEqual(original);
		expect(third.draft?.restored).toBe(0);
		expect(third.stranded.map((entry) => entry.geometry)).toEqual([fortyOne]);
	});

	it.each(['keep', 'discard', 'discard early', 'copy early'])(
		'tracks the latest queued edit across two takeovers (%s)',
		async (action) => {
			const { store, tab } = browser('claimed', { broadcast: true });
			const first = tab();
			begin(first);
			await ready(first);
			let release!: () => void;
			const held = new Promise<void>((resume) => (release = resume));
			const write = store.write.bind(store);
			vi.spyOn(store, 'write').mockImplementationOnce(async (record) => {
				await held;
				await write(record);
			});
			first.edit(shown(first), twenty);
			first.edit(shown(first), thirtyNine);
			const second = tab();
			await takeOverIn(second);
			await settled(first, 'readOnly');
			expect(first.stranded.map((e) => e.geometry)).toEqual([thirtyNine]);
			expect(first.hasUnsavedInput).toBe(true);
			const ids = first.stranded.map((entry) => entry.id);
			if (action === 'discard early') first.discardStranded(ids);
			if (action === 'copy early') first.copyStranded(ids, () => Promise.resolve());
			release();
			await vi.waitFor(() => expect(first.busy).toBe(false));
			// The active sibling finished its first scan before either write landed.
			await ready(second);
			const latest = store.get(key())!;
			const matching = () =>
				second.stranded.filter((entry) => entry.device?.revision === latest.revision);
			expect(matching().map((entry) => entry.geometry)).toEqual([
				action === 'discard early' ? twenty : thirtyNine
			]);
			expect(second.draft?.local).toEqual(original);
			expect(second.leavingLosesInput).toBe(true);
			if (action === 'discard') {
				first.discardStranded(ids);
				await vi.waitFor(() => expect(matching()).toHaveLength(0));
			}
			const keep = !action.startsWith('discard');
			expect(first.hasUnsavedInput).toBe(false);
			first.takeOver(shown(first)!);
			await ready(first);
			expect(first.draft?.local).toEqual(original);
			expect(first.stranded.map((e) => e.geometry)).toEqual(
				action === 'keep' ? [thirtyNine] : action === 'discard early' ? [twenty] : []
			);
			expect(contentOf(store.get(key()))).toEqual(
				keep ? thirtyNine : action === 'discard early' ? twenty : undefined
			);
		}
	);

	it('keeps input saved nowhere visible after a takeover, with the unload warning, until discarded', async () => {
		const { controls, store, tab } = browser('claimed', { broadcast: true });
		const first = tab();
		begin(first);
		await ready(first);
		store.fail('write', 'quota', 50);
		controls.commandsOffline = true;
		first.edit(shown(first), thirtyNine);
		await vi.waitFor(() => expect(saveState(first.draft)).toBe('deviceFailed'));

		const second = tab();
		await takeOverIn(second);
		// The broadcast names the replacement assignment and the one it replaced.
		await settled(first, 'readOnly');
		expect(first.stranded).toEqual([
			{
				id: `${key()}#1`,
				origin: 'takeover',
				selection: scenarioSelection,
				imageId: item.imageId,
				object,
				assignmentId: item.assignmentId,
				generation: item.generation,
				geometry: thirtyNine
			}
		]);
		expect(first.strandedText()).toBe('Left 39.0%, Top 10.0%, Width 40.0%, Height 40.0%');
		expect(first.hasUnsavedInput).toBe(true);
		expect(first.barrierState).toBe('unsaved');
		expect(await first.saveBarrier()).toEqual({ ok: false, reason: 'unsaved' });
		first.discardStranded([`${key()}#1`]);
		expect(first.hasUnsavedInput).toBe(false);
	});

	it('refuses to prepare a session change while input is saved nowhere, and discards nothing', async () => {
		const { controls, store, seen, tab } = browser();
		const work = tab();
		begin(work);
		await ready(work);
		store.fail('write', 'quota', 50);
		controls.commandsOffline = true;
		work.edit(shown(work), thirtyNine);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('deviceFailed'));
		expect(await work.prepareSessionChange()).toEqual({ ok: false, reason: 'unsaved' });
		expect(sent(seen, '/work/leave')).toHaveLength(0);
		expect(work.view.kind).toBe('claimed');
		expect(work.draft?.local).toEqual(thirtyNine);
		expect(work.hasUnsavedInput).toBe(true);
	});

	it('uses the replacement assignment and generation the takeover returns', async () => {
		const { seen, tab } = browser('otherTab');
		const work = tab();
		begin(work);
		await settled(work, 'readOnly');
		const target = shown(work);
		if (!target) throw new Error('expected an object');
		work.takeOver(target);
		await ready(work);
		// One display, of the replacement: the retired assignment is never sent again.
		const displays = await bodies<WorkspaceTarget>(seen, '/work/display');
		expect(displays).toHaveLength(1);
		expect(displays[0]).toMatchObject({
			generation: '2',
			item: { assignmentId: 'tab_scenario-1' }
		});
		const claims = (await bodies<AcquireWorkspaceItem>(seen, '/work/acquire')).filter(
			(body) => !body.prefetch
		);
		expect(claims).toHaveLength(1);
		work.edit(shown(work), twenty);
		work.confirm(shown(work));
		await settled(work, 'empty');
		const confirm = (await commands(seen)).find((body) => body.intent.kind === 'confirm');
		expect(confirm?.target).toMatchObject({
			generation: '2',
			item: { assignmentId: 'tab_scenario-1' }
		});
	});
});

/**
 * Tabs of one browser whose takeover requests the test controls: hold one at
 * the server's door, or let the server commit it and lose the answer, as a
 * tab that crashed mid-takeover would.
 */
function takeoverWindow() {
	const controls = createScenarioControls();
	const serve = scenarioFetch('claimed', controls);
	const store = new MemoryDrafts();
	let open: () => void = () => {};
	const gate = new Promise<void>((resolve) => (open = resolve));
	let arrived = false;
	function tab(
		seen: Request[] = [],
		options: WorkCoordinatorOptions & { takeover?: 'held' | 'answerLost' } = {}
	) {
		const { takeover, ...rest } = options;
		const api = createLabelloApi({
			baseUrl: `${origin}/api`,
			csrfToken: () => scenarioCsrfToken,
			fetch: async (request) => {
				seen.push(request.clone());
				if (new URL(request.url).pathname === '/api/work/takeover') {
					if (takeover === 'held') {
						arrived = true;
						await gate;
					}
					if (takeover === 'answerLost') {
						await serve(request);
						throw new TypeError('the tab closed before the answer arrived');
					}
				}
				return serve(request);
			}
		});
		return coordinator(api, { store, ...rest }).work;
	}
	return { store, tab, arrived: () => arrived, release: () => open() };
}

describe('work coordinator: the server lease is the only fence (re-review findings 2–4)', () => {
	it('lets the holding tab keep saving on its device however long a takeover takes', async () => {
		const window = takeoverWindow();
		const time = manualTime();
		const first = window.tab([], { scheduler: time.scheduler });
		begin(first);
		await ready(first);
		const second = window.tab([], { takeover: 'held' });
		begin(second);
		await settled(second, 'readOnly');
		const target = shown(second);
		if (!target) throw new Error('expected an object');
		second.takeOver(target);
		await vi.waitFor(() => expect(window.arrived()).toBe(true));

		// No reservation to wait out or compete with: the holding tab's edit is
		// saved on its device under its own lease.
		first.edit(shown(first), moved);
		await vi.waitFor(() => expect(saveState(first.draft)).toBe('device'));
		expect(first.draft?.device).toBe('idle');
		expect(contentOf(window.store.get(key()))).toEqual(moved);

		window.release();
		await ready(second);
		// The new lease opens at the server value and offers the old lease's record.
		expect(second.draft?.local).toEqual(original);
		expect(second.stranded.map((entry) => entry.geometry)).toEqual([moved]);
		// The old tab's save is refused by the server; its record stays on the device.
		time.fire(serverSaveDelay);
		await settled(first, 'readOnly');
		expect(first.stranded).toEqual([]);
		expect(contentOf(window.store.get(key()))).toEqual(moved);
	});

	it('lets two tabs take over at once without either blocking the other on the device', async () => {
		const window = takeoverWindow();
		const first = window.tab();
		begin(first);
		await ready(first);
		const second = window.tab();
		const third = window.tab();
		begin(second);
		begin(third);
		await settled(second, 'readOnly');
		await settled(third, 'readOnly');
		const two = shown(second);
		const three = shown(third);
		if (!two || !three) throw new Error('expected an object');
		second.takeOver(two);
		third.takeOver(three);
		// The server lets exactly one win; the other learns it lost, nothing waits on the device.
		await vi.waitFor(() => {
			const winners = [second, third].filter((tab) => tab.view.kind === 'claimed');
			const losers = [second, third].filter(
				(tab) => tab.view.kind === 'readOnly' && tab.view.takeover.kind === 'lost'
			);
			expect([winners.length, losers.length]).toEqual([1, 1]);
		});
		const winner = second.view.kind === 'claimed' ? second : third;
		await ready(winner);
		expect(winner.editable(shown(winner))).toBe(true);
	});

	it('offers the record a crash between a takeover and its answer left behind', async () => {
		const window = takeoverWindow();
		const first = window.tab();
		begin(first);
		await ready(first);
		first.edit(shown(first), moved);
		await vi.waitFor(() => expect(saveState(first.draft)).toBe('device'));

		// The second tab's takeover commits on the server, then the tab is gone.
		const crashed = window.tab([], { takeover: 'answerLost' });
		begin(crashed);
		await settled(crashed, 'readOnly');
		const target = shown(crashed);
		if (!target) throw new Error('expected an object');
		crashed.takeOver(target);
		await vi.waitFor(() => {
			expect(crashed.view.kind === 'readOnly' && crashed.view.takeover.kind).toBe('failed');
		});

		// A third tab takes the replacement over a generation later. No tab had to
		// remember the predecessor: the first lease's record is found by object.
		const third = window.tab();
		await takeOverIn(third);
		expect(third.view.kind === 'claimed' && third.view.item.generation).toBe('3');
		expect(third.draft?.local).toEqual(original);
		expect(third.stranded).toEqual([
			expect.objectContaining({
				origin: 'earlierSession',
				assignmentId: item.assignmentId,
				geometry: moved
			})
		]);
		expect(contentOf(window.store.get(key()))).toEqual(moved);
	});
});

describe('work coordinator: recovery and stranded entries are append-only (findings 1 and 5)', () => {
	it('keeps each takeover’s unsaved input, oldest first, until the user discards it', async () => {
		const { controls, store, tab } = browser('claimed', { broadcast: true });
		store.fail('write', 'quota', 500);
		controls.commandsOffline = true;
		const first = tab();
		begin(first);
		await ready(first);
		first.edit(shown(first), thirtyNine);
		await vi.waitFor(() => expect(saveState(first.draft)).toBe('deviceFailed'));

		// Another tab takes the object; the first tab's 39 % is stranded.
		const second = tab();
		await takeOverIn(second);
		await settled(first, 'readOnly');

		// The first tab takes it back and edits again; a third takeover follows.
		const back = shown(first);
		if (!back) throw new Error('expected an object');
		first.takeOver(back);
		await ready(first);
		first.edit(shown(first), fortyOne);
		await vi.waitFor(() => expect(saveState(first.draft)).toBe('deviceFailed'));
		await settled(second, 'readOnly');
		const again = shown(second);
		if (!again) throw new Error('expected an object');
		second.takeOver(again);
		await ready(second);
		await settled(first, 'readOnly');

		// Both inputs stay: neither replaced the other.
		expect(first.stranded.map((entry) => [entry.origin, entry.geometry])).toEqual([
			['takeover', thirtyNine],
			['takeover', fortyOne]
		]);
		const ids = first.stranded.map((entry) => entry.id);
		expect(ids[0]).toMatch(/#1$/);
		expect(ids[1]).toMatch(/#2$/);
		expect(first.strandedText()).toBe(
			[
				'Left 39.0%, Top 10.0%, Width 40.0%, Height 40.0%',
				'Left 41.0%, Top 10.0%, Width 40.0%, Height 40.0%'
			].join('\n')
		);
		expect(first.barrierState).toBe('unsaved');
		expect(await first.saveBarrier()).toEqual({ ok: false, reason: 'unsaved' });

		const [older, newer] = first.stranded;
		if (!older || !newer) throw new Error('expected two entries');
		first.discardStranded([older.id]);
		expect(first.stranded).toEqual([newer]);
		expect(first.hasUnsavedInput).toBe(true);
		first.discardStranded([newer.id]);
		expect(first.hasUnsavedInput).toBe(false);
	});

	it.each(['discard', 'save', 'replace'] as const)(
		'resumes only the exact pending device deletion after a tab exits during %s',
		async (operation) => {
			const marks = new Map<string, string>();
			vi.stubGlobal('localStorage', {
				getItem: (key: string) => marks.get(key) ?? null,
				setItem: (key: string, value: string) => marks.set(key, value),
				removeItem: (key: string) => marks.delete(key)
			});
			try {
				const time = manualTime();
				const store = new MemoryDrafts();
				const old = stored(thirtyFive, { generation: '9', revision: 'first' });
				if (operation !== 'save') store.records.set(old.key, old);
				const { work } = coordinator(scenarioApi('claimed'), { store, scheduler: time.scheduler });
				begin(work);
				await ready(work);
				if (operation === 'save') {
					work.edit(shown(work), moved);
					await vi.waitFor(() => expect(store.get(key())).toBeDefined());
				}
				store.hold();
				if (operation === 'save') time.fire(serverSaveDelay);
				else work.discardStranded(work.stranded.map((e) => e.id));
				await vi.waitFor(() => expect(store.calls).toContain('remove'));
				work.pageHidden();
				expect(
					[...marks.keys()].filter((k) => k.startsWith('labello-draft-removal:'))
				).toHaveLength(1);
				// Closing abandons the first store's pending transaction. Reopen its committed snapshot.
				const reopened = new MemoryDrafts();
				for (const [k, v] of store.records) reopened.records.set(k, v);
				if (operation === 'replace')
					reopened.records.set(
						old.key,
						stored(thirtyEight, { generation: '9', revision: 'second' })
					);
				const next = coordinator(scenarioApi('claimed'), { store: reopened }).work;
				begin(next);
				await ready(next);
				expect(next.draft?.local).toEqual(original);
				expect(next.stranded.map((e) => e.geometry)).toEqual(
					operation === 'replace' ? [thirtyEight] : []
				);
				expect(reopened.records.size).toBe(operation === 'replace' ? 1 : 0);
				if (operation !== 'replace')
					expect(
						[...marks.keys()].filter((k) => k.startsWith('labello-draft-removal:'))
					).toHaveLength(0);
				store.release();
			} finally {
				vi.unstubAllGlobals();
			}
		}
	);

	it.each([false, true])(
		'reconciles an earlier lease after a missed delete, with replacement %s',
		async (replaced) => {
			const store = new MemoryDrafts();
			const old = stored(thirtyFive, { generation: '9', revision: 'first' });
			store.records.set(old.key, old);
			const { work } = coordinator(scenarioApi('claimed'), { store, scheduler: realTime });
			begin(work);
			await ready(work);
			expect(work.stranded.map((e) => e.geometry)).toEqual([thirtyFive]);
			work.edit(shown(work), twenty);
			await vi.waitFor(() => expect(saveState(work.draft)).toBe('server'));
			if (replaced) {
				const newer = stored(thirtyEight, { generation: '9', revision: 'second' });
				store.records.set(old.key, newer);
				work.edit(shown(work), movedAgain);
				await vi.waitFor(() =>
					expect(work.stranded.map((e) => e.geometry)).toEqual([thirtyFive, thirtyEight])
				);
				await vi.waitFor(() => expect(saveState(work.draft)).toBe('server'));
			}
			// Another tab acknowledges or discards only the last revision this device held.
			expect(await store.remove(old.key, replaced ? 'second' : 'first')).toBe(true);
			work.edit(shown(work), moved);
			await vi.waitFor(() => expect(saveState(work.draft)).toBe('server'));
			expect(work.stranded.map((e) => e.geometry)).toEqual(replaced ? [thirtyFive] : []);
			expect(work.leavingLosesInput).toBe(replaced);
		}
	);

	it('does not infer removal from a device record this version cannot decode', async () => {
		const store = new MemoryDrafts();
		const old = stored(thirtyFive, { generation: '9', revision: 'first' });
		store.records.set(old.key, old);
		const { work } = coordinator(scenarioApi('claimed'), { store, scheduler: realTime });
		begin(work);
		await ready(work);
		expect(work.stranded.map((e) => e.geometry)).toEqual([thirtyFive]);
		store.records.set(old.key, { ...old, schema: draftSchema + 1 });
		for (const edit of [twenty, moved]) {
			work.edit(shown(work), edit);
			await vi.waitFor(() => expect(saveState(work.draft)).toBe('server'));
		}
		expect(work.stranded.map((e) => e.geometry)).toEqual([thirtyFive]);
		expect(work.leavingLosesInput).toBe(true);
	});

	it('adds a stale tab’s newer write as a new entry and never replaces the one shown', async () => {
		const store = new MemoryDrafts();
		const stale = stored(thirtyFive, { generation: '9', revision: 'stale:1' });
		store.records.set(stale.key, stale);
		const { work } = coordinator(scenarioApi('claimed'), { store, scheduler: realTime });
		begin(work);
		await ready(work);
		expect(work.stranded.map((entry) => entry.geometry)).toEqual([thirtyFive]);
		// The stale tab writes again under its own lease.
		store.records.set(stale.key, {
			...stale,
			revision: 'stale:2',
			payload: { kind: 'objectBox', geometry: thirtyEight }
		});
		// Two saves: the second displays again first, which looks for records again.
		work.edit(shown(work), twenty);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('server'));
		work.edit(shown(work), movedAgain);
		await vi.waitFor(() => expect(work.stranded).toHaveLength(2));
		expect(work.stranded.map((entry) => entry.geometry)).toEqual([thirtyFive, thirtyEight]);
	});

	it('copies entries without deleting their records, and Discard deletes exactly the revision shown', async () => {
		const store = new MemoryDrafts();
		const first = stored(thirtyFive, { generation: '8', revision: 'r8', updatedAt: 1 });
		const second = stored(thirtyEight, { generation: '9', revision: 'r9', updatedAt: 2 });
		for (const entry of [first, second]) store.records.set(entry.key, entry);
		const { work } = coordinator(scenarioApi('claimed'), { store });
		begin(work);
		await ready(work);
		const [one, two] = work.stranded;
		if (!one || !two) throw new Error('expected two entries');
		expect(work.leavingLosesInput).toBe(true);
		// Saved on this device: a reload loses nothing.
		expect(work.hasUnsavedInput).toBe(false);

		let pasted = '';
		const copied = await new Promise<boolean>((done) =>
			work.copyStranded(
				[one.id],
				(text) => {
					pasted = text;
					return Promise.resolve();
				},
				done
			)
		);
		expect(copied).toBe(true);
		expect(pasted).toBe('Left 35.0%, Top 10.0%, Width 40.0%, Height 40.0%');
		expect(work.stranded).toEqual([two]);
		expect(store.get(first.key)).toEqual(first);

		// A failed copy keeps the entry.
		const failed = await new Promise<boolean>((done) =>
			work.copyStranded([two.id], () => Promise.reject(new Error('denied')), done)
		);
		expect(failed).toBe(false);
		expect(work.stranded).toEqual([two]);

		// The stale tab wrote again since: Discard leaves that newer revision alone.
		store.records.set(second.key, { ...second, revision: 'r9b' });
		work.discardStranded([two.id]);
		await wait();
		expect(store.get(second.key)?.revision).toBe('r9b');
		expect(work.leavingLosesInput).toBe(false);
	});

	it('offers a schema 1 record for recovery and keeps it', async () => {
		const store = new MemoryDrafts();
		const legacyKey = legacyDraftKey(
			{ origin, userId: owner },
			{
				datasetId: scenarioSelection.datasetId,
				taskId: item.taskId,
				imageId: item.imageId,
				object,
				kind: 'annotation',
				variant: 'objects'
			}
		);
		const old = {
			schema: 1,
			key: legacyKey,
			revision: 'legacy:1',
			updatedAt: 1,
			target: { assignmentId: 'legacy-assignment' },
			payload: { kind: 'objectBox', geometry: thirtyEight }
		};
		store.records.set(legacyKey, old);
		const { work } = coordinator(scenarioApi('claimed'), { store });
		begin(work);
		await ready(work);
		expect(work.draft?.local).toEqual(original);
		expect(work.stranded).toEqual([
			expect.objectContaining({ origin: 'earlierSession', geometry: thirtyEight })
		]);
		expect(store.records.get(legacyKey)).toEqual(old);
	});
});

describe('work coordinator: leaving protects unresolved choices (finding 6)', () => {
	it('counts an open conflict, even dismissed, as unresolved for leaving and sign-out', async () => {
		const store = new MemoryDrafts();
		const changed = stored(moved, { base: 'server content moved on since' });
		store.records.set(changed.key, changed);
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen), { store, scheduler: realTime });
		begin(work);
		await ready(work);
		expect(work.draft?.conflict).toEqual(moved);
		// Dismissing the dialog (Escape) leaves the choice open.
		expect(work.hasUnsavedInput).toBe(false);
		expect(work.leavingLosesInput).toBe(true);
		expect(await work.settle(50, 'leave')).toBe(false);
		expect(await work.prepareSessionChange()).toEqual({ ok: false, reason: 'unsaved' });
		expect(sent(seen, '/work/leave')).toHaveLength(0);
		work.resolveConflict(shown(work), 'useCurrent');
		expect(await work.prepareSessionChange()).toEqual({ ok: true });
		expect(sent(seen, '/work/leave')).toHaveLength(1);
	});
});

describe('work coordinator: SessionGuard (package 28)', () => {
	sessionGuardContract('WorkCoordinator', async () => {
		const controls = createScenarioControls();
		const serve = scenarioFetch('claimed', controls);
		let hold: Promise<void> | undefined;
		const api = createLabelloApi({
			baseUrl: `${origin}/api`,
			csrfToken: () => scenarioCsrfToken,
			fetch: async (request) => {
				if (hold && new URL(request.url).pathname === '/api/work/command') await hold;
				return serve(request);
			}
		});
		const { work } = coordinator(api, { scheduler: realTime });
		begin(work);
		await ready(work);
		return {
			guard: workSessionGuard(work),
			async startWrite() {
				let release: () => void = () => {};
				hold = new Promise<void>((resolve) => (release = resolve));
				work.edit(shown(work), moved);
				await vi.waitFor(() => expect(work.draft?.serverStatus).toBe('saving'));
				return release;
			}
		};
	});

	it('answers unsaved for input saved nowhere, from both hooks, and changes nothing', async () => {
		const controls = createScenarioControls();
		const seen: Request[] = [];
		const { work, store } = coordinator(scenarioApi('claimed', seen, controls), {
			scheduler: realTime
		});
		const guard = workSessionGuard(work);
		begin(work);
		await ready(work);
		store.fail('write', 'quota', 50);
		controls.commandsOffline = true;
		work.edit(shown(work), thirtyNine);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('deviceFailed'));
		expect(guard.state()).toBe('unsaved');
		expect(await guard.saveBarrier()).toEqual({ ok: false, reason: 'unsaved' });
		expect(await guard.prepareSessionChange()).toEqual({ ok: false, reason: 'unsaved' });
		expect(sent(seen, '/work/leave')).toHaveLength(0);
		expect(work.draft?.local).toEqual(thirtyNine);
	});

	it('clears a reload but not a sign-out for an edit only this device holds', async () => {
		const controls = createScenarioControls();
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen, controls), { scheduler: realTime });
		const guard = workSessionGuard(work);
		begin(work);
		await ready(work);
		controls.commandsOffline = true;
		work.edit(shown(work), thirtyEight);
		await vi.waitFor(() => expect(saveState(work.draft)).toBe('device'));
		expect(work.hasUnsavedInput).toBe(false);
		expect(work.leavingLosesInput).toBe(true);
		expect(await guard.saveBarrier()).toEqual({ ok: true });
		expect(await guard.prepareSessionChange()).toEqual({ ok: false, reason: 'unsaved' });
		expect(sent(seen, '/work/leave')).toHaveLength(0);
		// Back online: the hook itself sends the waiting save and waits for its answer.
		controls.commandsOffline = false;
		expect(await guard.prepareSessionChange()).toEqual({ ok: true });
		expect(sent(seen, '/work/leave')).toHaveLength(1);
	});

	it('never answers clear while a write is still in flight after the wait', async () => {
		const controls = createScenarioControls();
		const serve = scenarioFetch('claimed', controls);
		const api = createLabelloApi({
			baseUrl: `${origin}/api`,
			csrfToken: () => scenarioCsrfToken,
			fetch: async (request) => {
				if (new URL(request.url).pathname === '/api/work/command') await new Promise(() => {});
				return serve(request);
			}
		});
		const { work } = coordinator(api, { scheduler: realTime });
		begin(work);
		await ready(work);
		work.edit(shown(work), moved);
		await vi.waitFor(() => expect(work.draft?.serverStatus).toBe('saving'));
		expect(await work.saveBarrier(30)).toEqual({ ok: false, reason: 'failed' });
		expect(await work.prepareSessionChange(30)).toEqual({ ok: false, reason: 'failed' });
	});

	it('leaves the bound of the wait to the shell, which offers to keep waiting', async () => {
		const { work } = coordinator(scenarioApi('claimed'));
		const save = vi.spyOn(work, 'saveBarrier');
		const prepare = vi.spyOn(work, 'prepareSessionChange');
		const guard = workSessionGuard(work);
		expect(await guard.saveBarrier()).toEqual({ ok: true });
		expect(await guard.prepareSessionChange()).toEqual({ ok: true });
		expect(save).toHaveBeenCalledWith(Infinity);
		expect(prepare).toHaveBeenCalledWith(Infinity);
	});

	it('answers failed when the coordinator rejects unexpectedly', async () => {
		const { work } = coordinator(scenarioApi('claimed'));
		const guard = workSessionGuard(work);
		vi.spyOn(work, 'saveBarrier').mockRejectedValueOnce(new Error('boom'));
		vi.spyOn(work, 'prepareSessionChange').mockRejectedValueOnce(new Error('boom'));
		expect(await guard.saveBarrier()).toEqual({ ok: false, reason: 'failed' });
		expect(await guard.prepareSessionChange()).toEqual({ ok: false, reason: 'failed' });
	});
});

/** Commands wait at a gate each, released one by one in order. */
function gatedCommands(name: ScenarioName = 'claimed') {
	const controls = createScenarioControls();
	const serve = scenarioFetch(name, controls);
	const seen: Request[] = [];
	const gates: (() => void)[] = [];
	const api = createLabelloApi({
		baseUrl: `${origin}/api`,
		csrfToken: () => scenarioCsrfToken,
		fetch: async (request) => {
			seen.push(request.clone());
			if (new URL(request.url).pathname === '/api/work/command') {
				await new Promise<void>((pass) => gates.push(pass));
			}
			return serve(request);
		}
	});
	return { api, seen, gates };
}

describe('work coordinator: the guards wait for the drained queue (re-review finding 3)', () => {
	it.each(['suspend', 'switch', 'navigate'])(
		'does not drain or leave replacement work after %s while sign-out waits',
		async (change) => {
			const controls = createScenarioControls();
			controls.holdSaves = true;
			const seen: Request[] = [];
			const api = scenarioApi('claimed', seen, controls);
			const time = manualTime();
			const { work } = coordinator(api, { scheduler: time.scheduler });
			begin(work);
			await ready(work);
			work.edit(shown(work), moved);
			const prepared = workSessionGuard(work).prepareSessionChange();
			await vi.waitFor(() => expect(controls.committedSaves()).toBe(1));
			const dataset = scenarioSelection.datasetId;
			const token = work.workspaceFor(owner, dataset, 'annotation');
			expect(token).toBe('scenario-workspace-1');
			expect(work.ownsWorkspace(token!)).toBe(true);
			expect(work.workspaceFor('someone-else', dataset, 'annotation')).toBeUndefined();
			expect(work.workspaceFor(owner, 'different', 'annotation')).toBeUndefined();
			expect(work.workspaceFor(owner, dataset, 'review')).toBeUndefined();

			if (change === 'navigate') work.follow(undefined, owner);
			else if (change === 'suspend') work.suspend();
			work.follow(scenarioSelection, change === 'switch' ? 'another-account' : owner);
			work.start(scenarioSelection);
			await settled(work, 'readOnly');
			work.takeOver(shown(work)!);
			await ready(work);
			expect(work.ownsWorkspace('scenario-workspace-1')).toBe(false);
			work.edit(shown(work), movedAgain);
			controls.holdSaves = false;
			controls.releaseSaves();
			await expect(prepared).resolves.toEqual({ ok: false, reason: 'failed' });
			expect(work.draft?.local).toEqual(movedAgain);
			expect(sent(seen, '/work/command')).toHaveLength(1);
			expect(time.fire(serverSaveDelay)).toBe(1);
			const leaves = await bodies<WorkspaceDeparture>(seen, '/work/leave');
			expect(leaves.map((body) => body.workspaceToken)).toEqual(
				change === 'navigate' ? ['scenario-workspace-1'] : []
			);
		}
	);

	it('sends and waits for a save queued while sign-out waits, then leaves', async () => {
		const { api, seen, gates } = gatedCommands();
		const { work } = coordinator(api, { scheduler: realTime });
		begin(work);
		await ready(work);
		work.edit(shown(work), moved);
		const answer = work.prepareSessionChange();
		await vi.waitFor(() => expect(gates).toHaveLength(1));
		// A second edit lands while the guard waits for the first save.
		work.edit(shown(work), movedAgain);
		gates.shift()?.();
		await vi.waitFor(() => expect(gates).toHaveLength(1));
		expect(sent(seen, '/work/leave')).toHaveLength(0);
		gates.shift()?.();
		expect(await answer).toEqual({ ok: true });
		const saves = (await commands(seen)).map((body) => body.intent);
		expect(saves.at(-1)).toEqual({
			kind: 'saveDraft',
			draft: { kind: 'object', geometry: movedAgain }
		});
		expect(sent(seen, '/work/leave')).toHaveLength(1);
	});

	it('never clears a reload while a save queued mid-wait is still unanswered', async () => {
		const { api, gates } = gatedCommands();
		const { work } = coordinator(api, { scheduler: realTime });
		begin(work);
		await ready(work);
		work.edit(shown(work), moved);
		let answered = false;
		const answer = work.saveBarrier().then((result) => {
			answered = true;
			return result;
		});
		await vi.waitFor(() => expect(gates).toHaveLength(1));
		work.edit(shown(work), movedAgain);
		gates.shift()?.();
		await vi.waitFor(() => expect(gates).toHaveLength(1));
		await wait();
		expect(answered).toBe(false);
		gates.shift()?.();
		expect(await answer).toEqual({ ok: true });
		expect(work.draft?.serverSequence).toBe(work.draft?.sequence);
		expect(work.busy).toBe(false);
	});

	it('answers failed when a save queued mid-wait is still in flight at the bound', async () => {
		const { api, gates } = gatedCommands();
		const { work } = coordinator(api, { scheduler: realTime });
		begin(work);
		await ready(work);
		work.edit(shown(work), moved);
		const answer = work.saveBarrier(150);
		await vi.waitFor(() => expect(gates).toHaveLength(1));
		work.edit(shown(work), movedAgain);
		gates.shift()?.();
		expect(await answer).toEqual({ ok: false, reason: 'failed' });
	});
});

describe('work coordinator: a failed recovery scan fails closed (re-review finding 2)', () => {
	it('blocks confirming and leaving until the scan succeeds, then offers what it found', async () => {
		const store = new MemoryDrafts();
		const earlier = stored(moved, { assignmentId: 'earlier-assignment' });
		store.records.set(earlier.key, earlier);
		store.fail('others');
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen), { store, scheduler: realTime });
		begin(work);
		await ready(work);
		expect(work.draft?.recovery).toBe('failed');
		expect(work.stranded).toEqual([]);
		work.confirm(shown(work));
		await wait();
		expect((await commands(seen)).filter((body) => body.intent.kind === 'confirm')).toEqual([]);
		expect(work.leavingLosesInput).toBe(true);
		expect(await work.prepareSessionChange()).toEqual({ ok: false, reason: 'unsaved' });
		expect(sent(seen, '/work/leave')).toHaveLength(0);

		work.retryRecovery(shown(work));
		await vi.waitFor(() => expect(work.draft?.recovery).toBe('done'));
		expect(work.stranded.map((entry) => entry.geometry)).toEqual([moved]);
		work.confirm(shown(work));
		await vi.waitFor(async () =>
			expect((await commands(seen)).some((body) => body.intent.kind === 'confirm')).toBe(true)
		);
		expect(store.records.has(earlier.key)).toBe(true);
	});

	it('confirms after a failed scan only when the user continues without the earlier changes', async () => {
		const store = new MemoryDrafts();
		store.fail('others');
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen), { store, scheduler: realTime });
		begin(work);
		await ready(work);
		expect(work.draft?.recovery).toBe('failed');
		work.continueWithoutRecovery(shown(work));
		expect(work.leavingLosesInput).toBe(false);
		work.confirm(shown(work));
		await vi.waitFor(async () =>
			expect((await commands(seen)).some((body) => body.intent.kind === 'confirm')).toBe(true)
		);
	});

	it('sends no confirmation when the scan of the redisplay before it fails', async () => {
		const store = new MemoryDrafts();
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen), { store, scheduler: realTime });
		begin(work);
		await ready(work);
		work.edit(shown(work), moved);
		await vi.waitFor(() => expect(work.draft?.serverSequence).toBe(1));
		// The save changed the revision: confirming displays again, and scans again.
		store.fail('others');
		work.confirm(shown(work));
		await vi.waitFor(() => expect(work.draft?.recovery).toBe('failed'));
		await vi.waitFor(() =>
			expect(work.view.kind === 'claimed' && work.view.confirmation.kind).toBe('idle')
		);
		expect((await commands(seen)).filter((body) => body.intent.kind === 'confirm')).toEqual([]);
	});
});

describe('work coordinator: second re-review regressions', () => {
	it('asks before leaving while the retried recovery scan is still running', async () => {
		const store = new MemoryDrafts();
		store.fail('others');
		const seen: Request[] = [];
		const { work } = coordinator(scenarioApi('claimed', seen), { store, scheduler: realTime });
		begin(work);
		await ready(work);
		expect(work.draft?.recovery).toBe('failed');
		store.hold();
		work.retryRecovery(shown(work));
		expect(work.draft?.recovery).toBe('scanning');
		expect(work.leavingLosesInput).toBe(true);
		expect(await work.settle(50, 'leave')).toBe(false);
		expect(await work.prepareSessionChange(50)).toEqual({ ok: false, reason: 'failed' });
		expect(sent(seen, '/work/leave')).toHaveLength(0);
		store.release();
		await vi.waitFor(() => expect(work.draft?.recovery).toBe('done'));
		expect(work.leavingLosesInput).toBe(false);
		expect(await work.prepareSessionChange()).toEqual({ ok: true });
	});

	it('answers failed while a save’s revision refresh is still held at the deadline', async () => {
		const controls = createScenarioControls();
		const serve = scenarioFetch('claimed', controls);
		let holdDisplay = false;
		const api = createLabelloApi({
			baseUrl: `${origin}/api`,
			csrfToken: () => scenarioCsrfToken,
			fetch: async (request) => {
				if (holdDisplay && new URL(request.url).pathname === '/api/work/display') {
					await new Promise(() => {});
				}
				return serve(request);
			}
		});
		const { work } = coordinator(api, { scheduler: realTime });
		begin(work);
		await ready(work);
		work.edit(shown(work), moved);
		await vi.waitFor(() => expect(work.draft?.serverSequence).toBe(1));
		// The committed save changed the revision: the next save displays again first.
		holdDisplay = true;
		work.edit(shown(work), movedAgain);
		expect(await work.saveBarrier(100)).toEqual({ ok: false, reason: 'failed' });
		expect(await work.prepareSessionChange(100)).toEqual({ ok: false, reason: 'failed' });
	});
});

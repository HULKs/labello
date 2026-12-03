import { describe, expect, it, vi } from 'vitest';
import type { ApiResult, LabelloApi } from '#lib/api/client.js';
import type {
	AnnotationCommand,
	AnnotationCommandOutcome,
	AnnotationEditor,
	ReviewChange,
	WorkspaceItem
} from '#lib/api/contract.js';
import { recordedWork } from '#lib/dev/fixtures.js';
import { MemoryDrafts } from '#lib/test/memory-drafts.js';
import { baselineOf, baseFingerprint, itemContent, type WorkContent } from './content.js';
import {
	WorkCoordinator,
	type DisplayedItem,
	type WorkflowSelection
} from './coordinator.svelte.js';

// A decision is made on what was drawn (review findings 1, 3 and 9), never
// loses a reviewer's proposal (2), and never sends another decision in place
// of one whose answer is lost (4).

const claimed = recordedWork.claimed.item;
const box = (x: number) => ({ kind: 'box' as const, x, y: 0.1, width: 0.2, height: 0.2 });

function editor(x = 0.1, version = 1): AnnotationEditor {
	return {
		...claimed.editor!,
		annotations: [{ annotationId: 'robot', classId: 'pixel', geometry: box(x), version }],
		draft: null,
		review: {
			changes: [],
			comment: null,
			dispositions: [],
			draftSequence: '0',
			operations: [],
			proposal: [],
			returnReasons: [],
			selfReviewException: false,
			targetToken: 'target',
			versionReceipts: []
		}
	};
}

const change = (x: number, expectedVersion = 1): ReviewChange => ({
	kind: 'annotation',
	change: { kind: 'edit', annotationId: 'robot', expectedVersion, geometry: box(x) }
});
const proposal = (x: number): WorkContent => ({
	kind: 'review',
	changes: [change(x)],
	comment: 'Include the arm.'
});

const lost: ApiResult<never> = { ok: false, failure: { kind: 'unreachable' } };
const committed: ApiResult<AnnotationCommandOutcome> = {
	ok: true,
	value: { outcome: 'committed' } as AnnotationCommandOutcome
};

async function open(kind: 'annotation' | 'review' = 'review', shown = editor()) {
	const selection: WorkflowSelection = {
		datasetId: 'ds',
		taskId: claimed.taskId,
		kind,
		variant: 'overview'
	};
	const server = { editor: shown, revision: 1, done: false };
	const item = (): WorkspaceItem => ({
		...claimed,
		source: null,
		variant: 'overview',
		writable: true,
		revision: `r${server.revision}`,
		editor: server.editor
	});
	const sent: AnnotationCommand[] = [];
	const answers: ((body: AnnotationCommand) => ApiResult<AnnotationCommandOutcome> | undefined)[] =
		[];
	const ok = (value: unknown) => Promise.resolve({ ok: true, value });
	const answer = (body: AnnotationCommand) => {
		sent.push(body);
		const prepared = answers.shift()?.(body);
		if (prepared) return prepared;
		if (body.intent.kind === 'skip') server.done = true;
		return committed;
	};
	const api = {
		openWorkspace: () => ok({ workspaceToken: 'tab' }),
		acquireWork: () =>
			ok(server.done ? { outcome: 'empty' } : { outcome: 'claimed', item: item() }),
		displayWork: () => {
			server.revision += 1;
			return ok(item());
		},
		leaveWork: () => ok(null),
		queueChoices: () => Promise.resolve(lost),
		workCommand: (body: AnnotationCommand) => Promise.resolve(answer(body))
	} as unknown as LabelloApi;
	const store = new MemoryDrafts();
	const work = new WorkCoordinator(api, {
		origin: 'http://labello.test',
		channel: () => undefined,
		scheduler: { after: () => () => undefined },
		drafts: () => store
	});
	work.follow(selection, 'reviewer');
	work.start(selection);
	await vi.waitFor(() => {
		expect(work.draft?.protection).toBe('ready');
		expect(work.draft?.recovery).toBe('done');
	});
	const seen = (): DisplayedItem => {
		if (work.view.kind !== 'claimed') throw new Error('nothing is displayed');
		const { imageId, assignmentId } = work.view.item;
		return { selection, imageId, assignmentId, baseline: baselineOf(work.view.item) };
	};
	const confirmation = () => (work.view.kind === 'claimed' ? work.view.confirmation.kind : 'gone');
	const intents = () => sent.map((body) => body.intent.kind);
	return { work, server, sent, answers, store, seen, confirmation, intents };
}

describe('a decision is made on what is displayed', () => {
	it('refuses a decision on another version than the current one', async () => {
		const { work, sent, seen } = await open();
		work.confirm({ ...seen(), baseline: 'drawn earlier' });
		await new Promise((done) => setTimeout(done, 20));
		expect(sent).toEqual([]);
	});

	it('does not approve originals that changed after they were drawn', async () => {
		const { work, server, seen, confirmation, intents } = await open();
		// The comment's save moves the revision, so approving reads the item again.
		work.edit(seen(), proposal(0.3));
		await work.settle();
		work.edit(seen(), { kind: 'review', changes: [], comment: null });
		await work.settle();
		const drawn = seen();
		server.editor = editor(0.5, 2);
		work.confirm(drawn);
		await vi.waitFor(() => expect(confirmation()).toBe('conflict'));
		expect(intents()).not.toContain('approveUnchanged');
		// The current originals are on screen now, and are what a new approval is about.
		expect(seen().baseline).not.toBe(drawn.baseline);
		work.reload(seen());
		await vi.waitFor(() => expect(confirmation()).toBe('idle'));
		work.confirm(seen());
		await vi.waitFor(() => expect(intents()).toContain('approveUnchanged'));
	});

	it('does not approve again after a refusal when a suppressed box changed', async () => {
		const suppressed = (x: number): AnnotationEditor => ({
			...editor(),
			suppressed: [
				{
					annotation: { annotationId: 'hidden', classId: 'pixel', geometry: box(x), version: 1 },
					retainedAnnotationId: 'robot'
				}
			]
		});
		const { work, server, answers, seen, confirmation, intents } = await open(
			'review',
			suppressed(0.2)
		);
		const drawn = seen();
		answers.push(() => {
			server.editor = suppressed(0.6);
			return recordedConflict();
		});
		work.confirm(drawn);
		await vi.waitFor(() => expect(confirmation()).toBe('conflict'));
		expect(intents()).toEqual(['approveUnchanged']);
		// The box as it is now is on screen, and is what the next approval is about.
		expect(work.view).toMatchObject({ item: { editor: server.editor } });
		expect(seen().baseline).not.toBe(drawn.baseline);
	});

	it('approves again after a refusal that only moved the revision and lease', async () => {
		const { work, server, answers, seen, intents } = await open();
		answers.push(() => {
			const now = editor();
			server.editor = {
				...now,
				history: { previous: !now.history.previous, forward: now.history.forward },
				review: { ...now.review!, targetToken: 'moved' }
			};
			return recordedConflict();
		});
		work.confirm(seen());
		await vi.waitFor(() => expect(intents()).toEqual(['approveUnchanged', 'approveUnchanged']));
	});

	it('moves unsaved corrections onto the versions now displayed', async () => {
		const { work, server, sent, answers, seen } = await open();
		const conflict = recordedConflict();
		answers.push(() => conflict);
		server.editor = editor(0.5, 2);
		work.edit(seen(), proposal(0.3));
		await work.settle();
		work.confirm(seen());
		await vi.waitFor(() => expect(sent.at(-1)?.intent.kind).toBe('submitCorrection'));
		expect(sent.at(-1)?.intent).toMatchObject({ changes: [change(0.3, 2)] });
	});

	it('ties a device record to the originals and dispositions it was drawn on', () => {
		const item = (value: AnnotationEditor): WorkspaceItem => ({
			...claimed,
			source: null,
			variant: 'overview',
			editor: value
		});
		const base = (value: AnnotationEditor) => {
			const found = itemContent(item(value), 'review')!;
			return baseFingerprint(null, found.version, found.server);
		};
		const excluded = editor();
		excluded.review!.dispositions = [
			{
				objectGroupId: 'group',
				version: 2,
				status: { kind: 'excluded', reason: 'other', note: 'x' }
			} as never
		];
		const bases = [editor(), editor(0.1, 2), editor(0.5), excluded].map(base);
		expect(new Set(bases).size).toBe(4);
		expect(base(editor())).toBe(bases[0]);
	});
});

function recordedConflict(): ApiResult<never> {
	return {
		ok: false,
		failure: {
			kind: 'rejected',
			status: 409,
			envelope: { code: 'conflict', message: 'changed', requestId: 'r' } as never
		}
	};
}

describe('skipping keeps a reviewer’s proposal (REV-18)', () => {
	it('saves the latest proposal and comment before it releases the item', async () => {
		const { work, sent, seen, intents } = await open();
		work.edit(seen(), proposal(0.2));
		work.edit(seen(), proposal(0.3));
		work.decide(seen(), { kind: 'skip' });
		await vi.waitFor(() => expect(work.view.kind).toBe('empty'));
		expect(intents()).toEqual(['saveReviewDraft', 'skip']);
		expect(sent[0]?.intent).toMatchObject({ changes: [change(0.3)], comment: 'Include the arm.' });
	});

	it.each([
		['the save’s answer is lost', lost],
		['the save fails', { ok: false, failure: { kind: 'unexpected', status: 418 } } as const]
	])('keeps the item and its device record when %s', async (_, answer) => {
		const { work, answers, seen, confirmation, intents, store } = await open();
		answers.push(() => answer);
		work.edit(seen(), proposal(0.3));
		work.decide(seen(), { kind: 'skip' });
		await vi.waitFor(() => expect(confirmation()).toBe('unsaved'));
		expect(intents()).toEqual(['saveReviewDraft']);
		expect(work.draft?.local).toEqual(proposal(0.3));
		expect(store.records.size).toBe(1);
		// Trying again saves it, then skips.
		work.decide(seen(), { kind: 'skip' });
		await vi.waitFor(() => expect(work.view.kind).toBe('empty'));
		expect(intents()).toEqual(['saveReviewDraft', 'saveReviewDraft', 'skip']);
	});

	it('sends the edits behind an unanswered save before it leaves', async () => {
		const { work, sent, answers, seen } = await open();
		answers.push(() => lost);
		work.edit(seen(), proposal(0.2));
		await work.settle();
		work.edit(seen(), proposal(0.4));
		work.follow(undefined, 'reviewer');
		await vi.waitFor(() => expect(sent).toHaveLength(3));
		expect(sent[1]).toEqual(sent[0]);
		expect(sent[2]?.intent).toMatchObject({ changes: [change(0.4)] });
	});
});

describe('a lost answer leaves one command', () => {
	it.each([
		['no response', lost],
		['a proxy’s error page', { ok: false, failure: { kind: 'unexpected', status: 502 } } as const]
	])('after %s, only Retry resends the decision', async (_, answer) => {
		const { work, sent, answers, seen, confirmation, intents } = await open();
		answers.push(() => answer);
		work.confirm(seen());
		await vi.waitFor(() => expect(confirmation()).toBe('unreachable'));
		expect(work.view).toMatchObject({ confirmation: { decided: 'approveUnchanged' } });
		work.decide(seen(), { kind: 'skip' });
		work.decide(seen(), { kind: 'previous' });
		work.confirm(seen());
		await new Promise((done) => setTimeout(done, 20));
		expect(intents()).toEqual(['approveUnchanged']);
		work.retryDecision(seen());
		await vi.waitFor(() => expect(sent).toHaveLength(2));
		expect(sent[1]).toEqual(sent[0]);
	});
});

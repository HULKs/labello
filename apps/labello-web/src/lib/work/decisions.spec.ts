import { describe, expect, it, vi } from 'vitest';
import type { ApiResult, LabelloApi } from '#lib/api/client.js';
import type {
	AnnotationCommand,
	AnnotationCommandOutcome,
	AnnotationEditor,
	ReviewChange,
	WorkspaceItem
} from '#lib/api/contract.js';
import { decodeWorkspaceItem } from '#lib/api/decode.js';
import { rapidDiscovery } from './discoveries.js';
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
const committed = ({ operationId }: AnnotationCommand): ApiResult<AnnotationCommandOutcome> => ({
	ok: true,
	value: { outcome: 'committed', receipt: { operationId, eventId: 'saved' } }
});

async function open(
	kind: 'annotation' | 'review' = 'review',
	shown = editor(),
	store = new MemoryDrafts(),
	owner = 'reviewer',
	generation = claimed.generation,
	source: WorkspaceItem['source'] = null,
	prepareNext = false
) {
	const selection: WorkflowSelection = {
		datasetId: 'ds',
		taskId: claimed.taskId,
		kind,
		variant: source ? 'objects' : 'overview'
	};
	const server = { editor: shown, revision: 1, done: false };
	const item = (): WorkspaceItem => ({
		...claimed,
		source,
		generation,
		variant: source ? 'objects' : 'overview',
		writable: true,
		revision: `r${server.revision}`,
		editor: server.editor
	});
	const next = prepareNext ? { ...item(), assignmentId: 'next', imageId: 'another' } : undefined;
	const sent: AnnotationCommand[] = [];
	const answers: ((body: AnnotationCommand) => ApiResult<AnnotationCommandOutcome> | undefined)[] =
		[];
	const displays: ApiResult<WorkspaceItem>[] = [];
	const ok = (value: unknown) => Promise.resolve({ ok: true, value });
	const answer = (body: AnnotationCommand) => {
		sent.push(body);
		const prepared = answers.shift()?.(body);
		if (prepared) return prepared;
		if (body.intent.kind === 'skip') server.done = true;
		return committed(body);
	};
	const api = {
		openWorkspace: () => ok({ workspaceToken: 'tab' }),
		acquireWork: ({ prefetch }: { prefetch?: boolean }) =>
			ok(
				server.done
					? { outcome: 'empty' }
					: { outcome: 'claimed', item: prefetch && next ? next : item() }
			),
		displayWork: () => {
			const forced = displays.shift();
			if (forced) return Promise.resolve(forced);
			server.revision += 1;
			return ok(item());
		},
		leaveWork: () => ok(null),
		queueChoices: () => Promise.resolve(lost),
		workCommand: (body: AnnotationCommand) => Promise.resolve(answer(body))
	} as unknown as LabelloApi;
	const work = new WorkCoordinator(api, {
		origin: 'http://labello.test',
		channel: () => undefined,
		scheduler: { after: () => () => undefined },
		drafts: () => store
	});
	work.follow(selection, owner);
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
	return { work, server, sent, answers, displays, store, seen, confirmation, intents, next };
}

describe.each(['prepared next item', 'empty queue'])('review announcement with %s', (advance) => {
	it.each([
		['objects', 'approveUnchanged', 'Approved.'],
		['objects', 'submitCorrection', 'Correction submitted.'],
		['overview', 'approveUnchanged', 'Approved.'],
		['overview', 'submitCorrection', 'Correction submitted.']
	] as const)(
		'reports %s %s independently of the follow-up pass',
		async (pass, decision, status) => {
			const source =
				pass === 'objects' ? { kind: 'annotation' as const, annotationId: 'robot' } : null;
			const { work, server, answers, seen, intents, next } = await open(
				'review',
				editor(),
				undefined,
				undefined,
				undefined,
				source,
				advance === 'prepared next item'
			);
			if (next) await vi.waitFor(() => expect(work.upcoming).toContain(next.imageId));
			if (decision === 'submitCorrection') work.edit(seen(), proposal(0.3));
			answers.push(({ operationId }) => {
				server.done = true;
				return {
					ok: true,
					value: {
						outcome: 'reviewed',
						receipt: { operationId, eventId: 'done' },
						requiredNextPass: pass === 'objects' ? 'overview' : null,
						displayedNext: next
					}
				};
			});
			work.confirm(seen());
			await vi.waitFor(() =>
				expect(work.view).toMatchObject(
					next ? { kind: 'claimed', item: { imageId: next.imageId } } : { kind: 'empty' }
				)
			);
			expect(intents()).toEqual([decision]);
			expect(work.status).toBe(status);
		}
	);
});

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

	it('clears the failed Skip warning once Retry saves the current proposal without skipping', async () => {
		const { work, answers, seen, confirmation, intents } = await open();
		answers.push(() => ({ ok: false, failure: { kind: 'unexpected', status: 422 } }));
		work.edit(seen(), proposal(0.3));
		work.decide(seen(), { kind: 'skip' });
		await vi.waitFor(() => expect(confirmation()).toBe('unsaved'));
		work.retrySave(seen());
		await work.settle();
		expect(intents()).toEqual(['saveReviewDraft', 'saveReviewDraft']);
		expect(work.draft?.server).toEqual(proposal(0.3));
		expect(confirmation()).toBe('idle');
	});

	it('keeps the warning when a retry confirms only an older proposal', async () => {
		const { work, answers, seen, confirmation, sent } = await open();
		answers.push(() => lost);
		work.edit(seen(), proposal(0.2));
		work.decide(seen(), { kind: 'skip' });
		await vi.waitFor(() => expect(confirmation()).toBe('unsaved'));
		work.edit(seen(), proposal(0.4));
		answers.push(committed, () => ({ ok: false, failure: { kind: 'unexpected', status: 422 } }));
		work.retrySave(seen());
		await work.settle();
		expect(sent[1]).toEqual(sent[0]);
		expect(work.draft?.server).toEqual(proposal(0.2));
		expect(work.draft?.local).toEqual(proposal(0.4));
		expect(confirmation()).toBe('unsaved');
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
	it.each(['reviewed', 'confirmed', 'committed', 'navigated'] as const)(
		'keeps the original command and edit after an unrelated %s receipt',
		async (result) => {
			const review = result !== 'confirmed';
			const { work, store, seen, answers, sent, confirmation } = await open(
				review ? 'review' : 'annotation'
			);
			if (result === 'confirmed' || result === 'reviewed') {
				work.edit(
					seen(),
					review
						? proposal(0.35)
						: {
								kind: 'overview',
								changes: [
									{ kind: 'edit', annotationId: 'robot', expectedVersion: 1, geometry: box(0.35) }
								]
							}
				);
				await vi.waitFor(() => expect(store.records.size).toBe(1));
			}
			const held = [...store.records.values()];
			answers.push((body) => {
				const receipt = { operationId: 'different', eventId: 'other' };
				switch (result) {
					case 'reviewed':
						return { ok: true, value: { outcome: result, receipt, requiredNextPass: null } };
					case 'confirmed':
						return { ok: true, value: { outcome: result, receipt, next: { outcome: 'empty' } } };
					case 'committed':
						return { ok: true, value: { outcome: result, receipt } };
					case 'navigated':
						return { ok: true, value: { outcome: result, receipt, target: body.target } };
				}
			});
			if (result === 'committed') work.decide(seen(), { kind: 'skip' });
			else if (result === 'navigated') work.decide(seen(), { kind: 'previous' });
			else work.confirm(seen());
			await vi.waitFor(() => expect(confirmation()).toBe('unreachable'));
			expect([...store.records.values()]).toEqual(held);
			expect(sent).toHaveLength(1);
			answers.push(() => lost);
			work.retryDecision(seen());
			await vi.waitFor(() => expect(sent).toHaveLength(2));
			expect(sent[1]).toEqual(sent[0]);
			expect([...store.records.values()]).toEqual(held);
		}
	);

	it('requires the receipt and kind of the requested decision', async () => {
		const { work, seen, answers, sent, confirmation } = await open();
		answers.push(committed);
		work.confirm(seen());
		await vi.waitFor(() => expect(confirmation()).toBe('unreachable'));
		expect(sent[0]?.intent.kind).toBe('approveUnchanged');
	});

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

describe('displayed conversion discoveries', () => {
	function overview(): AnnotationEditor {
		return {
			...editor(),
			kindId: 'skeleton',
			review: null,
			annotations: [],
			classIds: ['pixel'],
			capabilities: ['createDiscovery', 'editDiscovery', 'removeDiscovery', 'confirm'],
			template: {
				revision: 'original',
				keypoints: ['tip'],
				required: ['tip'],
				edges: [],
				allowAbsent: false,
				allowHidden: true
			},
			conversion: { guides: [], discoveries: [], companionReviews: [], overviewConfirmed: false }
		};
	}
	const add = (id: string, x: number) => ({
		kind: 'add' as const,
		annotationId: id,
		classId: 'pixel',
		geometry: {
			kind: 'pose' as const,
			templateRevision: 'original',
			slots: [{ state: 'positioned' as const, x, y: 0.5 }]
		}
	});
	const current = add('prior', 0.2),
		next = add('next', 0.7);
	const both = { kind: 'overview' as const, changes: [current, next] };

	it.each([true, false])(
		'keeps the saved pose visible during slow device cleanup (already queued %s)',
		async (queued) => {
			const { work, store, seen, answers, server, confirmation } = await open(
				'annotation',
				overview()
			);
			work.edit(seen(), { kind: 'overview', changes: queued ? [current, next] : [current] });
			answers.push(({ operationId }) => {
				// A redisplay is a new projection, never a mutation of the old one.
				server.editor = structuredClone(server.editor);
				server.editor.annotations.push({
					annotationId: 'saved',
					classId: 'pixel',
					geometry: current.geometry,
					version: 1
				});
				server.editor.conversion!.discoveries.push({
					annotationId: 'saved',
					version: 1,
					companion: 'derived'
				});
				store.hold();
				return {
					ok: true,
					value: {
						outcome: 'committed',
						discoveryId: 'saved',
						receipt: { operationId, eventId: 'saved' }
					}
				};
			});
			work.decide(seen(), {
				kind: 'saveDiscovery',
				localId: 'prior',
				next: queued ? 'next' : undefined
			});
			await vi.waitFor(() =>
				expect(work.draft?.local).toEqual({ kind: 'overview', changes: queued ? [next] : [] })
			);
			try {
				expect(confirmation()).toBe('sending');
				expect(work.view).toMatchObject({
					kind: 'claimed',
					item: { editor: { annotations: [{ annotationId: 'saved' }] } }
				});
				if (!queued) work.queuePlacement(seen(), next);
			} finally {
				store.release();
			}
			await vi.waitFor(() => expect(confirmation()).toBe('idle'));
			await work.settle();
			expect(work.draft?.local).toEqual({ kind: 'overview', changes: [next] });
			expect(store.get([...store.records.keys()][0]!)?.discoveryAttempt).toEqual({ next: 'next' });
			expect(work.status).toContain('Your next placement');
		}
	);

	it('resumes on the next fresh hit if a press spanned the preceding save', async () => {
		const { work } = await open('annotation', overview());
		if (work.view.kind !== 'claimed') throw new Error('Expected the Overview lease');
		const item = work.view.item;
		const resumed = { kind: 'overview' as const, changes: [...both.changes, add('third', 0.9)] };
		expect(rapidDiscovery(item, both, resumed)).toEqual({ saving: 'prior', next: 'next' });
		expect(rapidDiscovery(item, both, both)).toBeUndefined();
	});

	it('drains a burst in order across a lost receipt and leaves the last placement editable', async () => {
		const { work, server, sent, seen, answers, confirmation, store } = await open(
			'annotation',
			overview()
		);
		const points = [
			current,
			next,
			...Array.from({ length: 6 }, (_, index) => add('extra-' + index, index / 10))
		];
		work.edit(seen(), both);
		answers.push(() => lost);
		work.decide(seen(), { kind: 'saveDiscovery', localId: 'prior', next: 'next' });
		const old = seen();
		work.queuePlacement({ ...old, assignmentId: 'another' }, add('foreign', 0.9));
		work.queuePlacement({ ...old, baseline: 'obsolete' }, add('stale', 0.9));
		work.queuePlacement(old, next);
		for (const point of points.slice(2)) work.queuePlacement(old, point);
		await vi.waitFor(() => expect(confirmation()).toBe('unreachable'));
		expect(store.get([...store.records.keys()][0]!)?.payload).toMatchObject({ changes: points });
		work.queuePlacement(old, add('lost', 0.9));
		work.confirm(old);
		expect(sent).toHaveLength(1);
		for (const [index, point] of points.slice(0, -1).entries()) {
			answers.push(({ operationId }) => {
				const id = 'discovery-' + index;
				server.editor.annotations.push({
					annotationId: id,
					classId: 'pixel',
					version: 1,
					geometry: point.geometry
				});
				server.editor.conversion!.discoveries.push({
					annotationId: id,
					version: 1,
					companion: 'derived'
				});
				return {
					ok: true,
					value: { outcome: 'committed', discoveryId: id, receipt: { operationId, eventId: id } }
				};
			});
		}
		work.retryDecision(old);
		await vi.waitFor(() => expect(confirmation()).toBe('idle'));
		expect(sent[1]).toEqual(sent[0]);
		expect(sent.slice(1).map((body) => body.intent)).toEqual(
			points.slice(0, -1).map((point) => ({ kind: 'createDiscovery', geometry: point.geometry }))
		);
		expect(work.draft?.local).toEqual({ kind: 'overview', changes: [points.at(-1)] });
		expect(store.get([...store.records.keys()][0]!)?.discoveryAttempt).toEqual({ next: 'extra-5' });
	});

	it('retries the same receipt and leaves the second click editable without submitting the image', async () => {
		const { work, server, sent, seen, answers, confirmation, store } = await open(
			'annotation',
			overview()
		);
		work.edit(seen(), both);
		answers.push(() => lost);
		work.decide(seen(), { kind: 'saveDiscovery', localId: 'prior', next: 'next' });
		await vi.waitFor(() => expect(confirmation()).toBe('unreachable'));
		const body = sent[0]!;
		expect(body.intent).toEqual({ kind: 'createDiscovery', geometry: current.geometry });
		expect(store.get([...store.records.keys()][0]!)?.discoveryAttempt).toEqual({
			saving: 'prior',
			next: 'next',
			operationId: body.operationId
		});
		work.edit(seen(), { kind: 'overview', changes: [] });
		work.confirm(seen());
		answers.push(() => {
			server.editor.annotations.push({
				annotationId: 'saved',
				classId: 'pixel',
				version: 1,
				geometry: current.geometry
			});
			server.editor.conversion!.discoveries.push({
				annotationId: 'saved',
				version: 1,
				companion: 'derived'
			});
			return {
				ok: true,
				value: {
					outcome: 'committed',
					discoveryId: 'saved',
					receipt: { operationId: body.operationId, eventId: 'saved' }
				}
			};
		});
		work.retryDecision(seen());
		await vi.waitFor(() => expect(confirmation()).toBe('idle'));
		expect(sent).toEqual([body, body]);
		expect(work.draft?.local).toEqual({ kind: 'overview', changes: [next] });
		expect(server.editor.conversion?.overviewConfirmed).toBe(false);
		await work.settle();
		work.follow(undefined, undefined);
		const resumed = await open('annotation', server.editor, store, 'reviewer', '2');
		const retained = resumed.work.stranded[0]!;
		expect(retained.geometry).toEqual({ kind: 'overview', changes: [next] });
		expect(resumed.work.strandedText()).toBe('Intended next placement · Point 1 at 70.0%, 50.0%');
		expect(resumed.work.recoverablePlacement(resumed.seen(), retained, 'prior')).toBeUndefined();
		resumed.work.restoreDiscovery(resumed.seen(), retained.id, 'next');
		expect(resumed.work.draft?.local).toMatchObject({
			kind: 'overview',
			changes: [{ kind: 'add', geometry: next.geometry }]
		});
		expect(resumed.sent).toEqual([]);
		expect(server.editor.conversion?.discoveries).toHaveLength(1);
	});

	it('re-reads a saved discovery after a failed redisplay without sending the write again', async () => {
		const { work, seen, sent, answers, displays, confirmation, server } = await open(
			'annotation',
			overview()
		);
		work.edit(seen(), both);
		displays.push(lost);
		answers.push((body) => ({
			ok: true,
			value: {
				outcome: 'committed',
				discoveryId: 'settled',
				receipt: { operationId: body.operationId, eventId: 'saved' }
			}
		}));
		work.decide(seen(), { kind: 'saveDiscovery', localId: 'prior', next: 'next' });
		await vi.waitFor(() => expect(confirmation()).toBe('refreshDiscovery'));
		work.retryDecision(seen());
		work.edit(seen(), { kind: 'overview', changes: [] });
		work.refreshDiscovery(seen());
		await vi.waitFor(() => expect(confirmation()).toBe('refreshDiscovery'));
		expect(sent).toHaveLength(1);
		server.editor.conversion!.discoveries.push({
			annotationId: 'settled',
			version: 1,
			companion: 'derived'
		});
		work.refreshDiscovery(seen());
		await vi.waitFor(() => expect(confirmation()).toBe('idle'));
		expect(sent).toHaveLength(1);
		expect(work.draft?.local).toEqual({ kind: 'overview', changes: [next] });
	});

	it('confirms deletion only for the exact pending companion on the Objects lease', async () => {
		const projection = editor();
		projection.review = null;
		projection.companionGuides = [
			{
				boxAnnotationId: 'robot',
				boxVersion: 1,
				skeletonAnnotationId: 'pose',
				skeletonVersion: 2,
				keypoints: [{ name: 'tip', slot: { state: 'positioned', x: 0.2, y: 0.3 } }],
				edges: []
			}
		];
		const { work, seen, sent, answers, confirmation } = await open(
			'annotation',
			projection,
			new MemoryDrafts(),
			'one',
			'1',
			{ kind: 'annotation', annotationId: 'robot' }
		);
		work.confirm(seen());
		work.decide(seen(), {
			kind: 'deleteCompanionBox',
			annotationId: 'different',
			expectedVersion: 1
		});
		work.decide(seen(), { kind: 'deleteCompanionBox', annotationId: 'robot', expectedVersion: 2 });
		expect(sent).toEqual([]);
		answers.push(() => recordedConflict());
		work.decide(seen(), { kind: 'deleteCompanionBox', annotationId: 'robot', expectedVersion: 1 });
		await vi.waitFor(() => expect(confirmation()).toBe('conflict'));
		expect(sent.map((c) => c.intent)).toEqual([
			{ kind: 'confirm', changes: [{ kind: 'remove', annotationId: 'robot', expectedVersion: 1 }] }
		]);
	});

	it('recovers the intended click on an Overview whose saved annotations exceed a short ID field', async () => {
		const store = new MemoryDrafts();
		const populated = overview();
		for (let index = 0; index < 60; index++) {
			populated.annotations.push({
				annotationId: `existing-${index}`,
				classId: 'pixel',
				version: 1,
				geometry: current.geometry
			});
		}
		const first = await open('annotation', populated, store, 'one', '1');
		first.work.edit(first.seen(), both);
		first.answers.push(() => lost);
		first.work.decide(first.seen(), { kind: 'saveDiscovery', localId: 'prior', next: 'next' });
		await vi.waitFor(() => expect(first.confirmation()).toBe('unreachable'));
		const record = store.get([...store.records.keys()][0]!);
		expect(record!.base.length).toBeGreaterThan(4096);
		first.work.follow(undefined, undefined);
		const restored = await open('annotation', populated, store, 'one', '2');
		expect(restored.work.stranded[0]?.discoveryAttempt?.next).toBe('next');
	});

	it('keeps an edited discovery on its captured pin and refuses a changed version', async () => {
		const saved = overview();
		const pin = saved.template!;
		saved.historicalTemplates = [
			{ ...pin, revision: 'captured', keypoints: ['tip', 'base'], required: ['tip'] }
		];
		const existing = {
			...current.geometry,
			templateRevision: 'captured',
			slots: [...current.geometry.slots, { state: 'occluded' as const, x: 0.6, y: 0.7 }]
		};
		saved.annotations.push({
			annotationId: 'existing',
			classId: 'pixel',
			version: 4,
			geometry: existing
		});
		saved.conversion!.discoveries.push({
			annotationId: 'existing',
			version: 4,
			companion: 'derived'
		});
		const item = decodeWorkspaceItem({
			...claimed,
			editor: saved,
			variant: 'overview',
			source: null
		});
		const { work, seen, sent, answers, confirmation } = await open('annotation', item.editor!);
		const edit = {
			kind: 'edit' as const,
			annotationId: 'existing',
			expectedVersion: 4,
			geometry: existing
		};
		work.edit(seen(), {
			kind: 'overview',
			changes: [{ ...edit, geometry: { ...existing, templateRevision: pin.revision } }]
		});
		work.decide(seen(), { kind: 'saveDiscovery', localId: 'existing' });
		expect(sent).toHaveLength(0);
		work.edit(seen(), { kind: 'overview', changes: [{ ...edit, expectedVersion: 3 }] });
		work.decide(seen(), { kind: 'saveDiscovery', localId: 'existing' });
		expect(sent).toHaveLength(0);
		work.edit(seen(), { kind: 'overview', changes: [edit] });
		answers.push(() => recordedConflict());
		work.decide(seen(), { kind: 'saveDiscovery', localId: 'existing' });
		await vi.waitFor(() => expect(confirmation()).toBe('conflict'));
		expect(sent.map(({ intent }) => intent)).toEqual([
			{ kind: 'editDiscovery', annotationId: 'existing', expectedVersion: 4, geometry: existing }
		]);
	});

	it('keeps the queued click identified when a device write failed before the first send', async () => {
		const { work, seen, sent, answers, confirmation, store } = await open('annotation', overview());
		work.edit(seen(), both);
		await work.settle();
		store.fail('write');
		work.decide(seen(), { kind: 'saveDiscovery', localId: 'prior', next: 'next' });
		await vi.waitFor(() => expect(confirmation()).toBe('discoveryNotSent'));
		expect(sent).toHaveLength(0);
		answers.push(() => lost);
		work.decide(seen(), { kind: 'saveDiscovery', localId: 'prior' });
		await vi.waitFor(() => expect(confirmation()).toBe('unreachable'));
		expect(store.get([...store.records.keys()][0]!)?.discoveryAttempt).toMatchObject({
			saving: 'prior',
			next: 'next'
		});
	});

	it('keeps an account change during the durable write from sending the old discovery', async () => {
		const { work, seen, sent, store } = await open('annotation', overview());
		work.edit(seen(), both);
		await work.settle();
		store.hold();
		const previousWrites = store.calls.filter((call) => call === 'write').length;
		work.decide(seen(), { kind: 'saveDiscovery', localId: 'prior', next: 'next' });
		await vi.waitFor(() =>
			expect(store.calls.filter((call) => call === 'write').length).toBeGreaterThan(previousWrites)
		);
		work.follow(undefined, 'other');
		store.release();
		await work.settle();
		expect(sent.some(({ intent }) => intent.kind === 'createDiscovery')).toBe(false);
	});

	it('requires the current reviewed box and skeleton versions for a replacement', async () => {
		const projection = overview();
		projection.capabilities.push('reconcileCompanion');
		projection.conversion!.discoveries.push({
			annotationId: 'pose',
			version: 2,
			companion: 'independent',
			boxAnnotationId: 'box',
			boxVersion: 7
		});
		const { work, seen, sent, answers, confirmation } = await open('annotation', projection);
		const intent = {
			kind: 'reconcileCompanion' as const,
			annotationId: 'pose',
			expectedSkeletonVersion: 2,
			expectedBoxVersion: 7
		};
		work.decide(seen(), { ...intent, expectedBoxVersion: 6 });
		expect(sent).toEqual([]);
		answers.push(() => recordedConflict());
		work.decide(seen(), intent);
		await vi.waitFor(() => expect(confirmation()).toBe('conflict'));
		expect(sent.map(({ intent }) => intent)).toEqual([intent]);
	});

	it.each([false, true])(
		'offers the next placement explicitly after lost reply and takeover (commit %s)',
		async (committed) => {
			const store = new MemoryDrafts();
			const a = await open('annotation', overview(), store, 'one', '1');
			a.work.edit(a.seen(), both);
			a.answers.push(() => lost);
			a.work.decide(a.seen(), { kind: 'saveDiscovery', localId: 'prior', next: 'next' });
			a.work.queuePlacement(a.seen(), add('third', 0.9));
			await vi.waitFor(() => expect(a.confirmation()).toBe('unreachable'));
			a.work.follow(undefined, undefined);
			const after = overview();
			if (committed) {
				after.annotations.push({
					annotationId: 'durable',
					classId: 'pixel',
					version: 1,
					geometry: current.geometry
				});
				after.conversion!.discoveries.push({
					annotationId: 'durable',
					version: 1,
					companion: 'derived'
				});
			}
			const other = await open('annotation', after, store, 'another-account', '2');
			expect(other.work.stranded).toHaveLength(0);
			const b = await open('annotation', after, store, 'one', '2');
			expect(b.work.draft?.local).toEqual({ kind: 'overview', changes: [] });
			const earlier = b.work.stranded[0]!;
			expect(earlier.discoveryAttempt).toMatchObject({ saving: 'prior', next: 'next' });
			expect(b.work.strandedText()).toContain('Intended next placement · Point 1 at 70.0%, 50.0%');
			expect(b.work.strandedText()).toContain('Intended next placement · Point 1 at 90.0%, 50.0%');
			expect(b.work.recoverablePlacement(b.seen(), earlier, 'third')).toEqual(add('third', 0.9));
			b.work.restoreDiscovery({ ...b.seen(), baseline: 'retired' }, earlier.id, 'next');
			expect(b.work.draft?.local).toEqual({ kind: 'overview', changes: [] });
			b.work.restoreDiscovery(b.seen(), earlier.id, 'next');
			expect(b.work.draft?.local).toMatchObject({
				kind: 'overview',
				changes: [{ kind: 'add', geometry: next.geometry }]
			});
			expect(b.sent).toEqual([]);
		}
	);
});

import { describe, expect, it, vi } from 'vitest';
import type { LabelloApi } from '#lib/api/client.js';
import type {
	AcquireWorkspaceItem,
	AnnotationCommand,
	QueueBoundary,
	WorkspaceItem
} from '#lib/api/contract.js';
import { recordedWork } from '#lib/dev/fixtures.js';
import { MemoryDrafts } from '#lib/test/memory-drafts.js';
import { baselineOf } from './content.js';
import { WorkCoordinator, type DisplayedItem, type LeaseChannel } from './coordinator.svelte.js';

// The items reserved ahead (finding 7, ASN-12) and the queue choices at a
// boundary (finding 8, A1), against a server that keeps `size` reservations.

const claimed = recordedWork.claimed.item;
const objects = { datasetId: 'ds', taskId: claimed.taskId };

async function open(
	options: {
		size?: number;
		forward?: boolean;
		pose?: boolean;
		loseStay?: boolean;
		holdStay?: () => Promise<void>;
		displayed?: boolean;
		overview?: 'annotation' | 'review';
		promote?: number;
		delay?: { item: number; until: Promise<void> };
	} = {}
) {
	const selection = {
		...objects,
		kind: options.overview,
		variant: options.overview ? ('overview' as const) : ('objects' as const)
	};
	const log: string[] = [];
	const prefetches: AcquireWorkspaceItem[] = [];
	const boundaries: QueueBoundary[] = [];
	/** Holds the answers to prefetches; `lose` fails the next one. */
	const gate = { open: Promise.resolve(), lose: false };
	let receive: Parameters<LeaseChannel['listen']>[0];
	const moved = new Set<number>();
	function takeover(index: number, replacement = false) {
		moved.add(index);
		receive({
			type: 'leaseTaken',
			origin: 'http://labello.test',
			userId: 'annotator',
			previousAssignmentId: 'assignment-' + index,
			assignmentId: replacement ? 'replacement-' + index : 'assignment-' + index,
			generation: '2'
		});
	}
	let at = 0;
	const pending = Array.from({ length: options.size ?? 2 }, (_, index) => index + 1);
	let next = pending.length + 1;
	const item = (index: number): WorkspaceItem => ({
		...claimed,
		variant: selection.variant,
		source: options.overview ? null : claimed.source,
		assignmentId: `assignment-${index}`,
		imageId: `image-${index}`,
		writable: true,
		editor: {
			...claimed.editor!,
			...(options.overview === 'review' && {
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
			}),
			...(options.pose && {
				template: {
					revision: 't',
					keypoints: ['head'],
					required: [],
					edges: [],
					allowHidden: true,
					allowAbsent: true
				}
			}),
			history: { previous: false, forward: options.forward ?? false }
		}
	});
	const ok = (value: unknown) => Promise.resolve({ ok: true, value });
	const api = {
		openWorkspace: () => ok({ workspaceToken: 'tab' }),
		acquireWork: async (body: AcquireWorkspaceItem) => {
			if (!body.prefetch)
				return ok({
					outcome: 'claimed',
					item: moved.has(at) ? { ...item(at), generation: '2', writable: false } : item(at)
				});
			prefetches.push(body);
			await gate.open;
			if (gate.lose) {
				gate.lose = false;
				return { ok: false, failure: { kind: 'unreachable' } };
			}
			const excluded = body.excludedAssignmentIds ?? [];
			for (const index of pending) {
				if (excluded.includes(`assignment-${index}`)) continue;
				if (index === options.delay?.item) await options.delay.until;
				return ok({ outcome: 'claimed', item: item(index) });
			}
			return ok({ outcome: 'blocked', reason: 'reservationLimit' });
		},
		displayWork: (target: { item: { assignmentId: string } }) => {
			log.push(`display ${target.item.assignmentId}`);
			return ok(item(at));
		},
		releaseWork: (
			target: { generation: string; item: { assignmentId: string } },
			options: { keepalive?: boolean }
		) => {
			log.push(`release ${target.item.assignmentId}${options.keepalive ? ' keepalive' : ''}`);
			return ok(null);
		},
		leaveWork: (body: { followedSuggestion?: boolean }) => {
			log.push(body.followedSuggestion ? 'followed' : 'leave');
			return ok(null);
		},
		queueChoices: (body: QueueBoundary) => {
			log.push(body.stayHere ? 'stay' : 'choices');
			boundaries.push(body);
			if (body.stayHere && options.holdStay)
				return options
					.holdStay()
					.then(() => ok({ workflows: [], exhausted: false, continueWithOtherWorkflows: false }));
			if (body.stayHere && options.loseStay)
				return Promise.resolve({ ok: false, failure: { kind: 'unreachable' } });
			if (options.displayed) return new Promise(() => {});
			return ok({ workflows: [], exhausted: false, continueWithOtherWorkflows: false });
		},
		workCommand: (body: AnnotationCommand) => {
			if (body.intent.kind === 'saveDraft')
				return ok({
					outcome: 'committed',
					receipt: { operationId: body.operationId, eventId: 'saved' }
				});
			if (options.displayed) log.push('next ' + body.nextReservation?.assignmentId);
			at = !at && options.promote ? options.promote : pending[0]!;
			const index = pending.indexOf(at);
			if (index !== -1) {
				pending.splice(index, 1);
				pending.push(next++);
			}
			const receipt = { operationId: body.operationId, eventId: 'done' };
			return gate.open.then(() =>
				options.overview === 'review'
					? ok({ outcome: 'reviewed', receipt, displayedNext: item(at), requiredNextPass: null })
					: ok({
							outcome: 'confirmed',
							receipt,
							displayed: options.displayed,
							next: { outcome: 'claimed', item: item(at) }
						})
			);
		}
	} as unknown as LabelloApi;
	const drafts = new MemoryDrafts();
	const work = new WorkCoordinator(api, {
		origin: 'http://labello.test',
		channel: () => ({
			post: () => {},
			listen: (cb) => {
				receive = cb;
			}
		}),
		scheduler: { after: () => () => undefined },
		drafts: () => drafts
	});
	const ready = (index: number) =>
		vi.waitFor(() => {
			expect(work.view).toMatchObject({ displayed: true, item: { imageId: `image-${index}` } });
			expect(work.draft?.recovery).toBe('done');
		});
	const seen = (): DisplayedItem => {
		if (work.view.kind !== 'claimed') throw new Error('nothing is displayed');
		const { imageId, assignmentId } = work.view.item;
		return { selection, imageId, assignmentId, baseline: baselineOf(work.view.item) };
	};
	work.follow(selection, 'annotator');
	work.start(selection);
	await ready(0);
	return { work, log, gate, prefetches, boundaries, ready, seen, drafts, takeover };
}

describe('suggestion responses', () => {
	it.each([true, false])(
		'records only a deliberate switch to the proposed destination (%s)',
		async (accepted) => {
			const { work, log } = await open();
			const next = { ...objects, taskId: 'other' };
			work.start(next, accepted);
			work.follow(next, 'annotator');
			await vi.waitFor(() => expect(log).toContain(accepted ? 'followed' : 'leave'));
			expect(log).not.toContain(accepted ? 'leave' : 'followed');
		}
	);
	it('does not count a switch abandoned on navigation away', async () => {
		const { work, log } = await open();
		work.start({ ...objects, taskId: 'other' }, true);
		work.follow(undefined, 'annotator');
		await vi.waitFor(() => expect(log).toContain('leave'));
		expect(log).not.toContain('followed');
	});
});

describe('items reserved ahead', () => {
	it('opens a server-displayed reservation without waiting for ranking or displaying twice', async () => {
		const { work, log, ready, seen } = await open({ displayed: true });
		work.confirm(seen());
		await ready(1);
		expect(log).toEqual(['display assignment-0', 'next assignment-1', 'choices']);
		expect(work.upcoming).toEqual(['image-2', 'image-3']);
	});

	it.each(['annotation', 'review'] as const)(
		'opens a newly terminal %s Overview ahead of five reservations and keeps their order',
		async (overview) => {
			const { work, log, ready, seen, prefetches, drafts } = await open({
				displayed: true,
				overview,
				promote: 7,
				size: 5
			});
			const ahead = ['image-1', 'image-2', 'image-3', 'image-4', 'image-5'];
			expect(work.upcoming).toEqual(ahead);
			const recovery = vi.spyOn(drafts, 'others');
			work.confirm(seen());
			await ready(7);
			expect(log).toEqual(['display assignment-0', 'next assignment-1', 'choices']);
			expect(recovery.mock.calls.map(([slot]) => slot.target.imageId)).toEqual([
				'image-1',
				'image-7'
			]);
			expect(work.upcoming).toEqual(ahead);
			expect(prefetches.at(-1)?.excludedAssignmentIds).toEqual(
				[7, 1, 2, 3, 4, 5].map((i) => `assignment-${i}`)
			);
			work.confirm(seen());
			await ready(1);
			expect(work.upcoming).toEqual([...ahead.slice(1), 'image-6']);
		}
	);

	it.each([1, 4, 7])(
		'reconciles an in-flight handoff after another tab takes item %i',
		async (promote) => {
			const { work, log, gate, seen, takeover } = await open({
				displayed: true,
				overview: 'annotation',
				promote,
				size: 5
			});
			let answer = () => {};
			gate.open = new Promise((resolve) => (answer = resolve));
			work.confirm(seen());
			await vi.waitFor(() => expect(log).toContain('next assignment-1'));
			takeover(promote);
			answer();
			await vi.waitFor(() =>
				expect(work.view).toMatchObject({
					kind: 'readOnly',
					item: { imageId: 'image-' + promote, writable: false, generation: '2' }
				})
			);
			expect(work.upcoming).not.toContain('image-' + promote);
			expect(work.draft).toBeUndefined();
		}
	);

	it.each([false, true])(
		'ignores a delayed prefetch after a takeover (replacement = %s)',
		async (replacement) => {
			let answer = () => {};
			const until = new Promise<void>((resolve) => (answer = resolve));
			const { work, takeover, prefetches } = await open({ delay: { item: 2, until } });
			expect(prefetches).toHaveLength(2);
			takeover(2, replacement);
			answer();
			await until;
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(work.upcoming).toEqual(['image-1']);
			expect(prefetches).toHaveLength(2);
		}
	);

	it('does not requeue a promoted Overview when its prefetch reply arrives two decisions late', async () => {
		let answer = () => {};
		const until = new Promise<void>((resolve) => (answer = resolve));
		const { work, ready, seen, prefetches } = await open({
			displayed: true,
			overview: 'annotation',
			promote: 5,
			size: 5,
			delay: { item: 5, until }
		});
		expect(prefetches).toHaveLength(5);
		expect(work.upcoming).toHaveLength(4);
		work.confirm(seen());
		await ready(5);
		work.confirm(seen());
		await ready(1);
		answer();
		await vi.waitFor(() =>
			expect(work.upcoming).toEqual(['image-2', 'image-3', 'image-4', 'image-6', 'image-7'])
		);
	});

	it('releases only unseen reservations when the page hides during a reordered Overview display', async () => {
		const { work, log, ready, seen, gate } = await open({
			displayed: true,
			overview: 'annotation',
			promote: 4,
			size: 5
		});
		let answer = () => {};
		gate.open = new Promise((resolve) => (answer = resolve));
		work.confirm(seen());
		await vi.waitFor(() => expect(log).toContain('next assignment-1'));
		work.pageHidden();
		expect(work.upcoming).toEqual([]);
		answer();
		await ready(4);
		expect(log.filter((entry) => entry.startsWith('release'))).toEqual(
			[1, 2, 3, 5].map((i) => `release assignment-${i} keepalive`)
		);
		await work.pageRestored();
		expect(work.upcoming).toEqual(['image-1', 'image-2', 'image-3', 'image-5', 'image-6']);
	});

	it('keeps recovery blocking when the early and normal draft scans fail', async () => {
		const { work, drafts, gate, seen, log } = await open({ displayed: true });
		let answer = () => {};
		gate.open = new Promise((resolve) => (answer = resolve));
		drafts.fail('others', 'failed', 2);
		work.confirm(seen());
		await vi.waitFor(() => expect(log).toContain('next assignment-1'));
		answer();
		await vi.waitFor(() => expect(work.draft?.recovery).toBe('failed'));
		expect(work.draft?.assignmentId).toBe('assignment-1');
		work.confirm(seen());
		expect(log).not.toContain('next assignment-2');
	});

	it('refreshes an autosaved revision before the next decision', async () => {
		const { work, log, seen, ready, drafts } = await open({ displayed: true });
		const scan = vi.spyOn(drafts, 'others');
		work.edit(seen(), { kind: 'box', x: 0.2, y: 0.2, width: 0.4, height: 0.4 });
		expect(await work.saveBarrier()).toEqual({ ok: true });
		expect(log).toEqual(['display assignment-0', 'display assignment-0']);
		const scans = () =>
			scan.mock.calls.filter(([slot]) => slot.target.assignmentId === 'assignment-0');
		expect(scans()).toHaveLength(1);
		log.length = 0;
		work.confirm(seen());
		await ready(1);
		expect(log).toEqual(['next assignment-1', 'choices']);
		expect(scans()).toHaveLength(1);
	});

	it.each(['annotation', 'review'] as const)(
		'resizes %s reservations without changing the displayed draft',
		async (overview) => {
			const { work, log, seen } = await open({ overview });
			const current = seen();
			const draft = work.draft;
			await work.resizeQueue({ ...current.selection, datasetId: 'other' }, 1);
			expect(work.upcoming).toEqual(['image-1', 'image-2']);
			await work.resizeQueue(current.selection, 1);
			expect(work.upcoming).toEqual(['image-1']);
			expect(log).toEqual(['display assignment-0', 'release assignment-2']);
			await work.resizeQueue(current.selection, 2);
			await vi.waitFor(() => expect(work.upcoming).toEqual(['image-1', 'image-2']));
			expect(seen()).toEqual(current);
			expect(work.draft).toBe(draft);
		}
	);

	it.each(['annotation', 'review'] as const)(
		'waits for the promoted %s Overview before trimming surplus reservations',
		async (overview) => {
			const { work, gate, log, seen, ready } = await open({
				overview,
				displayed: true,
				size: 3,
				promote: 3
			});
			let answer = () => {};
			gate.open = new Promise((resolve) => (answer = resolve));
			const current = seen();
			work.confirm(current);
			await vi.waitFor(() => expect(log).toContain('next assignment-1'));
			await work.resizeQueue(current.selection, 1);
			expect(log.some((line) => line.startsWith('release'))).toBe(false);
			answer();
			await ready(3);
			expect(log.filter((line) => line.startsWith('release'))).toEqual(['release assignment-2']);
			expect(work.upcoming).toEqual(['image-1']);
		}
	);

	it.each(['annotation', 'review'] as const)(
		'accounts for the late %s reservation when promotion fills a smaller queue',
		async (overview) => {
			let answer = () => {};
			const until = new Promise<void>((resolve) => (answer = resolve));
			const { work, log, seen, ready } = await open({
				overview,
				displayed: true,
				size: 3,
				delay: { item: 3, until }
			});
			expect(work.upcoming).toEqual(['image-1', 'image-2']);
			work.confirm(seen());
			await ready(1);
			const current = seen();
			await work.resizeQueue(current.selection, 1);
			answer();
			await vi.waitFor(() =>
				expect(log.filter((line) => line.startsWith('release'))).toEqual(['release assignment-3'])
			);
			expect(work.upcoming).toEqual(['image-2']);
			expect(seen()).toEqual(current);
			work.pageHidden();
			expect(log.at(-1)).toBe('release assignment-2 keepalive');
		}
	);

	it('returns a surplus reservation that arrives after the queue shrinks', async () => {
		let answer = () => {};
		const until = new Promise<void>((resolve) => (answer = resolve));
		const { work, log, seen } = await open({ delay: { item: 2, until } });
		await work.resizeQueue(seen().selection, 1);
		answer();
		await vi.waitFor(() => expect(log).toContain('release assignment-2'));
		expect(work.upcoming).toEqual(['image-1']);
	});

	it('fills the queue the server allows, and displays each item anew', async () => {
		const { work, log, prefetches, ready, seen } = await open();
		await vi.waitFor(() => expect(work.upcoming).toEqual(['image-1', 'image-2']));
		expect(prefetches.map((body) => body.excludedAssignmentIds)).toEqual([
			['assignment-0'],
			['assignment-0', 'assignment-1'],
			['assignment-0', 'assignment-1', 'assignment-2']
		]);
		// A reservation is never the item on screen, and never decides anything.
		expect(work.view).toMatchObject({ item: { imageId: 'image-0' } });
		work.confirm(seen());
		await ready(1);
		expect(log.filter((entry) => entry.startsWith('display'))).toEqual([
			'display assignment-0',
			'display assignment-1'
		]);
		await vi.waitFor(() => expect(work.upcoming).toEqual(['image-2', 'image-3']));
	});

	it('releases them by leaving, and stops asking', async () => {
		const { work, log, prefetches } = await open();
		await vi.waitFor(() => expect(work.upcoming).toHaveLength(2));
		const asked = prefetches.length;
		work.follow(undefined, 'annotator');
		expect(work.upcoming).toEqual([]);
		await vi.waitFor(() => expect(log).toContain('leave'));
		expect(prefetches).toHaveLength(asked);
	});

	it('opens a displayed forward Review visit without a reservation or a fresh acquisition', async () => {
		const { work, log, prefetches, seen, ready, drafts } = await open({
			forward: true,
			overview: 'review',
			displayed: true
		});
		const recovery = vi.spyOn(drafts, 'others');
		work.confirm(seen());
		await ready(1);
		expect(log).toEqual(['display assignment-0', 'next undefined', 'choices']);
		expect(recovery.mock.calls.map(([slot]) => slot.target.imageId)).toEqual(['image-1']);
		expect(prefetches).toEqual([]);
	});

	it('reserves nothing while going forward through history', async () => {
		const { work, prefetches } = await open({ forward: true });
		expect(prefetches).toEqual([]);
		expect(work.upcoming).toEqual([]);
	});
});

describe('items reserved ahead when the page goes away', () => {
	it('does not release the next display while its confirmation is in flight', async () => {
		const { work, gate, log, seen, ready } = await open({ displayed: true });
		let answer = () => {};
		gate.open = new Promise((resolve) => (answer = resolve));
		work.confirm(seen());
		await vi.waitFor(() => expect(log).toContain('next assignment-1'));
		work.pageHidden();
		expect(log.filter((entry) => entry.startsWith('release'))).toEqual([
			'release assignment-2 keepalive'
		]);
		answer();
		await ready(1);
	});

	it('releases them alone, and fills the queue again when the page comes back', async () => {
		const { work, log, prefetches } = await open();
		await vi.waitFor(() => expect(prefetches).toHaveLength(3));
		work.pageHidden();
		expect(log.slice(-2)).toEqual([
			'release assignment-1 keepalive',
			'release assignment-2 keepalive'
		]);
		expect(log).not.toContain('leave');
		expect(work.upcoming).toEqual([]);
		expect(work.view).toMatchObject({ displayed: true, item: { imageId: 'image-0' } });
		await work.pageRestored();
		expect(work.upcoming).toEqual(['image-1', 'image-2']);
		expect(prefetches[3]?.excludedAssignmentIds).toEqual(['assignment-0']);
	});

	it('releases one that is answered after the page went', async () => {
		const { work, log, gate, prefetches } = await open();
		await vi.waitFor(() => expect(prefetches).toHaveLength(3));
		work.pageHidden();
		let answer = () => {};
		gate.open = new Promise((done) => (answer = done));
		const restored = work.pageRestored();
		await vi.waitFor(() => expect(prefetches).toHaveLength(4));
		log.length = 0;
		work.pageHidden();
		answer();
		await restored;
		expect(log).toEqual(['release assignment-1 keepalive']);
		expect(work.upcoming).toEqual([]);
	});

	it('asks again when the page came back while a refusal was on its way', async () => {
		const { work, gate, prefetches } = await open();
		await vi.waitFor(() => expect(prefetches).toHaveLength(3));
		let answer = () => {};
		gate.open = new Promise((done) => (answer = done));
		work.pageHidden();
		const first = work.pageRestored();
		await vi.waitFor(() => expect(prefetches).toHaveLength(4));
		work.pageHidden();
		await work.pageRestored();
		gate.lose = true;
		answer();
		await first;
		expect(work.upcoming).toEqual(['image-1', 'image-2']);
	});
});

describe('queue choices at a boundary', () => {
	it('reserves subsequent poses under distinct leases', async () => {
		const { work, prefetches } = await open({ pose: true });
		await vi.waitFor(() => expect(prefetches).toHaveLength(3));
		expect(work.upcoming).toEqual(['image-1', 'image-2']);
	});

	it('asks before the next item is displayed, which closes the boundary for the server', async () => {
		const { work, log, ready, seen } = await open();
		work.confirm(seen());
		await ready(1);
		expect(log).toEqual(['display assignment-0', 'choices', 'display assignment-1']);
		// The workspace reads that answer instead of asking again.
		await work.queueChoices(objects);
		expect(log.filter((entry) => entry === 'choices')).toHaveLength(1);
	});

	it.each([true, false])(
		'only carries an unanswered Stay here to the next boundary (lost = %s)',
		async (loseStay) => {
			const { work, log, ready, seen, boundaries } = await open({ loseStay });
			work.confirm(seen());
			await ready(1);
			await work.queueChoices(objects, { suggestionId: 'original' });
			work.confirm(seen());
			await ready(2);
			work.confirm(seen());
			await ready(3);
			expect(log.filter((entry) => !entry.startsWith('display'))).toEqual([
				'choices',
				'stay',
				'choices',
				'choices'
			]);
			expect(boundaries.map((b) => b.dismissedSuggestionId)).toEqual([
				undefined,
				'original',
				loseStay ? 'original' : undefined,
				undefined
			]);
		}
	);

	it('retries a pending Stay by ID without hiding a newer suggestion', async () => {
		let acknowledge = () => {};
		const holdStay = new Promise<void>((done) => (acknowledge = done));
		let finish = () => {};
		const holdLatest = new Promise<void>((done) => (finish = done));
		const holds = [holdStay, holdLatest];
		const { work, ready, seen, boundaries } = await open({ holdStay: () => holds.shift()! });
		work.confirm(seen());
		await ready(1);
		const first = work.queueChoices(objects, { suggestionId: 'first' });
		work.confirm(seen());
		await ready(2);
		expect(boundaries.at(-1)).toMatchObject({ stayHere: false, dismissedSuggestionId: 'first' });
		const latest = work.queueChoices(objects, { suggestionId: 'second' });
		acknowledge();
		await first;
		work.confirm(seen());
		await ready(3);
		expect(boundaries.at(-1)?.dismissedSuggestionId).toBe('second');
		finish();
		await latest;
	});

	it('does not reuse the previous pass’s answer after switching within one workflow', async () => {
		const { work, boundaries, ready, seen } = await open();
		work.confirm(seen());
		await ready(1);
		const overview = { ...objects, variant: 'overview' as const };
		work.start(overview);
		work.follow(overview, 'annotator');
		await ready(1);
		await work.queueChoices(overview);
		expect(boundaries.map(({ selection }) => selection.variant)).toEqual(['objects', 'overview']);
	});
});

describe('Previous in a review pass without work', () => {
	it('offers only the latest target, even while another pass has work, and explains an independence refusal', async () => {
		const selection = {
			datasetId: 'ds',
			taskId: 'ball',
			kind: 'review',
			variant: 'overview'
		} as const;
		const previousReview = { imageId: 'image-1', assignmentId: 'old-lease' };
		const choices = { workflows: [], exhausted: false, continueWithOtherWorkflows: false };
		const read = vi.fn().mockResolvedValue({ ok: true, value: { ...choices, previousReview } });
		const previous = vi.fn().mockResolvedValue({
			ok: true,
			value: { outcome: 'blocked', reason: 'independentReviewerRequired' }
		});
		const api = {
			openWorkspace: () => Promise.resolve({ ok: true, value: { workspaceToken: 'tab' } }),
			acquireWork: () => Promise.resolve({ ok: true, value: { outcome: 'empty' } }),
			queueChoices: read,
			previousReview: previous
		} as unknown as LabelloApi;
		const work = new WorkCoordinator(api, {
			origin: 'http://labello.test',
			channel: () => undefined
		});
		work.follow(selection, 'reviewer');
		work.start(selection);
		await vi.waitFor(() => expect(work.view.kind).toBe('empty'));
		await work.queueChoices(selection);
		expect(work.canReopenReview).toBe(true);
		read.mockResolvedValueOnce({ ok: true, value: choices });
		await work.queueChoices(selection, {});
		expect(work.canReopenReview).toBe(false);
		work.previous(selection);
		await work.queueChoices(selection);
		expect(previous).not.toHaveBeenCalled();
		work.previous(selection);
		work.previous(selection);
		await vi.waitFor(() => expect(work.view.kind).toBe('previousFailed'));
		expect(previous).toHaveBeenCalledTimes(1);
		expect(previous.mock.calls[0]?.[0]).toMatchObject({
			selection: { ...selection, workspaceToken: 'tab' },
			previousReview
		});
		if (work.view.kind !== 'previousFailed') throw new Error('Expected review refusal');
		expect(work.view.message).toMatch(/another reviewer/i);
		expect(work.view).not.toHaveProperty('retry');
	});
});

describe('Previous receipt recovery', () => {
	it.each([503, 429, 401, 403])(
		'retains the original operation after an unanswered reopen and retry status %s',
		async (status) => {
			const selection = {
				datasetId: 'ds',
				taskId: 'ball',
				kind: 'review',
				variant: 'overview'
			} as const;
			const previous = vi
				.fn()
				.mockResolvedValueOnce({ ok: false, failure: { kind: 'unreachable' } })
				.mockResolvedValueOnce({
					ok: false,
					failure: {
						kind: 'rejected',
						status,
						envelope: { code: 'busy', message: 'Busy', requestId: 'retry-probe', fieldErrors: [] }
					}
				})
				.mockResolvedValueOnce({
					ok: true,
					value: { outcome: 'blocked', reason: 'historyBoundary' }
				});
			const api = {
				openWorkspace: () => Promise.resolve({ ok: true, value: { workspaceToken: 'tab' } }),
				acquireWork: () => Promise.resolve({ ok: true, value: { outcome: 'empty' } }),
				queueChoices: () =>
					Promise.resolve({
						ok: true,
						value: {
							workflows: [],
							exhausted: true,
							continueWithOtherWorkflows: false,
							previousReview: { imageId: 'image-1', assignmentId: 'old-lease' }
						}
					}),
				previousReview: previous
			} as unknown as LabelloApi;
			const work = new WorkCoordinator(api, {
				origin: 'http://labello.test',
				channel: () => undefined
			});
			work.follow(selection, 'reviewer');
			work.start(selection);
			await vi.waitFor(() => expect(work.view.kind).toBe('empty'));
			await work.queueChoices(selection);
			for (let attempt = 0; attempt < 2; attempt++) {
				work.previous(selection);
				await vi.waitFor(() => expect(work.view.kind).toBe('previousFailed'));
				expect(work.canReopenReview).toBe(true);
			}
			work.previous(selection);
			await vi.waitFor(() => expect(previous).toHaveBeenCalledTimes(3));
			expect(previous.mock.calls[1]?.[0]).toEqual(previous.mock.calls[0]?.[0]);
			expect(previous.mock.calls[2]?.[0]).toEqual(previous.mock.calls[0]?.[0]);
			await vi.waitFor(() => expect(work.canReopenReview).toBe(false));
		}
	);
});

import { describe, expect, it, vi } from 'vitest';
import type { LabelloApi } from '#lib/api/client.js';
import type { AcquireWorkspaceItem, QueueBoundary, WorkspaceItem } from '#lib/api/contract.js';
import { recordedWork } from '#lib/dev/fixtures.js';
import { MemoryDrafts } from '#lib/test/memory-drafts.js';
import { baselineOf } from './content.js';
import { WorkCoordinator, type DisplayedItem } from './coordinator.svelte.js';

// The items reserved ahead (finding 7, ASN-12) and the queue choices at a
// boundary (finding 8, A1), against a server that keeps `size` reservations.

const claimed = recordedWork.claimed.item;
const selection = { datasetId: 'ds', taskId: claimed.taskId };

async function open(
	options: { size?: number; forward?: boolean; pose?: boolean; displayed?: boolean } = {}
) {
	const log: string[] = [];
	const prefetches: AcquireWorkspaceItem[] = [];
	const boundaries: QueueBoundary[] = [];
	/** Holds the answers to prefetches; `lose` fails the next one. */
	const gate = { open: Promise.resolve(), lose: false };
	let at = 0;
	const item = (index: number): WorkspaceItem => ({
		...claimed,
		assignmentId: `assignment-${index}`,
		imageId: `image-${index}`,
		writable: true,
		editor: {
			...claimed.editor!,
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
			if (!body.prefetch) return ok({ outcome: 'claimed', item: item(at) });
			prefetches.push(body);
			await gate.open;
			if (gate.lose) {
				gate.lose = false;
				return { ok: false, failure: { kind: 'unreachable' } };
			}
			const excluded = body.excludedAssignmentIds ?? [];
			for (let next = at; next <= at + (options.size ?? 2); next += 1)
				if (!excluded.includes(`assignment-${next}`))
					return ok({ outcome: 'claimed', item: item(next) });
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
		leaveWork: () => {
			log.push('leave');
			return ok(null);
		},
		queueChoices: (body: QueueBoundary) => {
			log.push(body.stayHere ? 'stay' : 'choices');
			if (options.displayed) return new Promise(() => {});
			boundaries.push(body);
			return ok({ workflows: [], exhausted: false, continueWithOtherWorkflows: false });
		},
		workCommand: (body: {
			intent: { kind: string };
			nextReservation?: { assignmentId: string };
		}) => {
			if (body.intent.kind === 'saveDraft') return ok({ outcome: 'committed' });
			if (options.displayed) log.push('next ' + body.nextReservation?.assignmentId);
			at += 1;
			return gate.open.then(() =>
				ok({
					outcome: 'confirmed',
					displayed: options.displayed,
					next: { outcome: 'claimed', item: item(at) }
				})
			);
		}
	} as unknown as LabelloApi;
	const drafts = new MemoryDrafts();
	const work = new WorkCoordinator(api, {
		origin: 'http://labello.test',
		channel: () => undefined,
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
	return { work, log, gate, prefetches, boundaries, ready, seen, drafts };
}

describe('items reserved ahead', () => {
	it('opens a server-displayed reservation without waiting for ranking or displaying twice', async () => {
		const { work, log, ready, seen } = await open({ displayed: true });
		work.confirm(seen());
		await ready(1);
		expect(log).toEqual(['display assignment-0', 'next assignment-1', 'choices']);
		expect(work.upcoming).toEqual(['image-2', 'image-3']);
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
		await work.queueChoices(selection);
		expect(log.filter((entry) => entry === 'choices')).toHaveLength(1);
	});

	it('carries Stay here to the next boundary, once', async () => {
		const { work, log, ready, seen } = await open();
		work.confirm(seen());
		await ready(1);
		await work.queueChoices(selection, true);
		work.confirm(seen());
		await ready(2);
		work.confirm(seen());
		await ready(3);
		expect(log.filter((entry) => !entry.startsWith('display'))).toEqual([
			'choices',
			'stay',
			'stay',
			'choices'
		]);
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
		await work.queueChoices(selection, true);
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

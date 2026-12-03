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

async function open(options: { size?: number; forward?: boolean; pose?: boolean } = {}) {
	const log: string[] = [];
	const prefetches: AcquireWorkspaceItem[] = [];
	const boundaries: QueueBoundary[] = [];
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
		acquireWork: (body: AcquireWorkspaceItem) => {
			if (!body.prefetch) return ok({ outcome: 'claimed', item: item(at) });
			prefetches.push(body);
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
		leaveWork: () => {
			log.push('leave');
			return ok(null);
		},
		queueChoices: (body: QueueBoundary) => {
			log.push(body.stayHere ? 'stay' : 'choices');
			boundaries.push(body);
			return ok({ workflows: [], exhausted: false, continueWithOtherWorkflows: false });
		},
		workCommand: () => {
			at += 1;
			return ok({ outcome: 'confirmed', next: { outcome: 'claimed', item: item(at) } });
		}
	} as unknown as LabelloApi;
	const work = new WorkCoordinator(api, {
		origin: 'http://labello.test',
		channel: () => undefined,
		scheduler: { after: () => () => undefined },
		drafts: () => new MemoryDrafts()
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
	return { work, log, prefetches, boundaries, ready, seen };
}

describe('items reserved ahead', () => {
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

describe('queue choices at a boundary', () => {
	it('reserves no second pose, because the server could not save the first', async () => {
		const { work, prefetches } = await open({ pose: true });
		await new Promise((done) => setTimeout(done, 20));
		expect(prefetches).toEqual([]);
		expect(work.upcoming).toEqual([]);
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

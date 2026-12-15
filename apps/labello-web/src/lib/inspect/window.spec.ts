import { describe, expect, it, vi } from 'vitest';
import type { ApiResult } from '#lib/api/client.js';
import type { InspectionPage } from '#lib/api/contract.js';
import { InspectWindow } from './window.svelte.js';

function server(total: number, options: { staleAt?: number; generationFrom?: number } = {}) {
	const calls: (string | null)[] = [];
	let staleServed = false;
	const fetch = (position: number): Promise<ApiResult<InspectionPage>> =>
		Promise.resolve(answer(position ? String(position) : null));
	const answer = (cursor: string | null): ApiResult<InspectionPage> => {
		calls.push(cursor);
		const offset = cursor ? Number(cursor) : 0;
		if (options.staleAt !== undefined && offset === options.staleAt && !staleServed) {
			staleServed = true;
			return {
				ok: false,
				failure: {
					kind: 'rejected',
					status: 409,
					envelope: {
						code: 'staleInspectionCursor',
						message: 'stale',
						fieldErrors: [],
						requestId: 'r'
					}
				}
			};
		}
		const generation =
			options.generationFrom !== undefined && calls.length > options.generationFrom ? 'g2' : 'g1';
		const items = Array.from({ length: Math.min(10, total - offset) }, (_, index) => ({
			imageId: `img-${offset + index}`,
			fileName: `f${offset + index}.png`
		}));
		return {
			ok: true,
			value: {
				generation,
				workflowNames: {},
				total: String(total),
				items,
				nextCursor: offset + 10 < total ? String(offset + 10) : null
			}
		};
	};
	return { fetch, calls };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('inspect result window', () => {
	it('shows geometry and hashes before marks and keeps the same seek and tile', async () => {
		const pending = Promise.withResolvers<ApiResult<InspectionPage>>();
		const base = { generation: 'one', total: '1', workflowNames: {} };
		const tile = { imageId: 'one', fileName: 'one.png' };
		const fetch = vi.fn(
			async (
				_offset: number,
				_seek: string | undefined,
				_signal: AbortSignal,
				layout: boolean
			): Promise<ApiResult<InspectionPage>> =>
				layout
					? {
							ok: true,
							value: {
								...base,
								navigator: { seek: 'token', groups: [], aspectRatios: [1.5] },
								items: [{ ...tile, thumbHash: [1, 2] }]
							}
						}
					: pending.promise
		);
		const win = new InspectWindow(fetch, { layoutFirst: () => true });
		win.reset();
		await settle();
		expect(win.navigator?.aspectRatios).toEqual([1.5]);
		expect(win.tile(0)?.thumbHash).toEqual([1, 2]);
		expect(win.tile(0)?.preview).toBeUndefined();
		expect(fetch).toHaveBeenLastCalledWith(0, 'token', expect.any(AbortSignal), false);
		pending.resolve({
			ok: true,
			value: { ...base, items: [{ ...tile, preview: { count: 0, marks: [] } }] }
		});
		await settle();
		expect(win.tile(0)?.preview?.count).toBe(0);
		expect(win.tile(0)?.thumbHash).toEqual([1, 2]);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('loads the first page and reports the exact total', async () => {
		const { fetch, calls } = server(35);
		const win = new InspectWindow(fetch, { pageSize: 10 });
		win.reset();
		await vi.waitFor(() => expect(win.total).toBe(35));
		expect(win.tile(0)?.imageId).toBe('img-0');
		expect(calls).toEqual([null]);
	});

	it('seeks directly to a deep position and keeps a bounded set of pages', async () => {
		const { fetch, calls } = server(200);
		const win = new InspectWindow(fetch, { pageSize: 10, retainPages: 3 });
		win.reset();
		await vi.waitFor(() => expect(win.total).toBe(200));
		win.ensure(150, 159);
		await vi.waitFor(() => expect(win.tile(150)?.imageId).toBe('img-150'));
		expect(win.pages.size).toBeLessThanOrEqual(3);
		expect(calls).toEqual([null, '150']);
		win.pin(150);
		for (const index of [70, 90, 120, 180]) {
			win.ensure(index, index + 9);
			await vi.waitFor(() => expect(win.tile(index)).toBeDefined());
		}
		expect(win.tile(0)).toBeUndefined();
		expect(win.tile(150)).toBeDefined();
		expect(win.pages.size).toBe(3);
	});

	it('fetches the jump destination before the overscan page above it', async () => {
		const { fetch, calls } = server(100);
		const win = new InspectWindow(fetch, { pageSize: 10 });
		win.reset();
		await vi.waitFor(() => expect(win.total).toBe(100));
		win.ensure(88, 99, 99);
		await vi.waitFor(() => expect(win.tile(88)).toBeDefined());
		expect(calls).toEqual([null, '90', '80']);
	});

	it('reloads an evicted page by rank without walking from the top', async () => {
		const { fetch, calls } = server(100);
		const win = new InspectWindow(fetch, { pageSize: 10, retainPages: 2 });
		win.reset();
		await vi.waitFor(() => expect(win.total).toBe(100));
		win.ensure(60, 69);
		await vi.waitFor(() => expect(win.tile(60)).toBeDefined());
		const before = calls.length;
		win.ensure(30, 39);
		await vi.waitFor(() => expect(win.tile(30)?.imageId).toBe('img-30'));
		expect(calls.slice(before)).toEqual(['30']);
	});

	it('starts again from the top when a cursor goes stale, and says so once', async () => {
		const { fetch } = server(40, { staleAt: 10 });
		const restarted = vi.fn();
		const win = new InspectWindow(fetch, { pageSize: 10, onRestart: restarted });
		win.reset();
		await vi.waitFor(() => expect(win.total).toBe(40));
		win.ensure(10, 19);
		await vi.waitFor(() => expect(restarted).toHaveBeenCalledTimes(1));
		await vi.waitFor(() => expect(win.tile(0)).toBeDefined());
		expect(win.failure).toBeUndefined();
	});

	it('restarts when the index generation changes between pages', async () => {
		const { fetch } = server(40, { generationFrom: 1 });
		const restarted = vi.fn();
		const win = new InspectWindow(fetch, { pageSize: 10, onRestart: restarted });
		win.reset();
		await vi.waitFor(() => expect(win.total).toBe(40));
		win.ensure(10, 19);
		await vi.waitFor(() => expect(restarted).toHaveBeenCalled());
	});

	it('ignores answers to a list that was reset meanwhile', async () => {
		let release: (value: ApiResult<InspectionPage>) => void = () => {};
		const slow = () => new Promise<ApiResult<InspectionPage>>((resolve) => (release = resolve));
		const win = new InspectWindow(slow, { pageSize: 10 });
		win.reset();
		const first = release;
		win.reset();
		first({
			ok: true,
			value: { generation: 'old', workflowNames: {}, total: '5', items: [], nextCursor: null }
		});
		await settle();
		expect(win.total).toBeUndefined();
	});

	it('keeps a failure until retried', async () => {
		let fail = true;
		const win = new InspectWindow(() =>
			Promise.resolve<ApiResult<InspectionPage>>(
				fail
					? { ok: false, failure: { kind: 'unreachable' } }
					: {
							ok: true,
							value: { generation: 'g', workflowNames: {}, total: '0', items: [], nextCursor: null }
						}
			)
		);
		win.reset();
		await vi.waitFor(() => expect(win.failure).toEqual({ kind: 'unreachable' }));
		fail = false;
		win.retry();
		await vi.waitFor(() => expect(win.total).toBe(0));
	});
});

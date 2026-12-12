import { describe, expect, it } from 'vitest';
import { busyRetries, ThumbnailLoader } from './thumbnails.svelte.js';

interface Call {
	url: string;
	signal: AbortSignal;
	resolve: (response: Response) => void;
	reject: (error: unknown) => void;
}

function harness(options: { concurrency?: number; cacheLimit?: number } = {}) {
	const calls: Call[] = [];
	const revoked: string[] = [];
	let made = 0;
	const loader = new ThumbnailLoader({
		...options,
		fetch: (url, { signal }) =>
			new Promise<Response>((resolve, reject) => {
				calls.push({ url, signal, resolve, reject });
				signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
			}),
		createUrl: () => `blob:${(made += 1)}`,
		revokeUrl: (url) => revoked.push(url),
		wait: () => Promise.resolve()
	});
	loader.setScope('alice', 'ds');
	return { loader, calls, revoked };
}

const settle = () => new Promise((done) => setTimeout(done, 0));
const idOf = (call: Call) => call.url.split('/images/')[1]!.split('/')[0]!;
const ok = () => new Response(new Blob(['webp']), { status: 200 });

describe('ThumbnailLoader', () => {
	it('asks for the visible tiles first and never more than its limit at once', async () => {
		const { loader, calls } = harness({ concurrency: 3 });
		loader.want(['a', 'b', 'c', 'd', 'e']);
		expect(calls.map(idOf)).toEqual(['a', 'b', 'c']);
		calls[0]!.resolve(ok());
		await settle();
		expect(calls.map(idOf)).toEqual(['a', 'b', 'c', 'd']);
		expect(loader.inFlight).toBe(3);
		expect(loader.states.get('a')).toEqual({ kind: 'ready', url: 'blob:1' });
		expect(calls[0]!.url).toBe('/api/datasets/ds/images/a/encoded-preview?profile=thumbnail_v1');
	});

	it('aborts what scrolled away and keeps what is ready for scrolling back', async () => {
		const { loader, calls } = harness({ concurrency: 2 });
		loader.want(['a', 'b']);
		calls[0]!.resolve(ok());
		await settle();
		loader.want(['x', 'y']);
		expect(calls[1]!.signal.aborted).toBe(true);
		expect(loader.states.has('b')).toBe(false);
		loader.want(['a']);
		// Ready from memory: no new request for it.
		expect(calls.filter((call) => idOf(call) === 'a')).toHaveLength(1);
		expect(loader.states.get('a')?.kind).toBe('ready');
	});

	it('fetches visible tiles during a fling and retains ready neighbours without fetching new ones', async () => {
		const { loader, calls, revoked } = harness({ concurrency: 2, cacheLimit: 1 });
		loader.want(['a', 'b']);
		calls[0]!.resolve(ok());
		await settle();
		loader.want(['b', 'c'], ['a', 'd']);
		expect(calls[1]!.signal.aborted).toBe(false);
		expect(calls.map(idOf)).toEqual(['a', 'b', 'c']);
		calls[1]!.resolve(ok());
		calls[2]!.resolve(ok());
		await settle();
		expect(loader.cached).toBe(3);
		expect(revoked).toEqual([]);
		expect(calls).toHaveLength(3);
		loader.want(['c', 'd']);
		expect(calls.map(idOf)).toEqual(['a', 'b', 'c', 'd']);
		expect(loader.cached).toBe(1);
	});

	it('holds new thumbnails while the selected image is on its way', async () => {
		const { loader, calls } = harness({ concurrency: 2 });
		const main = loader.foregroundFetch('/api/main', { signal: new AbortController().signal });
		loader.want(['a', 'b']);
		expect(calls.map((call) => call.url)).toEqual(['/api/main']);
		calls[0]!.resolve(ok());
		await main;
		await settle();
		expect(calls.slice(1).map(idOf)).toEqual(['a', 'b']);
	});

	it('retries Busy a bounded number of times, then shows a failed tile', async () => {
		const { loader, calls } = harness({ concurrency: 1 });
		loader.want(['a']);
		for (let attempt = 0; attempt <= busyRetries; attempt += 1) {
			calls[attempt]!.resolve(new Response(null, { status: 409 }));
			await settle();
		}
		expect(calls).toHaveLength(busyRetries + 1);
		expect(loader.states.get('a')).toEqual({ kind: 'failed' });
		// Showing it again after it left tries once more.
		loader.want([]);
		loader.want(['a']);
		expect(calls).toHaveLength(busyRetries + 2);
	});

	it('does not retry other failures or oversized answers', async () => {
		const { loader, calls } = harness({ concurrency: 2 });
		loader.want(['a', 'b']);
		calls[0]!.resolve(new Response(null, { status: 403 }));
		calls[1]!.resolve(
			new Response(new Blob(['x']), { status: 200, headers: { 'content-length': '99999999' } })
		);
		await settle();
		expect(calls).toHaveLength(2);
		expect(loader.states.get('a')).toEqual({ kind: 'failed' });
		expect(loader.states.get('b')).toEqual({ kind: 'failed' });
	});

	it('evicts the oldest tiles no longer shown, down to its limit', async () => {
		const { loader, calls, revoked } = harness({ concurrency: 4, cacheLimit: 2 });
		loader.want(['a', 'b']);
		calls.forEach((call) => call.resolve(ok()));
		await settle();
		loader.want(['c']);
		calls[2]!.resolve(ok());
		await settle();
		expect(loader.cached).toBe(2);
		expect(revoked).toEqual(['blob:1']);
		expect(loader.states.has('a')).toBe(false);
	});

	it('pins a large rendered window and evicts immediately when it shrinks', async () => {
		const { loader, calls, revoked } = harness();
		const ids = Array.from({ length: 243 }, (_, index) => `image-${index}`);
		loader.want([...ids, ids[0]!]);
		for (let offset = 0; offset < ids.length; offset += 3) {
			calls.slice(offset, offset + 3).forEach((call) => call.resolve(ok()));
			await settle();
		}
		expect(loader.cached).toBe(243);
		expect(calls).toHaveLength(243);
		expect(revoked).toHaveLength(0);
		const retained = loader.states.get(ids[242]!);
		loader.want(ids.slice(2));
		expect(loader.cached).toBe(241);
		expect(revoked).toHaveLength(2);
		loader.want([ids[242]!]);
		expect(loader.cached).toBe(240);
		expect(revoked).toHaveLength(3);
		expect(loader.states.get(ids[242]!)).toEqual(retained);
		expect(calls).toHaveLength(243);
		loader.dispose();
		expect(loader.cached).toBe(0);
		expect(new Set(revoked).size).toBe(243);
	});

	it('drops every request and URL when the account or dataset changes', async () => {
		const { loader, calls, revoked } = harness({ concurrency: 2 });
		loader.want(['a', 'b']);
		calls[0]!.resolve(ok());
		await settle();
		loader.setScope('bob', 'ds');
		expect(calls[1]!.signal.aborted).toBe(true);
		expect(revoked).toEqual(['blob:1']);
		expect(loader.states.size).toBe(0);
		loader.want(['a']);
		expect(calls).toHaveLength(3);
		loader.setScope(undefined, 'ds');
		expect(calls[2]!.signal.aborted).toBe(true);
		loader.want(['a']);
		expect(calls).toHaveLength(3);
	});
});

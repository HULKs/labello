import { describe, expect, it } from 'vitest';
import type { SessionEvent } from '#lib/api/contract.js';
import type { BroadcastPort } from '#lib/identity/identity.svelte.js';
import {
	SessionStream,
	streamTimings,
	type EventSourceLike,
	type LockManagerLike,
	type RevalidateReason,
	type StreamScheduler
} from './stream.svelte.js';

/** One browser: a shared lock queue and a shared broadcast bus. */
class FakeBrowser {
	#holder: (() => void) | undefined;
	#queue: { signal: AbortSignal; run: () => Promise<void>; done: (v: unknown) => void }[] = [];
	#ports = new Set<FakePort>();
	sources: FakeSource[] = [];
	timers: { at: number; every?: number; run: () => void; cancelled: boolean }[] = [];
	now = 0;

	locks: LockManagerLike = {
		request: (_name, { signal }, run) =>
			new Promise((done, fail) => {
				signal.addEventListener('abort', () => {
					const index = this.#queue.findIndex((entry) => entry.signal === signal);
					if (index >= 0) {
						this.#queue.splice(index, 1);
						fail(new DOMException('aborted', 'AbortError'));
					}
				});
				this.#queue.push({ signal, run, done });
				this.#grant();
			})
	};

	#grant(): void {
		if (this.#holder) return;
		const next = this.#queue.shift();
		if (!next) return;
		let released = false;
		this.#holder = () => {
			if (released) return;
			released = true;
			this.#holder = undefined;
			this.#grant();
		};
		const release = this.#holder;
		void next.run().then(() => {
			next.done(undefined);
			release();
		});
	}

	/** The page holding the lock went away: the browser releases it. */
	crashLeader(): void {
		this.#holder?.();
	}

	port(): BroadcastPort {
		const port = new FakePort(this.#ports);
		this.#ports.add(port);
		return port;
	}

	scheduler: StreamScheduler = {
		after: (ms, run) => this.#timer(ms, run),
		every: (ms, run) => this.#timer(ms, run, ms)
	};

	#timer(ms: number, run: () => void, every?: number) {
		const timer = { at: this.now + ms, every, run, cancelled: false };
		this.timers.push(timer);
		return () => (timer.cancelled = true);
	}

	advance(ms: number): void {
		const end = this.now + ms;
		for (;;) {
			const due = this.timers
				.filter((timer) => !timer.cancelled && timer.at <= end)
				.sort((a, b) => a.at - b.at)[0];
			if (!due) break;
			this.now = due.at;
			if (due.every) due.at += due.every;
			else due.cancelled = true;
			due.run();
		}
		this.now = end;
	}

	env() {
		return {
			locks: this.locks,
			channel: () => this.port(),
			eventSource: (url: string) => {
				const source = new FakeSource(url);
				this.sources.push(source);
				return source;
			},
			scheduler: this.scheduler,
			now: () => this.now
		};
	}
}

class FakePort implements BroadcastPort {
	#listeners = new Set<(event: MessageEvent) => void>();
	constructor(readonly bus: Set<FakePort>) {}
	postMessage(message: unknown): void {
		for (const port of this.bus) {
			if (port === this) continue;
			for (const listener of port.#listeners) listener({ data: message } as MessageEvent);
		}
	}
	addEventListener(_type: 'message', listener: (event: MessageEvent) => void): void {
		this.#listeners.add(listener);
	}
	removeEventListener(_type: 'message', listener: (event: MessageEvent) => void): void {
		this.#listeners.delete(listener);
	}
	close(): void {
		this.bus.delete(this);
	}
}

class FakeSource implements EventSourceLike {
	readyState = 0;
	closed = false;
	onopen: ((event: Event) => void) | null = null;
	onmessage: ((event: MessageEvent<string>) => void) | null = null;
	onerror: ((event: Event) => void) | null = null;
	constructor(readonly url: string) {}
	open(): void {
		this.readyState = 1;
		this.onopen?.(new Event('open'));
	}
	emit(id: string, event: SessionEvent): void {
		this.onmessage?.({ lastEventId: id, data: JSON.stringify(event) } as MessageEvent<string>);
	}
	fail(closed: boolean): void {
		this.readyState = closed ? 2 : 0;
		this.onerror?.(new Event('error'));
	}
	close(): void {
		this.closed = true;
		this.readyState = 2;
	}
}

function tab(browser: FakeBrowser) {
	const seen = { events: [] as SessionEvent[], revalidated: [] as RevalidateReason[], closed: 0 };
	const stream = new SessionStream(browser.env(), {
		event: (event) => seen.events.push(event),
		revalidate: (reason) => seen.revalidated.push(reason),
		closed: () => (seen.closed += 1)
	});
	return { stream, seen };
}

const settle = () => new Promise((done) => setTimeout(done, 0));

describe('the shared session event stream', () => {
	it('opens one connection for all tabs and relays its events', async () => {
		const browser = new FakeBrowser();
		const a = tab(browser);
		const b = tab(browser);
		a.stream.connect('u');
		await settle();
		b.stream.connect('u');
		await settle();
		expect(a.stream.role).toBe('leader');
		expect(b.stream.role).toBe('follower');
		expect(browser.sources).toHaveLength(1);

		const source = browser.sources[0]!;
		source.open();
		expect(b.stream.status).toBe('connected');
		source.emit('i:1', { type: 'resync' });
		source.emit('i:2', { type: 'datasetChanged', datasetId: 'ds' });
		for (const { seen } of [a, b]) {
			expect(seen.revalidated).toEqual(['resync']);
			expect(seen.events).toEqual([{ type: 'datasetChanged', datasetId: 'ds' }]);
		}
	});

	it('fails over to a waiting tab when the leader goes away', async () => {
		const browser = new FakeBrowser();
		const a = tab(browser);
		const b = tab(browser);
		a.stream.connect('u');
		await settle();
		b.stream.connect('u');
		await settle();
		browser.sources[0]!.open();

		a.stream.disconnect();
		await settle();
		expect(browser.sources[0]!.closed).toBe(true);
		expect(b.stream.role).toBe('leader');
		expect(browser.sources).toHaveLength(2);
		browser.sources[1]!.open();
		browser.sources[1]!.emit('i:1', { type: 'resync' });
		expect(b.seen.revalidated).toEqual(['resync']);
		expect(b.stream.status).toBe('connected');
	});

	it('revalidates everything after lost frames or a server restart', async () => {
		const browser = new FakeBrowser();
		const a = tab(browser);
		a.stream.connect('u');
		await settle();
		const source = browser.sources[0]!;
		source.open();
		source.emit('i:1', { type: 'resync' });
		source.emit('i:5', { type: 'heartbeat' });
		source.emit('j:6', { type: 'heartbeat' });
		source.emit('j:6', { type: 'heartbeat' });
		source.emit('j:', { type: 'heartbeat' });
		expect(a.seen.revalidated).toEqual(['resync', 'gap', 'restart', 'gap']);
		expect(a.seen.events).toEqual([]);
	});

	it('polls while the stream is down and stops once it is back', async () => {
		const browser = new FakeBrowser();
		const a = tab(browser);
		a.stream.connect('u');
		await settle();
		const source = browser.sources[0]!;
		source.open();
		source.emit('i:1', { type: 'resync' });
		a.seen.revalidated.length = 0;

		source.fail(false);
		expect(a.stream.status).toBe('reconnecting');
		browser.advance(streamTimings.pollEvery * 2);
		expect(a.seen.revalidated).toEqual(['poll', 'poll']);

		source.open();
		source.emit('i:1', { type: 'resync' });
		a.seen.revalidated.length = 0;
		browser.advance(streamTimings.pollEvery * 2);
		expect(a.seen.revalidated).toEqual([]);
	});

	it('reports a closed stream so the shell rechecks the session, then reopens', async () => {
		const browser = new FakeBrowser();
		const a = tab(browser);
		const b = tab(browser);
		a.stream.connect('u');
		await settle();
		b.stream.connect('u');
		await settle();
		browser.sources[0]!.open();
		browser.sources[0]!.fail(true);
		expect(a.stream.status).toBe('offline');
		expect(b.stream.status).toBe('offline');
		expect(a.seen.closed).toBe(1);
		expect(b.seen.closed).toBe(1);
		browser.advance(streamTimings.reopenAfter[0]);
		expect(browser.sources).toHaveLength(2);
	});

	it('ignores relayed events from another account', async () => {
		const browser = new FakeBrowser();
		const a = tab(browser);
		const b = tab(browser);
		a.stream.connect('alice');
		await settle();
		b.stream.connect('bob');
		await settle();
		browser.sources[0]!.open();
		browser.sources[0]!.emit('i:1', { type: 'resync' });
		browser.sources[0]!.emit('i:2', { type: 'preferencesChanged' });
		expect(b.seen.events).toEqual([]);
		expect(b.seen.revalidated).toEqual([]);
	});

	it('connects alone where the browser has no Web Locks', () => {
		const browser = new FakeBrowser();
		const stream = new SessionStream(
			{ ...browser.env(), locks: undefined },
			{ event() {}, revalidate() {}, closed() {} }
		);
		stream.connect('u');
		expect(stream.role).toBe('solo');
		expect(browser.sources).toHaveLength(1);
		stream.disconnect();
		expect(browser.sources[0]!.closed).toBe(true);
	});

	it('reconnects a leader whose stream fell silent', async () => {
		const browser = new FakeBrowser();
		const a = tab(browser);
		a.stream.connect('u');
		await settle();
		browser.sources[0]!.open();
		browser.advance(streamTimings.staleAfter + streamTimings.staleAfter / 3);
		expect(browser.sources[0]!.closed).toBe(true);
		expect(browser.sources).toHaveLength(2);
	});
});

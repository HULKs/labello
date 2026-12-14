import type { SessionEvent } from '#lib/api/contract.js';
import { decodeSessionEvent } from '#lib/api/decode.js';
import type { BroadcastPort } from '#lib/identity/identity.svelte.js';
import { EventSequence, type Continuity } from './sequence.js';

/**
 * What "Connected" means in the shell (decision 01, AUTH-23): the session
 * event stream is open. Saving and storage state are reported elsewhere.
 */
export type StreamStatus = 'connecting' | 'connected' | 'reconnecting' | 'offline';

/** Which tab holds the one connection for this browser session. */
export type StreamRole = 'stopped' | 'leader' | 'follower' | 'solo';

/** Why every authorized read must be fetched again. */
export type RevalidateReason = 'resync' | 'gap' | 'restart' | 'poll';

export interface StreamHandlers {
	/** An ordinary event, in order. `resync` and lost frames arrive as `revalidate` instead. */
	event(event: SessionEvent): void;
	revalidate(reason: RevalidateReason): void;
	/**
	 * The server closed the stream for good. Logout and session expiry do this,
	 * so the shell asks the server who is signed in.
	 */
	closed(): void;
}

export interface EventSourceLike {
	readonly readyState: number;
	onopen: ((event: Event) => void) | null;
	onmessage: ((event: MessageEvent<string>) => void) | null;
	onerror: ((event: Event) => void) | null;
	close(): void;
}

export interface LockManagerLike {
	request(
		name: string,
		options: { signal: AbortSignal },
		callback: () => Promise<void>
	): Promise<unknown>;
}

export interface StreamScheduler {
	after(ms: number, run: () => void): () => void;
	every(ms: number, run: () => void): () => void;
}

export interface StreamEnvironment {
	/** Web Locks elect one leader per browser; without them each tab connects alone. */
	locks?: LockManagerLike;
	/** Relays the leader's events to the other tabs. */
	channel?: () => BroadcastPort;
	eventSource: (url: string) => EventSourceLike;
	scheduler?: StreamScheduler;
	now?: () => number;
}

export const streamTimings = {
	/** The server sends a heartbeat every 15 s; three missed ones mean the stream is stale. */
	staleAfter: 45_000,
	/** Reads are refetched at this cadence while the stream is down (F7: polling fallback). */
	pollEvery: 20_000,
	/** Reconnect delays after the server closed the stream, capped. */
	reopenAfter: [2_000, 5_000, 10_000, 30_000]
} as const;

const realScheduler: StreamScheduler = {
	after(ms, run) {
		const handle = setTimeout(run, ms);
		return () => clearTimeout(handle);
	},
	every(ms, run) {
		const handle = setInterval(run, ms);
		return () => clearInterval(handle);
	}
};

const lockName = 'labello.session-events';
export const eventsChannelName = 'labello.session-events';
const CLOSED = 2;

/**
 * Messages between tabs. `scope` is the account the sender's stream belongs
 * to: a tab ignores anything from another account, so events never cross an
 * account boundary while tabs disagree during a sign-in or sign-out.
 */
type Relay =
	| { kind: 'event'; scope: string; event: SessionEvent; continuity: Continuity }
	| { kind: 'status'; scope: string; status: StreamStatus }
	| { kind: 'closed'; scope: string }
	| { kind: 'hello'; scope: string };

/**
 * One authenticated event stream per browser session (F7), shared by every
 * tab. The tab that holds the Web Lock is the leader: it opens the only
 * `EventSource` and relays each event, with its continuity, over a
 * BroadcastChannel. When the leader closes, the browser releases the lock,
 * the next waiting tab becomes leader and opens a new connection, and its
 * opening `resync` makes every tab refetch.
 *
 * While the stream is down every tab polls by revalidating its reads.
 */
export class SessionStream {
	status = $state<StreamStatus>('connecting');
	role = $state<StreamRole>('stopped');

	#env: StreamEnvironment;
	#handlers: StreamHandlers;
	#scheduler: StreamScheduler;
	#now: () => number;
	#scope: string | undefined;
	#abort: AbortController | undefined;
	#channel: BroadcastPort | undefined;
	#source: EventSourceLike | undefined;
	#sequence = new EventSequence();
	#releaseLead: (() => void) | undefined;
	#cancelPoll: (() => void) | undefined;
	#cancelWatch: (() => void) | undefined;
	#cancelReopen: (() => void) | undefined;
	#reopenAttempt = 0;
	#lastHeard = 0;
	#onRelay = (message: MessageEvent) => this.#relayed(message.data as Relay);

	constructor(env: StreamEnvironment, handlers: StreamHandlers) {
		this.#env = env;
		this.#handlers = handlers;
		this.#scheduler = env.scheduler ?? realScheduler;
		this.#now = env.now ?? (() => Date.now());
	}

	/** Follow the stream for `scope`, the signed-in account. Restarts on a new account. */
	connect(scope: string): void {
		if (this.#scope === scope && this.role !== 'stopped') return;
		this.disconnect();
		this.#scope = scope;
		const abort = new AbortController();
		this.#abort = abort;
		this.#setStatus('connecting', false);
		this.#poll(true);
		const channel = this.#env.channel?.();
		if (!this.#env.locks || !channel) {
			channel?.close();
			this.role = 'solo';
			this.#open();
			return;
		}
		this.#channel = channel;
		channel.addEventListener('message', this.#onRelay);
		this.role = 'follower';
		this.#heard();
		this.#watch();
		this.#post({ kind: 'hello', scope });
		this.#env.locks
			.request(lockName, { signal: abort.signal }, () => {
				if (abort.signal.aborted) return Promise.resolve();
				this.role = 'leader';
				this.#open();
				return new Promise<void>((release) => (this.#releaseLead = release));
			})
			.catch(() => {
				// Aborted by disconnect(): this tab no longer wants to lead.
			});
	}

	/** Signed out, or the shell is going away. Releases leadership for a sibling. */
	disconnect(): void {
		this.#abort?.abort();
		this.#abort = undefined;
		this.#closeSource();
		this.#cancelReopen?.();
		this.#cancelReopen = undefined;
		this.#cancelPoll?.();
		this.#cancelPoll = undefined;
		this.#cancelWatch?.();
		this.#cancelWatch = undefined;
		this.#releaseLead?.();
		this.#releaseLead = undefined;
		if (this.#channel) {
			this.#channel.removeEventListener('message', this.#onRelay);
			this.#channel.close();
			this.#channel = undefined;
		}
		this.#scope = undefined;
		this.#reopenAttempt = 0;
		this.role = 'stopped';
		this.status = 'connecting';
	}

	// --- leader -----------------------------------------------------------

	#open(): void {
		const scope = this.#scope;
		if (!scope) return;
		this.#closeSource();
		this.#sequence.reset();
		const source = this.#env.eventSource('/api/events');
		this.#source = source;
		source.onopen = () => {
			if (this.#source !== source) return;
			this.#reopenAttempt = 0;
			this.#sequence.reset();
			this.#heard();
			this.#setStatus('connected', true);
		};
		source.onmessage = (message) => {
			if (this.#source !== source) return;
			this.#heard();
			if (this.status !== 'connected') this.#setStatus('connected', true);
			const continuity = this.#sequence.accept(message.lastEventId || undefined);
			if (continuity === 'repeat') return;
			const event = decodeSessionEvent(message.data);
			// A frame the contract does not describe is a lost frame.
			const effective = event ? continuity : 'gap';
			const delivered: SessionEvent = event ?? { type: 'resync' };
			this.#post({ kind: 'event', scope, event: delivered, continuity: effective });
			this.#deliver(delivered, effective);
		};
		source.onerror = () => {
			if (this.#source !== source) return;
			if (source.readyState === CLOSED) {
				// The server refused or ended the stream: often logout or expiry.
				this.#closeSource();
				this.#setStatus('offline', true);
				this.#post({ kind: 'closed', scope });
				this.#handlers.closed();
				this.#reopenLater();
			} else {
				// The browser reconnects by itself and resumes with Last-Event-ID.
				this.#setStatus('reconnecting', true);
			}
		};
		this.#watch();
	}

	#reopenLater(): void {
		const delays = streamTimings.reopenAfter;
		const delay = delays[Math.min(this.#reopenAttempt, delays.length - 1)] ?? 30_000;
		this.#reopenAttempt += 1;
		this.#cancelReopen?.();
		this.#cancelReopen = this.#scheduler.after(delay, () => {
			this.#cancelReopen = undefined;
			if (this.role === 'leader' || this.role === 'solo') this.#open();
		});
	}

	#closeSource(): void {
		if (!this.#source) return;
		const source = this.#source;
		this.#source = undefined;
		source.onopen = source.onmessage = source.onerror = null;
		source.close();
	}

	// --- followers --------------------------------------------------------

	#relayed(message: Relay): void {
		if (!message || message.scope !== this.#scope) return;
		const leading = this.role === 'leader';
		switch (message.kind) {
			case 'hello':
				// A tab joined: tell it how the stream is doing.
				if (leading) this.#post({ kind: 'status', scope: message.scope, status: this.status });
				return;
			case 'status':
				if (leading) return;
				this.#heard();
				this.#setStatus(message.status, false);
				return;
			case 'closed':
				if (leading) return;
				this.#setStatus('offline', false);
				this.#handlers.closed();
				return;
			case 'event':
				if (leading) return;
				this.#heard();
				if (this.status !== 'connected') this.#setStatus('connected', false);
				this.#deliver(message.event, message.continuity);
		}
	}

	// --- shared -----------------------------------------------------------

	#deliver(event: SessionEvent, continuity: Continuity): void {
		if (event.type === 'resync') return this.#handlers.revalidate('resync');
		if (continuity === 'gap' || continuity === 'start') return this.#handlers.revalidate('gap');
		if (continuity === 'restart') return this.#handlers.revalidate('restart');
		this.#handlers.event(event);
	}

	#setStatus(status: StreamStatus, broadcast: boolean): void {
		this.status = status;
		if (broadcast && this.#scope && this.role === 'leader') {
			this.#post({ kind: 'status', scope: this.#scope, status });
		}
		this.#poll(status !== 'connected');
	}

	/** Poll while the stream is down; stop as soon as it is back. */
	#poll(down: boolean): void {
		if (!down) {
			this.#cancelPoll?.();
			this.#cancelPoll = undefined;
			return;
		}
		this.#cancelPoll ??= this.#scheduler.every(streamTimings.pollEvery, () =>
			this.#handlers.revalidate('poll')
		);
	}

	#heard(): void {
		this.#lastHeard = this.#now();
	}

	/**
	 * Heartbeats arrive every 15 s. A silent stream is treated as down: the
	 * leader reconnects, a follower polls until the leader is heard again.
	 */
	#watch(): void {
		this.#cancelWatch?.();
		this.#cancelWatch = this.#scheduler.every(streamTimings.staleAfter / 3, () => {
			if (this.#now() - this.#lastHeard < streamTimings.staleAfter) return;
			this.#heard();
			if (this.role === 'leader' || this.role === 'solo') {
				this.#setStatus('reconnecting', true);
				this.#open();
			} else if (this.status === 'connected' || this.status === 'connecting') {
				this.#setStatus('reconnecting', false);
			}
		});
	}

	#post(message: Relay): void {
		this.#channel?.postMessage(message);
	}
}

/** The browser's own implementations, where they exist. */
export function browserStreamEnvironment(): StreamEnvironment {
	const locks =
		typeof navigator !== 'undefined' && 'locks' in navigator
			? (navigator.locks as unknown as LockManagerLike)
			: undefined;
	return {
		locks,
		channel:
			typeof BroadcastChannel === 'undefined'
				? undefined
				: () => new BroadcastChannel(eventsChannelName),
		eventSource: (url) => new EventSource(url)
	};
}

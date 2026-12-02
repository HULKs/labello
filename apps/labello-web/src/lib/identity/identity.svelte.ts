import type { QueryClient } from '@tanstack/svelte-query';
import { queryKeys } from '#lib/query.js';
import { sessionOwner, type Session } from './session.js';

/**
 * The seam to browser draft storage (package 29). Drafts are keyed by the
 * account that wrote them and are never deleted because the tab's account
 * changed: a draft written by A waits for A, even while B is signed in.
 */
export interface DraftOwnership {
	/** The tab's account changed. Implementations must only re-key their view, never delete. */
	ownerChanged(previous: string | undefined, next: string | undefined): void;
}

/** Until draft storage lands there is nothing to re-key, and nothing is deleted. */
export const keepDrafts: DraftOwnership = { ownerChanged() {} };

/** A minimal BroadcastChannel, so tests can pass an in-memory bus. */
export interface BroadcastPort {
	postMessage(message: unknown): void;
	addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
	removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
	close(): void;
}

export const sessionChannelName = 'labello.session';

/** Carries no identity or token: siblings only learn that they must ask the server. */
const sessionChanged = { type: 'sessionChanged' } as const;

export type AccountChange =
	| { kind: 'signedIn'; next: string }
	| { kind: 'signedOut'; previous: string; expired: boolean }
	| { kind: 'switched'; previous: string; next: string };

/** What the shell tells the user after an account change it did not cause in this tab. */
export type AccountNotice =
	| { kind: 'expired' }
	| { kind: 'signedOutElsewhere' }
	| { kind: 'switched'; previousName: string; nextName: string };

export interface IdentityOptions {
	channel?: BroadcastPort;
	drafts?: DraftOwnership;
	/** Runs after the previous account's cache is purged, before anything renders as the next one. */
	onChange?: (change: AccountChange) => void;
	/**
	 * Per-tab storage (sessionStorage) that survives the GitHub sign-in round
	 * trip, so the returning tab can announce the sign-in it started.
	 */
	storage?: TabStorage;
}

export interface TabStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

/** Set when this tab leaves for GitHub sign-in; read by the shell the tab returns to. */
const signInMarker = 'labello.session.signInStarted';

/**
 * Owns the tab's account boundary. Every session answer passes through
 * `observe`; when the account changes, the previous account's queries are
 * cancelled and removed before the next account's screens can read them, and
 * the draft seam is told so drafts stay with their owner.
 *
 * Changes this tab causes (sign in, sign out) are announced to sibling tabs.
 * Every announcement a sibling receives starts a new session epoch. The
 * sibling becomes `uncertain` at once: the shell hides every account read,
 * suspends work, and cancels and drops every account-scoped query. Only a
 * `GET /me` request *started* in the current epoch (see `read`) can end the
 * uncertainty; an answer to a request started earlier is discarded however
 * late it arrives, and the server is asked again. A failing read keeps the
 * tab uncertain; it never falls back to the account it showed before.
 */
export class Identity {
	/** The account this tab's caches belong to. */
	owner = $state<string | undefined>();
	notice = $state<AccountNotice | undefined>();
	/** Another tab changed the session and the server has not yet said who is signed in. */
	uncertain = $state(false);
	/** Incremented by every session-change announcement this tab receives. */
	#epoch = 0;
	/** The epoch each session answer's request started in (see `read`, `stamp`). */
	#epochs = new WeakMap<Session, number>();

	#queryClient: QueryClient;
	#channel: BroadcastPort | undefined;
	#drafts: DraftOwnership;
	#onChange: IdentityOptions['onChange'];
	#storage: TabStorage | undefined;
	#observed = false;
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- display names for notices, never rendered directly
	#names = new Map<string, string>();
	/** Set while this tab itself signs in or out, so it shows no notice for its own change. */
	#expected = false;
	#listener = (event: MessageEvent) => {
		if ((event.data as { type?: unknown } | null)?.type === sessionChanged.type) this.suspend();
	};

	constructor(queryClient: QueryClient, options: IdentityOptions = {}) {
		this.#queryClient = queryClient;
		this.#channel = options.channel;
		this.#drafts = options.drafts ?? keepDrafts;
		this.#onChange = options.onChange;
		this.#storage = options.storage;
		this.#channel?.addEventListener('message', this.#listener);
		// The epoch is stamped on the answer object. Structural sharing would
		// hand back the previous, older-stamped object for an equal answer.
		queryClient.setQueryDefaults(queryKeys.session, { structuralSharing: false });
	}

	/** The current session epoch. */
	get epoch(): number {
		return this.#epoch;
	}

	/**
	 * Run a `GET /me` read, stamping its answer with the epoch the request
	 * started in. Every session read goes through here.
	 */
	async read(request: () => Promise<Session>): Promise<Session> {
		const epoch = this.#epoch;
		const session = await request();
		return this.#stampAt({ ...session }, epoch);
	}

	/**
	 * Stamp an answer this tab learned now, outside `read` (its own sign-in or
	 * sign-out), with the current epoch.
	 */
	stamp(session: Session): Session {
		return this.#stampAt({ ...session }, this.#epoch);
	}

	/**
	 * Pass every session answer here, in order. An answer whose request
	 * started before the latest announcement is discarded and the server is
	 * asked again. A current answer is applied (the previous account's reads
	 * purged first) and ends any uncertainty. Unstamped answers count as the
	 * first epoch's.
	 */
	observe(session: Session): void {
		if ((this.#epochs.get(session) ?? 0) < this.#epoch) {
			if (this.uncertain) this.revalidate();
			return;
		}
		this.#apply(session);
		this.uncertain = false;
		this.#finishExternalSignIn(session);
	}

	/**
	 * This tab changed the session itself and is about to apply the result.
	 * Start a new epoch and cancel any session read in flight first, so an
	 * answer requested before the change can never overwrite it. Stamp the
	 * result with `stamp` afterwards.
	 */
	beginLocalChange(): void {
		this.#epoch += 1;
		void this.#queryClient.cancelQueries({ queryKey: queryKeys.session });
	}

	/**
	 * This tab is leaving to sign in elsewhere (GitHub). The shell it returns
	 * to announces the result to sibling tabs, which cannot otherwise know.
	 */
	expectExternalSignIn(): void {
		try {
			this.#storage?.setItem(signInMarker, '1');
		} catch {
			// Without storage, siblings learn of the sign-in on their next read.
		}
	}

	#finishExternalSignIn(session: Session): void {
		try {
			if (this.#storage?.getItem(signInMarker) === null || !this.#storage) return;
			this.#storage.removeItem(signInMarker);
		} catch {
			return;
		}
		if (session.kind === 'signedIn') this.announce();
	}

	/** The display name last seen for `userId`, or the ID itself. */
	nameOf(userId: string): string {
		return this.#names.get(userId) ?? userId;
	}

	/**
	 * Start a new epoch: hide the account, cancel and drop every account read
	 * (none may render an answer requested before now), and ask the server who
	 * is signed in.
	 */
	suspend(): void {
		this.#epoch += 1;
		this.uncertain = true;
		const queryKey = ['account'] as const;
		void this.#queryClient.cancelQueries({ queryKey });
		this.#queryClient.removeQueries({ queryKey });
		this.revalidate();
	}

	#stampAt(session: Session, epoch: number): Session {
		this.#epochs.set(session, epoch);
		return session;
	}

	#apply(session: Session): void {
		const next = sessionOwner(session);
		if (session.kind === 'signedIn') {
			this.#names.set(next!, session.info.account.displayName);
		}
		const previous = this.owner;
		const first = !this.#observed;
		this.#observed = true;
		if (previous === next) return;
		this.owner = next;
		if (previous !== undefined) this.#purge(previous);
		this.#drafts.ownerChanged(previous, next);
		const expected = this.#expected;
		this.#expected = false;
		let change: AccountChange;
		if (previous === undefined) {
			change = { kind: 'signedIn', next: next! };
			if (!first) this.notice = undefined;
		} else if (next === undefined) {
			const expired = session.kind === 'signedOut' && session.reason === 'sessionExpired';
			change = { kind: 'signedOut', previous, expired };
			if (!expected) this.notice = expired ? { kind: 'expired' } : { kind: 'signedOutElsewhere' };
		} else {
			change = { kind: 'switched', previous, next };
			this.notice = expected
				? undefined
				: {
						kind: 'switched',
						previousName: this.#names.get(previous) ?? previous,
						nextName: this.#names.get(next) ?? next
					};
		}
		this.#onChange?.(change);
	}

	/**
	 * This tab is about to change the session itself: the next change it
	 * observes needs no notice, and siblings are told once it happened.
	 */
	expectChange(): void {
		this.#expected = true;
	}

	/** The change this tab started did not happen (a rejected sign-out). */
	cancelExpectedChange(): void {
		this.#expected = false;
	}

	/** Tell sibling tabs to ask the server who is signed in. */
	announce(): void {
		this.#channel?.postMessage(sessionChanged);
	}

	/** Ask the server who is signed in. Late answers still go through `observe`. */
	revalidate(): void {
		void this.#queryClient.invalidateQueries({ queryKey: queryKeys.session });
	}

	dismissNotice(): void {
		this.notice = undefined;
	}

	dispose(): void {
		this.#channel?.removeEventListener('message', this.#listener);
		this.#channel?.close();
	}

	#purge(userId: string): void {
		const queryKey = queryKeys.account(userId);
		void this.#queryClient.cancelQueries({ queryKey });
		this.#queryClient.removeQueries({ queryKey });
	}
}

/** The real channel, or none where the browser lacks BroadcastChannel. */
export function openSessionChannel(): BroadcastPort | undefined {
	return typeof BroadcastChannel === 'undefined'
		? undefined
		: new BroadcastChannel(sessionChannelName);
}

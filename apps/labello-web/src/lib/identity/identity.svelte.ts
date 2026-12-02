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
	 * This tab's own storage (sessionStorage), so the account it last observed
	 * survives the tab's own full-page navigations, such as the GitHub OAuth
	 * round trip. Never shared with other tabs; optional and best effort.
	 */
	tabStorage?: TabStorage;
}

export interface TabStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

/** The account this tab last read from `GET /me`; empty when signed out. */
export const lastObservedKey = 'labello.session.lastObserved';

/**
 * Owns the tab's account boundary. Every session answer passes through
 * `observe`; when the account changes, the previous account's queries are
 * cancelled and removed before the next account's screens can read them, and
 * the draft seam is told so drafts stay with their owner.
 *
 * Identity comes only from `GET /me`. A session mutation this tab made
 * (sign-in, sign-out, whatever its outcome) and an announcement from a
 * sibling tab are treated alike (`changed`): a new session epoch starts, the
 * tab becomes `uncertain` (the shell hides every account read, suspends work
 * and shows "Checking your session…"), every account-scoped query and any
 * session read in flight are cancelled, and the server is asked again. Only a
 * `GET /me` request *started* in the current epoch (see `read`) can end the
 * uncertainty; an answer to a request started earlier is discarded however
 * late it arrives. A failing read keeps the tab uncertain; it never falls
 * back to the account it showed before.
 *
 * Every applied answer is compared with the account this tab last observed.
 * When the tab's own observation changes, it announces it, so siblings
 * follow a change found anywhere: a GitHub sign-in returning to this tab, a
 * focus refetch that finds another account, an expiry.
 *
 * This cannot storm. A tab announces at most once per change it observes
 * itself. A sibling that hears an announcement only re-reads `/me`, and
 * announces only if its own observation then changes, which happens once per
 * real change. So with N tabs, one change produces at most N announcements,
 * and none follows once every tab has observed it.
 */
export class Identity {
	/** The account this tab's caches belong to. */
	owner = $state<string | undefined>();
	notice = $state<AccountNotice | undefined>();
	/** Another tab changed the session and the server has not yet said who is signed in. */
	uncertain = $state(false);
	/** Incremented by every session change this tab makes or hears of. */
	#epoch = 0;
	/**
	 * The epoch of this tab's own announced session mutation, whose first
	 * successful `/me` answer is not announced again. It lapses when that read
	 * fails or a newer epoch starts, so a later, unrelated change still is.
	 */
	#announcedEpoch: number | undefined;
	/** The account this tab last observed (empty when signed out); undefined before its first answer. */
	#lastObserved: string | undefined;
	/** The epoch each session answer's request started in (see `read`, `stamp`). */
	#epochs = new WeakMap<Session, number>();

	#queryClient: QueryClient;
	#channel: BroadcastPort | undefined;
	#drafts: DraftOwnership;
	#onChange: IdentityOptions['onChange'];
	#tabStorage: TabStorage | undefined;
	#observed = false;
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- display names for notices, never rendered directly
	#names = new Map<string, string>();
	/** The change this tab is making itself, so it shows no notice for it. */
	#expected: 'signedIn' | 'signedOut' | undefined;
	#listener = (event: MessageEvent) => {
		if ((event.data as { type?: unknown } | null)?.type === sessionChanged.type) {
			void this.changed();
		}
	};

	constructor(queryClient: QueryClient, options: IdentityOptions = {}) {
		this.#queryClient = queryClient;
		this.#channel = options.channel;
		this.#drafts = options.drafts ?? keepDrafts;
		this.#onChange = options.onChange;
		this.#tabStorage = options.tabStorage;
		try {
			this.#lastObserved = this.#tabStorage?.getItem(lastObservedKey) ?? undefined;
		} catch {
			// Without it, the tab only compares answers it read since loading.
		}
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
		let session: Session;
		try {
			session = await request();
		} catch (error) {
			// The mutation's read failed: whatever is found later is announced.
			if (this.#announcedEpoch === epoch) this.#announcedEpoch = undefined;
			throw error;
		}
		return this.#stampAt({ ...session }, epoch);
	}

	/**
	 * Pass every session answer here, in order. An answer whose request
	 * started before the latest change is discarded and the server is asked
	 * again. A current answer is applied (the previous account's reads purged
	 * first) and ends any uncertainty. Unstamped answers count as the first
	 * epoch's.
	 */
	observe(session: Session): void {
		if ((this.#epochs.get(session) ?? 0) < this.#epoch) {
			// Ask again, unless a read of the current epoch is already on its way.
			const reading = this.#queryClient.isFetching({ queryKey: queryKeys.session }) > 0;
			if (this.uncertain && !reading) this.revalidate();
			return;
		}
		this.#apply(session);
		this.uncertain = false;
		this.#share(session);
	}

	/** The display name last seen for `userId`, or the ID itself. */
	nameOf(userId: string): string {
		return this.#names.get(userId) ?? userId;
	}

	/**
	 * The session may have changed: this tab completed a session mutation, or
	 * a sibling announced one. Start a new epoch, hide the account, cancel and
	 * drop every account read and any session read in flight (none may render
	 * an answer requested before now), then ask the server who is signed in.
	 * Resolves once the new read has been asked for.
	 */
	async changed(): Promise<void> {
		this.#epoch += 1;
		this.uncertain = true;
		const account = ['account'] as const;
		this.#queryClient.removeQueries({ queryKey: account });
		// A cancelled read must settle before a new one can start: until then
		// the query would hand the cancelled request back instead.
		await Promise.all([
			this.#queryClient.cancelQueries({ queryKey: account }),
			this.#queryClient.cancelQueries({ queryKey: queryKeys.session })
		]);
		// A read on its way now started after the cancellation, in this epoch.
		if (this.#queryClient.isFetching({ queryKey: queryKeys.session }) === 0) this.revalidate();
	}

	/**
	 * Record the account this answer names and announce it when this tab's
	 * own observation changed. The first answer after loading is no change.
	 * Only the first answer to this tab's own announced mutation, in that
	 * mutation's epoch, is not announced again.
	 */
	#share(session: Session): void {
		const value = sessionOwner(session) ?? '';
		const previous = this.#lastObserved;
		this.#lastObserved = value;
		try {
			this.#tabStorage?.setItem(lastObservedKey, value);
		} catch {
			// This tab still compares in memory.
		}
		const epoch = this.#epochs.get(session) ?? 0;
		const announced = this.#announcedEpoch !== undefined && this.#announcedEpoch === epoch;
		if (this.#announcedEpoch !== undefined && this.#announcedEpoch <= epoch) {
			this.#announcedEpoch = undefined;
		}
		if (previous !== undefined && previous !== value && !announced) this.#post();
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
		const expecting = this.#expected;
		this.#expected = undefined;
		let change: AccountChange;
		if (previous === undefined) {
			change = { kind: 'signedIn', next: next! };
			if (!first) this.notice = undefined;
		} else if (next === undefined) {
			const expired = session.kind === 'signedOut' && session.reason === 'sessionExpired';
			change = { kind: 'signedOut', previous, expired };
			const expected = expecting === 'signedOut';
			if (!expected) this.notice = expired ? { kind: 'expired' } : { kind: 'signedOutElsewhere' };
		} else {
			change = { kind: 'switched', previous, next };
			// Signing in over another account is expected; a sign-out that ends on another account is not.
			const expected = expecting === 'signedIn';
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
	 * This tab is about to sign in or out itself: if `GET /me` then shows that
	 * change, it needs no notice. Any other change still explains itself.
	 */
	expectChange(kind: 'signedIn' | 'signedOut'): void {
		this.#expected = kind;
	}

	/** The change this tab started did not happen (a rejected sign-out). */
	cancelExpectedChange(): void {
		this.#expected = undefined;
	}

	/**
	 * Tell sibling tabs to ask the server who is signed in, after a session
	 * mutation of this tab's own. The `/me` answer that follows is then not
	 * announced a second time.
	 */
	announce(): void {
		this.#announcedEpoch = this.#epoch;
		this.#post();
	}

	#post(): void {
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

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
}

/**
 * Owns the tab's account boundary. Every session answer passes through
 * `observe`; when the account changes, the previous account's queries are
 * cancelled and removed before the next account's screens can read them, and
 * the draft seam is told so drafts stay with their owner.
 *
 * Changes this tab causes (sign in, sign out) are announced to sibling tabs.
 * A sibling becomes `uncertain` at once: the shell hides every account read
 * and suspends work until a `GET /me` answer read after the announcement
 * reaches `observe`. A failing read keeps it uncertain; it never falls back
 * to the account it showed before.
 */
export class Identity {
	/** The account this tab's caches belong to. */
	owner = $state<string | undefined>();
	notice = $state<AccountNotice | undefined>();
	/** Another tab changed the session and the server has not yet said who is signed in. */
	uncertain = $state(false);
	/** When the tab became uncertain; only answers read after it may end that. */
	#uncertainSince = 0;

	#queryClient: QueryClient;
	#channel: BroadcastPort | undefined;
	#drafts: DraftOwnership;
	#onChange: IdentityOptions['onChange'];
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
		this.#channel?.addEventListener('message', this.#listener);
	}

	/**
	 * Pass every session answer here, in order, with the time it was read
	 * (the query's `dataUpdatedAt`). Only an answer read after the tab became
	 * uncertain ends the uncertainty, and only after the previous account's
	 * reads are purged.
	 */
	observe(session: Session, readAt?: number): void {
		this.#apply(session);
		if (this.uncertain && readAt !== undefined && readAt >= this.#uncertainSince) {
			this.uncertain = false;
		}
	}

	/** Hide the account and ask the server who is signed in now. */
	suspend(): void {
		this.uncertain = true;
		this.#uncertainSince = Date.now();
		this.revalidate();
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

import { QueryClient, QueryObserver } from '@tanstack/svelte-query';
import { describe, expect, it, vi } from 'vitest';
import { queryKeys } from '#lib/query.js';
import {
	Identity,
	lastObservedKey,
	type AccountChange,
	type BroadcastPort,
	type IdentityOptions
} from './identity.svelte.js';
import type { Session } from './session.js';

function signedIn(userId: string): Session {
	return {
		kind: 'signedIn',
		info: {
			account: {
				userId,
				displayName: `Name ${userId}`,
				githubLogin: null,
				githubUserId: null,
				createdAt: '2026-01-01T00:00:00Z',
				updatedAt: '2026-01-01T00:00:00Z'
			},
			canCreateDatasets: false,
			prelabelAvailable: false,
			csrfToken: 'placeholder'
		}
	};
}
const signedOut: Session = { kind: 'signedOut', reason: 'unauthenticated' };
const expired: Session = { kind: 'signedOut', reason: 'sessionExpired' };

function setup(options: Pick<IdentityOptions, 'tabStorage' | 'onUncertain'> = {}) {
	const queryClient = new QueryClient();
	const changes: AccountChange[] = [];
	const owners: [string | undefined, string | undefined][] = [];
	const posted: unknown[] = [];
	const listeners = new Set<(event: MessageEvent) => void>();
	const channel: BroadcastPort = {
		postMessage: (message) => posted.push(message),
		addEventListener: (_type, listener) => listeners.add(listener),
		removeEventListener: (_type, listener) => listeners.delete(listener),
		close: () => listeners.clear()
	};
	const identity = new Identity(queryClient, {
		...options,
		channel,
		drafts: { ownerChanged: (previous, next) => owners.push([previous, next]) },
		onChange: (change) => changes.push(change)
	});
	const receive = (data: unknown) => {
		for (const listener of listeners) listener({ data } as MessageEvent);
	};
	return { queryClient, identity, changes, owners, posted, receive };
}

describe('the account boundary', () => {
	it('purges only the previous account’s reads on a switch and keeps drafts with their owner', () => {
		const { queryClient, identity, changes, owners } = setup();
		identity.observe(signedIn('a'));
		queryClient.setQueryData(queryKeys.datasets('a'), ['secret']);
		queryClient.setQueryData(queryKeys.dataset('a', 'ds'), { name: 'x' });
		queryClient.setQueryData(queryKeys.authOptions, { githubOauth: true });

		identity.observe(signedIn('b'));
		expect(queryClient.getQueryData(queryKeys.datasets('a'))).toBeUndefined();
		expect(queryClient.getQueryData(queryKeys.dataset('a', 'ds'))).toBeUndefined();
		// Public reads survive.
		expect(queryClient.getQueryData(queryKeys.authOptions)).toEqual({ githubOauth: true });
		expect(changes).toEqual([
			{ kind: 'signedIn', next: 'a' },
			{ kind: 'switched', previous: 'a', next: 'b' }
		]);
		expect(owners).toEqual([
			[undefined, 'a'],
			['a', 'b']
		]);
		expect(identity.notice).toEqual({
			kind: 'switched',
			nextName: 'Name b'
		});
	});

	it('purges on sign-out and explains an ended session', () => {
		const { queryClient, identity } = setup();
		identity.observe(signedIn('a'));
		queryClient.setQueryData(queryKeys.datasets('a'), ['secret']);
		identity.observe(expired);
		expect(queryClient.getQueryData(queryKeys.datasets('a'))).toBeUndefined();
		expect(identity.owner).toBeUndefined();
		expect(identity.notice).toEqual({ kind: 'expired' });
	});

	it('shows no notice for a change this tab made itself', () => {
		const { identity } = setup();
		identity.observe(signedIn('a'));
		identity.expectChange('signedOut');
		identity.observe(signedOut);
		expect(identity.notice).toBeUndefined();
		identity.observe(signedOut);
		expect(identity.notice).toBeUndefined();
	});

	it('explains a switch that /me shows instead of this tab’s own sign-out', () => {
		const { identity } = setup();
		identity.observe(signedIn('a'));
		identity.expectChange('signedOut');
		identity.observe(signedIn('b'));
		expect(identity.notice).toEqual({
			kind: 'switched',
			nextName: 'Name b'
		});
	});

	it('explains a sign-out another tab made', () => {
		const { identity } = setup();
		identity.observe(signedIn('a'));
		identity.observe(signedOut);
		expect(identity.notice).toEqual({ kind: 'signedOutElsewhere' });
	});

	it('does nothing when the same account answers again', () => {
		const { queryClient, identity, changes } = setup();
		identity.observe(signedIn('a'));
		queryClient.setQueryData(queryKeys.datasets('a'), ['kept']);
		identity.observe(signedIn('a'));
		expect(queryClient.getQueryData(queryKeys.datasets('a'))).toEqual(['kept']);
		expect(changes).toHaveLength(1);
	});

	it('tells siblings to ask the server, without carrying identity, and revalidates on their word', async () => {
		const { queryClient, identity, posted, receive } = setup();
		identity.announce();
		expect(posted).toEqual([{ type: 'sessionChanged' }]);
		queryClient.setQueryData(queryKeys.session, signedIn('a'));
		receive({ type: 'sessionChanged' });
		await vi.waitFor(() =>
			expect(queryClient.getQueryState(queryKeys.session)?.isInvalidated).toBe(true)
		);
	});

	it('stays uncertain after a sibling’s change until an answer requested afterwards arrives', async () => {
		const onUncertain = vi.fn();
		const { identity, receive } = setup({ onUncertain });
		identity.observe(await identity.read(() => Promise.resolve(signedIn('a'))));
		expect(identity.session).toEqual(signedIn('a'));
		receive({ type: 'sessionChanged' });
		expect(onUncertain).toHaveBeenCalledOnce();
		expect(identity.session).toBeUndefined();
		expect(identity.uncertain).toBe(true);
		// An answer requested before the announcement says nothing about now.
		identity.observe(signedIn('a'));
		expect(identity.uncertain).toBe(true);
		expect(identity.session).toBeUndefined();
		identity.observe(await identity.read(() => Promise.resolve(signedIn('b'))));
		expect(identity.session).toEqual(signedIn('b'));
		expect(identity.uncertain).toBe(false);
		expect(identity.owner).toBe('b');
		expect(identity.notice).toEqual({
			kind: 'switched',
			nextName: 'Name b'
		});
	});

	it('never confirms with a /me answer whose request started before the announcement', async () => {
		const { queryClient, identity, receive } = setup();
		// The tab's first GET /me is held at the server while another tab signs out.
		let release: (session: Session) => void = () => {};
		let reads = 0;
		const observer = new QueryObserver(queryClient, {
			queryKey: queryKeys.session,
			queryFn: () =>
				identity.read(() => {
					reads += 1;
					return reads === 1
						? new Promise<Session>((resolve) => (release = resolve))
						: new Promise<Session>(() => {});
				})
		});
		const seen: Session[] = [];
		const stop = observer.subscribe((result) => {
			if (result.data && seen.at(-1) !== result.data) {
				seen.push(result.data);
				identity.observe(result.data);
			}
		});
		await vi.waitFor(() => expect(reads).toBe(1));

		receive({ type: 'sessionChanged' });
		expect(identity.uncertain).toBe(true);
		// The held read is cancelled and the server is asked again, in the new epoch…
		await vi.waitFor(() => expect(reads).toBe(2));
		// …so the late answer, naming the account the other tab signed out, goes nowhere.
		release(signedIn('a'));
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(seen).toHaveLength(0);
		expect(identity.uncertain).toBe(true);
		expect(identity.owner).toBeUndefined();
		// Delivered anyway, it would still be discarded as older than the change.
		identity.observe(signedIn('a'));
		expect(identity.uncertain).toBe(true);
		stop();
	});

	it('drops every account read when a sibling’s change starts a new epoch', () => {
		const { queryClient, identity, receive } = setup();
		identity.observe(signedIn('a'));
		queryClient.setQueryData(queryKeys.datasets('a'), ['requested before the change']);
		queryClient.setQueryData(queryKeys.authOptions, { githubOauth: true });
		const before = identity.epoch;
		receive({ type: 'sessionChanged' });
		expect(identity.epoch).toBe(before + 1);
		expect(queryClient.getQueryData(queryKeys.datasets('a'))).toBeUndefined();
		expect(queryClient.getQueryData(queryKeys.authOptions)).toEqual({ githubOauth: true });
	});

	it('adopts only a /me read started after this tab’s own session change', async () => {
		const { queryClient, identity } = setup();
		const answers: ((session: Session) => void)[] = [];
		const observer = new QueryObserver(queryClient, {
			queryKey: queryKeys.session,
			queryFn: () => identity.read(() => new Promise<Session>((resolve) => answers.push(resolve)))
		});
		const stop = observer.subscribe((result) => {
			if (result.data) identity.observe(result.data);
		});
		await vi.waitFor(() => expect(answers).toHaveLength(1));
		answers[0]!(signedIn('a'));
		await vi.waitFor(() => expect(identity.owner).toBe('a'));

		// A background read leaves as A; then this tab's sign-out settles.
		void observer.refetch();
		await vi.waitFor(() => expect(answers).toHaveLength(2));
		await identity.changed();
		expect(identity.uncertain).toBe(true);
		await vi.waitFor(() => expect(answers).toHaveLength(3));
		answers[1]!(signedIn('a'));
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(identity.uncertain).toBe(true);
		expect(identity.owner).toBe('a');
		// Only the read started after the change decides.
		answers[2]!(signedIn('b'));
		await vi.waitFor(() => expect(identity.owner).toBe('b'));
		expect(identity.uncertain).toBe(false);
		stop();
	});

	it('announces each change of its own observation, never its first answer', () => {
		const { identity, posted } = setup();
		identity.observe(signedIn('a'));
		expect(posted).toHaveLength(0);
		identity.observe(signedIn('a'));
		expect(posted).toHaveLength(0);
		// A to B and back to A: each change is announced, however far apart.
		identity.observe(signedIn('b'));
		identity.observe(signedIn('a'));
		identity.observe(expired);
		expect(posted).toHaveLength(3);
	});

	it('keeps its last observation across its own navigations, and works without storage', () => {
		const values = new Map<string, string>();
		const tabStorage = {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => void values.set(key, value)
		};
		const before = setup({ tabStorage });
		before.identity.observe(signedOut);
		expect(values.get(lastObservedKey)).toBe('');
		// The tab comes back from the GitHub round trip signed in.
		const after = setup({ tabStorage });
		after.identity.observe(signedIn('a'));
		expect(after.posted).toEqual([{ type: 'sessionChanged' }]);

		const throwing = {
			getItem: (): string | null => {
				throw new Error('SecurityError');
			},
			setItem: () => {
				throw new Error('QuotaExceededError');
			}
		};
		const { identity, posted } = setup({ tabStorage: throwing });
		identity.observe(signedOut);
		identity.observe(signedIn('a'));
		identity.observe(signedIn('a'));
		identity.observe(signedIn('b'));
		expect(posted).toHaveLength(2);
	});

	it('does not announce twice the answer to its own announced mutation', async () => {
		const { identity, posted } = setup();
		identity.observe(signedIn('a'));
		await identity.changed();
		identity.announce();
		identity.observe(await identity.read(() => Promise.resolve(signedOut)));
		expect(posted).toEqual([{ type: 'sessionChanged' }]);
		// Same epoch: a sign-in made elsewhere, found by a focus refetch, is announced.
		identity.observe(await identity.read(() => Promise.resolve(signedIn('b'))));
		expect(posted).toHaveLength(2);
		identity.observe(await identity.read(() => Promise.resolve(signedIn('b'))));
		expect(posted).toHaveLength(2);
		identity.observe(await identity.read(() => Promise.resolve(signedOut)));
		expect(posted).toHaveLength(3);
	});

	it('announces a later expiry after its own mutation’s read failed', async () => {
		const { identity, posted } = setup();
		identity.observe(signedIn('a'));
		posted.length = 0;
		// A rejected sign-out: announced, then its /me read fails.
		await identity.changed();
		identity.announce();
		await expect(identity.read(() => Promise.reject(new Error('offline')))).rejects.toThrow();
		expect(posted).toHaveLength(1);
		// A sibling's read confirms A; then A expires, and this tab's next read finds it.
		identity.observe(await identity.read(() => Promise.resolve(expired)));
		expect(identity.notice).toEqual({ kind: 'expired' });
		expect(posted).toHaveLength(2);
	});

	it('lets one change cost at most one announcement per tab', async () => {
		let server: Session = signedIn('a');
		const listeners = new Map<number, (event: MessageEvent) => void>();
		const posts: number[] = [];
		const tabs = [0, 1, 2].map((index) => {
			const queryClient = new QueryClient();
			const channel: BroadcastPort = {
				postMessage: (data) => {
					posts.push(index);
					for (const [other, listener] of listeners) {
						if (other !== index) setTimeout(() => listener({ data } as MessageEvent), 0);
					}
				},
				addEventListener: (_type, listener) => void listeners.set(index, listener),
				removeEventListener: () => void listeners.delete(index),
				close: () => void listeners.delete(index)
			};
			const identity = new Identity(queryClient, { channel });
			const observer = new QueryObserver(queryClient, {
				queryKey: queryKeys.session,
				queryFn: () => identity.read(() => Promise.resolve(server)),
				structuralSharing: false
			});
			const stop = observer.subscribe((result) => {
				if (result.data) identity.observe(result.data);
			});
			return { identity, stop };
		});
		const quiet = async () => {
			await vi.waitFor(() => expect(tabs.every((tab) => !tab.identity.uncertain)).toBe(true));
			await new Promise((resolve) => setTimeout(resolve, 50));
		};
		await vi.waitFor(() => expect(tabs.every((tab) => tab.identity.owner === 'a')).toBe(true));
		expect(posts).toHaveLength(0);

		// Tab 0 signs out: its own announcement, then each sibling's, and then silence.
		server = signedOut;
		await tabs[0]!.identity.changed();
		tabs[0]!.identity.announce();
		await quiet();
		expect(tabs.every((tab) => tab.identity.owner === undefined)).toBe(true);
		expect(posts.length).toBeLessThanOrEqual(3);
		expect(posts.filter((tab) => tab === 0)).toHaveLength(1);

		// A sign-in found by one tab's own read reaches the others, as boundedly.
		posts.length = 0;
		server = signedIn('b');
		tabs[2]!.identity.revalidate();
		await quiet();
		expect(tabs.every((tab) => tab.identity.owner === 'b')).toBe(true);
		expect(posts.length).toBeGreaterThanOrEqual(1);
		expect(posts.length).toBeLessThanOrEqual(3);
		for (const tab of tabs) tab.stop();
	});
});

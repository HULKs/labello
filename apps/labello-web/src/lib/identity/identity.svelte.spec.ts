import { QueryClient, QueryObserver } from '@tanstack/svelte-query';
import { describe, expect, it, vi } from 'vitest';
import { queryKeys } from '#lib/query.js';
import { Identity, type AccountChange, type BroadcastPort } from './identity.svelte.js';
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

function setup() {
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
			previousName: 'Name a',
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
		identity.expectChange();
		identity.observe(signedOut);
		expect(identity.notice).toBeUndefined();
		identity.observe(signedOut);
		expect(identity.notice).toBeUndefined();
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
		await Promise.resolve();
		expect(queryClient.getQueryState(queryKeys.session)?.isInvalidated).toBe(true);
	});

	it('stays uncertain after a sibling’s change until an answer requested afterwards arrives', async () => {
		const { identity, receive } = setup();
		identity.observe(await identity.read(() => Promise.resolve(signedIn('a'))));
		receive({ type: 'sessionChanged' });
		expect(identity.uncertain).toBe(true);
		// An answer requested before the announcement says nothing about now.
		identity.observe(signedIn('a'));
		expect(identity.uncertain).toBe(true);
		identity.observe(await identity.read(() => Promise.resolve(signedIn('b'))));
		expect(identity.uncertain).toBe(false);
		expect(identity.owner).toBe('b');
		expect(identity.notice).toEqual({
			kind: 'switched',
			previousName: 'Name a',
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
		// The late answer names the account the other tab just signed out.
		release(signedIn('a'));
		await vi.waitFor(() => expect(seen).toHaveLength(1));
		expect(identity.uncertain).toBe(true);
		expect(identity.owner).toBeUndefined();
		// …and the server is asked again, with a request of the new epoch.
		await vi.waitFor(() => expect(reads).toBe(2));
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

	it('never lets a session read started before this tab’s own change overwrite it', async () => {
		const { queryClient, identity } = setup();
		let release: (session: Session) => void = () => {};
		const observer = new QueryObserver(queryClient, {
			queryKey: queryKeys.session,
			queryFn: () => identity.read(() => new Promise<Session>((resolve) => (release = resolve)))
		});
		const stop = observer.subscribe((result) => {
			if (result.data) identity.observe(result.data);
		});
		identity.observe(signedIn('a'));
		// A background read starts as A; then this tab signs out.
		void observer.refetch();
		await Promise.resolve();
		identity.beginLocalChange();
		const signedOutNow = identity.stamp(signedOut);
		queryClient.setQueryData(queryKeys.session, () => signedOutNow);
		identity.observe(signedOutNow);
		expect(identity.owner).toBeUndefined();

		release(signedIn('a'));
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(queryClient.getQueryData(queryKeys.session)).toBe(signedOutNow);
		// Even delivered, an answer requested before the change is discarded.
		identity.observe(signedIn('a'));
		expect(identity.owner).toBeUndefined();
		stop();
	});

	it('announces a sign-in completed elsewhere once, when the tab returns', () => {
		const values = new Map<string, string>();
		const storage = {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => void values.set(key, value),
			removeItem: (key: string) => void values.delete(key)
		};
		const posted: unknown[] = [];
		const channel: BroadcastPort = {
			postMessage: (message) => posted.push(message),
			addEventListener: () => {},
			removeEventListener: () => {},
			close: () => {}
		};
		new Identity(new QueryClient(), { channel, storage }).expectExternalSignIn();
		// The tab comes back from GitHub with a fresh shell.
		const returned = new Identity(new QueryClient(), { channel, storage });
		returned.observe(signedIn('a'));
		expect(posted).toEqual([{ type: 'sessionChanged' }]);
		returned.observe(signedIn('a'));
		expect(posted).toHaveLength(1);

		// A failed sign-in clears the marker without telling anyone.
		const failed = new Identity(new QueryClient(), { channel, storage });
		failed.expectExternalSignIn();
		failed.observe(signedOut);
		expect(posted).toHaveLength(1);
		expect(values.size).toBe(0);
	});
});

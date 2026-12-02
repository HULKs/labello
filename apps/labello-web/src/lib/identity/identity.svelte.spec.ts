import { QueryClient, QueryObserver } from '@tanstack/svelte-query';
import { describe, expect, it, vi } from 'vitest';
import { queryKeys } from '#lib/query.js';
import {
	Identity,
	lastAccountKey,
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

function setup(options: Pick<IdentityOptions, 'shared'> = {}) {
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
			previousName: 'Name a',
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

	it('announces an account the browser’s tabs have not seen yet, once', () => {
		const values = new Map<string, string>();
		const shared = {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => void values.set(key, value)
		};
		const posted: unknown[] = [];
		const channel: BroadcastPort = {
			postMessage: (message) => posted.push(message),
			addEventListener: () => {},
			removeEventListener: () => {},
			close: () => {}
		};
		const first = new Identity(new QueryClient(), { channel, shared });
		first.observe(signedOut);
		expect(values.get(lastAccountKey)).toBe('');
		posted.length = 0;

		// A tab comes back signed in, with nothing to say it started the sign-in.
		const returned = new Identity(new QueryClient(), { channel, shared });
		returned.observe(signedIn('a'));
		expect(values.get(lastAccountKey)).toBe('a');
		expect(posted).toEqual([{ type: 'sessionChanged' }]);
		// Siblings read the same account and stay quiet.
		new Identity(new QueryClient(), { channel, shared }).observe(signedIn('a'));
		returned.observe(signedIn('a'));
		expect(posted).toHaveLength(1);
	});

	it('does not announce twice a change it already announced', async () => {
		const values = new Map<string, string>([[lastAccountKey, 'a']]);
		const shared = {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => void values.set(key, value)
		};
		const { identity, posted } = setup({ shared });
		identity.observe(signedIn('a'));
		await identity.changed();
		identity.announce();
		identity.observe(await identity.read(() => Promise.resolve(signedOut)));
		expect(values.get(lastAccountKey)).toBe('');
		expect(posted).toEqual([{ type: 'sessionChanged' }]);
	});

	it('announces each later change of the account, even within one epoch', async () => {
		const values = new Map<string, string>([[lastAccountKey, 'a']]);
		const shared = {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => void values.set(key, value)
		};
		const { identity, posted } = setup({ shared });
		identity.observe(signedIn('a'));
		// This tab signs out: one announcement for the mutation and its answer.
		await identity.changed();
		identity.announce();
		identity.observe(await identity.read(() => Promise.resolve(signedOut)));
		expect(posted).toHaveLength(1);
		// Same epoch: a sign-in made elsewhere, found by a focus refetch, is announced.
		identity.observe(await identity.read(() => Promise.resolve(signedIn('b'))));
		expect(posted).toHaveLength(2);
		identity.observe(await identity.read(() => Promise.resolve(signedIn('b'))));
		expect(posted).toHaveLength(2);
		identity.observe(await identity.read(() => Promise.resolve(signedOut)));
		expect(posted).toHaveLength(3);
	});

	for (const [name, shared] of [
		['absent', undefined],
		[
			'throwing',
			{
				getItem: () => {
					throw new Error('SecurityError');
				},
				setItem: () => {
					throw new Error('SecurityError');
				}
			}
		]
	] as const) {
		it(`still announces changes when shared storage is ${name}`, () => {
			const { identity, posted } = setup(shared ? { shared } : {});
			identity.observe(signedOut);
			const baseline = posted.length;
			identity.observe(signedIn('a'));
			expect(posted).toHaveLength(baseline + 1);
			identity.observe(signedIn('a'));
			expect(posted).toHaveLength(baseline + 1);
			identity.observe(signedIn('b'));
			expect(posted).toHaveLength(baseline + 2);
		});
	}
});

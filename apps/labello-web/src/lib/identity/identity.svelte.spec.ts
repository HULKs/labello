import { QueryClient } from '@tanstack/svelte-query';
import { describe, expect, it } from 'vitest';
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

	it('stays uncertain after a sibling’s change until an answer read afterwards arrives', () => {
		const { identity, receive } = setup();
		identity.observe(signedIn('a'), 1);
		receive({ type: 'sessionChanged' });
		expect(identity.uncertain).toBe(true);
		// An answer read before the announcement says nothing about now.
		identity.observe(signedIn('a'), 1);
		expect(identity.uncertain).toBe(true);
		identity.observe(signedIn('b'), Date.now());
		expect(identity.uncertain).toBe(false);
		expect(identity.owner).toBe('b');
		expect(identity.notice).toEqual({
			kind: 'switched',
			previousName: 'Name a',
			nextName: 'Name b'
		});
	});
});

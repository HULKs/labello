import type { LabelloApi } from '#lib/api/client.js';
import type { SessionInfo } from '#lib/api/contract.js';

/**
 * Who this tab is signed in as, read from `GET /me`.
 *
 * A 401 is an answer, not a failure: `unauthenticated` means no session,
 * `sessionExpired` that the server ended one this browser still presented.
 * Unreachable or unexpected answers throw, so the query keeps the last
 * known session instead of signing the user out on a network blip.
 */
export type Session =
	| { kind: 'signedIn'; info: SessionInfo }
	| { kind: 'signedOut'; reason: 'unauthenticated' | 'sessionExpired' };

export class SessionUnavailable extends Error {
	constructor(readonly requestId?: string) {
		super('The session could not be read');
		this.name = 'SessionUnavailable';
	}
}

export async function readSession(api: LabelloApi): Promise<Session> {
	const result = await api.session();
	if (result.ok) return { kind: 'signedIn', info: result.value };
	const { failure } = result;
	if (failure.kind === 'rejected' && failure.status === 401) {
		return {
			kind: 'signedOut',
			reason: failure.envelope.code === 'sessionExpired' ? 'sessionExpired' : 'unauthenticated'
		};
	}
	throw new SessionUnavailable(
		failure.kind === 'rejected' ? failure.envelope.requestId : undefined
	);
}

/** The account that owns this tab's caches and drafts, if any. */
export function sessionOwner(session: Session | undefined): string | undefined {
	return session?.kind === 'signedIn' ? session.info.account.userId : undefined;
}

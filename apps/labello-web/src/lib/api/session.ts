/**
 * Session bootstrap over the current, not yet generated, routes.
 *
 * `GET /me` and `POST /auth/local-admin` are outside the generated contract
 * until the shell package moves them into it. This module is the only
 * hand-typed HTTP code; it reads just the fields the shell needs.
 */

export type Session =
	| { kind: 'signedIn'; userId: string; displayName: string; csrfToken: string }
	| { kind: 'signedOut' };

export class SessionUnavailable extends Error {
	constructor(readonly status?: number) {
		super(status ? `Session request failed with ${status}` : 'Session request failed');
		this.name = 'SessionUnavailable';
	}
}

function decodeSession(value: unknown): Session {
	if (typeof value === 'object' && value !== null) {
		const { account, csrfToken } = value as Record<string, unknown>;
		if (typeof account === 'object' && account !== null && typeof csrfToken === 'string') {
			const { userId, displayName } = account as Record<string, unknown>;
			if (typeof userId === 'string') {
				return {
					kind: 'signedIn',
					userId,
					displayName: typeof displayName === 'string' && displayName ? displayName : userId,
					csrfToken
				};
			}
		}
	}
	throw new SessionUnavailable();
}

async function sessionRequest(input: string, init: RequestInit): Promise<Session> {
	let response: Response;
	try {
		response = await fetch(input, { credentials: 'same-origin', ...init });
	} catch {
		throw new SessionUnavailable();
	}
	if (response.status === 401) return { kind: 'signedOut' };
	if (!response.ok) throw new SessionUnavailable(response.status);
	return decodeSession(await response.json().catch(() => null));
}

export function loadSession(baseUrl = '/api'): Promise<Session> {
	return sessionRequest(`${baseUrl}/me`, { headers: { accept: 'application/json' } });
}

/** Development-only login; the server offers it only on loopback. */
export function signInAsLocalAdministrator(baseUrl = '/api'): Promise<Session> {
	return sessionRequest(`${baseUrl}/auth/local-admin`, { method: 'POST' });
}

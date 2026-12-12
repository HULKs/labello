/**
 * The in-app address a visitor wanted before signing in. Only a same-origin
 * path is accepted, so `next` can never send anyone to another site.
 */
export function safeNext(raw: string | null | undefined): string | undefined {
	if (!raw || raw.length > 2048) return undefined;
	if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return undefined;
	let url: URL;
	try {
		url = new URL(raw, 'http://labello.invalid');
	} catch {
		return undefined;
	}
	if (url.origin !== 'http://labello.invalid') return undefined;
	if (url.pathname === '/login') return undefined;
	return `${url.pathname}${url.search}${url.hash}`;
}

/** The sign-in address that brings the visitor back to `here` afterwards. */
export function signInPath(here: { pathname: string; search: string; hash: string }): string {
	const next = safeNext(`${here.pathname}${here.search}${here.hash}`);
	return next && next !== '/' ? `/login?${new URLSearchParams({ next })}` : '/login';
}

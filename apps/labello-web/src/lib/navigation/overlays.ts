/**
 * Statistics and Settings open over the current route as query state
 * (decision 15, Routes): `?stats=<datasetId|all>` and `?settings`. The route
 * and its workspace stay mounted underneath, so Back closes the overlay and
 * returns to the same work.
 */
export type Overlay = { kind: 'stats'; scope: string } | { kind: 'settings' };

export const allDatasets = 'all';

const statsParam = 'stats';
const settingsParam = 'settings';

export function overlayFrom(url: { readonly href: string }): Overlay | undefined {
	const params = new URL(url.href).searchParams;
	const scope = params.get(statsParam);
	if (scope !== null) return { kind: 'stats', scope: scope.trim() || allDatasets };
	if (params.has(settingsParam)) return { kind: 'settings' };
	return undefined;
}

/** `url` with `overlay` open, or with every overlay closed. Other query state is kept. */
export function withOverlay(url: { readonly href: string }, overlay: Overlay | undefined): URL {
	const next = new URL(url.href);
	next.searchParams.delete(statsParam);
	next.searchParams.delete(settingsParam);
	if (overlay?.kind === 'stats') next.searchParams.set(statsParam, overlay.scope);
	if (overlay?.kind === 'settings') next.searchParams.set(settingsParam, '');
	return next;
}

export function sameOverlay(a: Overlay | undefined, b: Overlay | undefined): boolean {
	if (!a || !b) return a === b;
	return a.kind === b.kind && (a.kind !== 'stats' || a.scope === (b as typeof a).scope);
}

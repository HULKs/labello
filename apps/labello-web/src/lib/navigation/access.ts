import type { DatasetRole, DatasetSummary } from '#lib/api/contract.js';
import type { Session } from '#lib/identity/session.js';

/** The dataset screens, in the order the app bar shows them. */
export type Destination = 'annotate' | 'review' | 'inspect' | 'admin';
export const destinations: readonly Destination[] = ['annotate', 'review', 'inspect', 'admin'];

export const adminSections = [
	'overview',
	'people',
	'schema',
	'automation',
	'images',
	'snapshots',
	'exports'
] as const;
export type AdminSection = (typeof adminSections)[number];

export function isAdminSection(value: string): value is AdminSection {
	return (adminSections as readonly string[]).includes(value);
}

/** What a destination needs. Admin alone grants neither Annotate nor Review. */
const destinationRole: Record<Destination, DatasetRole | 'member'> = {
	annotate: 'annotator',
	review: 'reviewer',
	inspect: 'member',
	admin: 'data_admin'
};

/** What a route requires before the client shows it. The server still decides every read. */
export type RouteNeed =
	| { kind: 'public' }
	| { kind: 'session' }
	/** Server-level dataset creation and import (bootstrap administrators). */
	| { kind: 'creator' }
	| { kind: 'dataset'; datasetId: string; destination: Destination | 'home' };

const publicRoutes = new Set(['/login', '/about']);

export function routeNeed(
	routeId: string | null,
	params: Partial<Record<string, string>>
): RouteNeed {
	if (routeId === null) return { kind: 'session' };
	if (publicRoutes.has(routeId) || routeId.startsWith('/dev/')) return { kind: 'public' };
	if (routeId === '/datasets/new' || routeId.startsWith('/imports/')) return { kind: 'creator' };
	const datasetId = params.datasetId;
	if (datasetId && routeId.startsWith('/datasets/[datasetId]')) {
		const segment = routeId.slice('/datasets/[datasetId]'.length).split('/')[1] ?? '';
		const destination = (destinations as readonly string[]).includes(segment)
			? (segment as Destination)
			: 'home';
		return { kind: 'dataset', datasetId, destination };
	}
	return { kind: 'session' };
}

/** Whether `roles` reach `destination`. The retired adjudicator role counts only as membership. */
export function canOpen(roles: readonly DatasetRole[], destination: Destination): boolean {
	const role = destinationRole[destination];
	return role === 'member' ? roles.length > 0 : roles.includes(role);
}

export function openableDestinations(roles: readonly DatasetRole[]): Destination[] {
	return destinations.filter((destination) => canOpen(roles, destination));
}

/** Where opening a dataset lands: the first screen its roles reach. */
export function homeDestination(roles: readonly DatasetRole[]): Destination | undefined {
	return openableDestinations(roles)[0];
}

export type Access =
	| { kind: 'allowed' }
	/** Not known yet: the session or the dataset list is loading. Render nothing. */
	| { kind: 'checking' }
	| { kind: 'signIn' }
	/** Hidden or absent: the two are indistinguishable, so nothing is disclosed. */
	| { kind: 'noDataset'; datasetId: string }
	| { kind: 'noRole'; dataset: DatasetSummary; destination: Destination }
	| { kind: 'notCreator' };

/**
 * The client's view of a route gate. It only hides and redirects: every read
 * and command is authorized again by the server, and a 401 or 403 there sends
 * the shell back here with fresh session and dataset answers.
 */
export function decideAccess(
	need: RouteNeed,
	session: Session | undefined,
	catalog: readonly DatasetSummary[] | undefined
): Access {
	if (need.kind === 'public') return { kind: 'allowed' };
	if (!session) return { kind: 'checking' };
	if (session.kind === 'signedOut') return { kind: 'signIn' };
	if (need.kind === 'session') return { kind: 'allowed' };
	if (need.kind === 'creator') {
		return session.info.canCreateDatasets ? { kind: 'allowed' } : { kind: 'notCreator' };
	}
	if (!catalog) return { kind: 'checking' };
	const dataset = catalog.find((entry) => entry.datasetId === need.datasetId);
	if (!dataset) return { kind: 'noDataset', datasetId: need.datasetId };
	if (need.destination === 'home') {
		const home = homeDestination(dataset.roles);
		return home ? { kind: 'allowed' } : { kind: 'noRole', dataset, destination: 'inspect' };
	}
	return canOpen(dataset.roles, need.destination)
		? { kind: 'allowed' }
		: { kind: 'noRole', dataset, destination: need.destination };
}

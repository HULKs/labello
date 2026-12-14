import { describe, expect, it } from 'vitest';
import type { DatasetSummary } from '#lib/api/contract.js';
import type { Session } from '#lib/identity/session.js';
import { adminSectionParams } from '../../params/index.js';
import { adminSections, canOpen, decideAccess, homeDestination, routeNeed } from './access.js';
import { safeNext, signInPath } from './next.js';
import { overlayFrom, withOverlay } from './overlays.js';

const signedIn = (canCreateDatasets = false): Session => ({
	kind: 'signedIn',
	info: {
		account: {
			userId: 'u',
			displayName: 'U',
			githubLogin: null,
			githubUserId: null,
			createdAt: '2026-01-01T00:00:00Z',
			updatedAt: '2026-01-01T00:00:00Z'
		},
		canCreateDatasets,
		prelabelAvailable: false,
		csrfToken: 'placeholder'
	}
});
const signedOut: Session = { kind: 'signedOut', reason: 'unauthenticated' };

const catalog: DatasetSummary[] = [
	{ datasetId: 'ds', name: 'Pitch', roles: ['reviewer'], totalImages: 1 },
	{ datasetId: 'admin', name: 'Admin only', roles: ['data_admin'], totalImages: 1 },
	{ datasetId: 'old', name: 'Retired', roles: ['adjudicator'], totalImages: 1 },
	{ datasetId: 'none', name: 'Bootstrap view', roles: [], totalImages: 1 }
];

describe('route needs', () => {
	it('match the admin section route parameter', () => {
		expect([...adminSectionParams]).toEqual([...adminSections]);
	});

	it.each([
		['/login', {}, { kind: 'public' }],
		['/about', {}, { kind: 'public' }],
		['/datasets', {}, { kind: 'session' }],
		['/datasets/new', {}, { kind: 'creator' }],
		[
			'/datasets/[datasetId]/home',
			{ datasetId: 'new' },
			{ kind: 'dataset', datasetId: 'new', destination: 'home' }
		],
		['/imports/[jobId]', { jobId: 'j' }, { kind: 'creator' }],
		[
			'/datasets/[datasetId]/annotate',
			{ datasetId: 'ds' },
			{ kind: 'dataset', datasetId: 'ds', destination: 'annotate' }
		],
		[
			'/datasets/[datasetId]/admin/[section=adminSection]',
			{ datasetId: 'ds', section: 'people' },
			{ kind: 'dataset', datasetId: 'ds', destination: 'admin' }
		],
		[
			'/datasets/[datasetId]',
			{ datasetId: 'ds' },
			{ kind: 'dataset', datasetId: 'ds', destination: 'home' }
		],
		[null, {}, { kind: 'session' }]
	] as const)('%s', (routeId, params, need) => {
		expect(routeNeed(routeId, params)).toEqual(need);
	});
});

describe('role gates', () => {
	it('separates annotate, review, inspect and admin roles', () => {
		expect(canOpen(['reviewer'], 'review')).toBe(true);
		expect(canOpen(['reviewer'], 'annotate')).toBe(false);
		expect(canOpen(['data_admin'], 'annotate')).toBe(false);
		expect(canOpen(['data_admin'], 'admin')).toBe(true);
		expect(canOpen(['adjudicator'], 'inspect')).toBe(true);
		expect(canOpen(['adjudicator'], 'review')).toBe(false);
		expect(canOpen([], 'inspect')).toBe(false);
		expect(homeDestination(['data_admin'])).toBe('inspect');
		expect(homeDestination(['annotator', 'reviewer'])).toBe('annotate');
		expect(homeDestination([])).toBeUndefined();
	});

	it('waits for the session and the dataset list, and never assumes', () => {
		const need = routeNeed('/datasets/[datasetId]/review', { datasetId: 'ds' });
		expect(decideAccess(need, undefined, undefined)).toEqual({ kind: 'checking' });
		expect(decideAccess(need, signedIn(), undefined)).toEqual({ kind: 'checking' });
		expect(decideAccess(need, signedOut, undefined)).toEqual({ kind: 'signIn' });
		expect(decideAccess(need, signedIn(), catalog)).toEqual({ kind: 'allowed' });
	});

	it('denies a destination the roles do not reach', () => {
		const need = routeNeed('/datasets/[datasetId]/annotate', { datasetId: 'ds' });
		expect(decideAccess(need, signedIn(), catalog)).toEqual({
			kind: 'noRole',
			dataset: catalog[0],
			destination: 'annotate'
		});
	});

	it('does not tell an unknown dataset from a hidden one', () => {
		const need = routeNeed('/datasets/[datasetId]/inspect', { datasetId: 'secret' });
		expect(decideAccess(need, signedIn(), catalog)).toEqual({
			kind: 'noDataset',
			datasetId: 'secret'
		});
	});

	it('lets only dataset creators open creation routes', () => {
		const need = routeNeed('/datasets/new', {});
		expect(decideAccess(need, signedIn(false), catalog)).toEqual({ kind: 'notCreator' });
		expect(decideAccess(need, signedIn(true), catalog)).toEqual({ kind: 'allowed' });
	});

	it('shows public routes to everyone', () => {
		expect(decideAccess(routeNeed('/about', {}), signedOut, undefined)).toEqual({
			kind: 'allowed'
		});
		expect(decideAccess(routeNeed('/about', {}), undefined, undefined)).toEqual({
			kind: 'allowed'
		});
	});
});

describe('deep links through sign-in', () => {
	it('keeps the full in-app address', () => {
		const here = new URL('http://app.test/datasets/ds/annotate?workflow=w%3A1#x');
		const path = signInPath(here);
		expect(path).toBe('/login?next=%2Fdatasets%2Fds%2Fannotate%3Fworkflow%3Dw%253A1%23x');
		const next = new URL(path, 'http://app.test').searchParams.get('next');
		expect(safeNext(next)).toBe('/datasets/ds/annotate?workflow=w%3A1#x');
	});

	it('needs no next for the entry point', () => {
		expect(signInPath(new URL('http://app.test/'))).toBe('/login');
	});

	it.each([
		'https://evil.test/',
		'//evil.test/x',
		'/\\evil.test',
		'javascript:alert(1)',
		'datasets',
		'/login?next=/x',
		'',
		null
	])('rejects %s', (raw) => {
		expect(safeNext(raw)).toBeUndefined();
	});
});

describe('overlay query state', () => {
	it.each(['all', 'other', ' other', ' ', 'all ', 'dataset:all', '%2Fall', '%2F', 'a+%?#Ω'])(
		'preserves the exact Statistics dataset ID %j without shadowing the aggregate',
		(scope) => {
			const url = new URL('http://app.test/datasets?stats=all');
			expect(overlayFrom(url)).toEqual({ kind: 'stats', scope: null });
			const dataset = withOverlay(url, { kind: 'stats', scope });
			expect(dataset.searchParams.get('stats')).toBe(scope === 'all' ? '/all' : scope);
			expect(overlayFrom(dataset)).toEqual({ kind: 'stats', scope });
			expect(withOverlay(dataset, { kind: 'stats', scope: null })).toEqual(url);
		}
	);

	it('reads and writes Statistics and Settings without touching other state', () => {
		const url = new URL('http://app.test/datasets/ds/annotate?workflow=w');
		const stats = withOverlay(url, { kind: 'stats', scope: 'ds' });
		expect(stats.search).toBe('?workflow=w&stats=ds');
		expect(overlayFrom(stats)).toEqual({ kind: 'stats', scope: 'ds' });
		const settings = withOverlay(stats, { kind: 'settings' });
		expect(overlayFrom(settings)).toEqual({ kind: 'settings' });
		expect(withOverlay(settings, undefined).search).toBe('?workflow=w');
		expect(overlayFrom(new URL('http://app.test/?stats='))).toEqual({
			kind: 'stats',
			scope: null
		});
		expect(overlayFrom(url)).toBeUndefined();
	});
});

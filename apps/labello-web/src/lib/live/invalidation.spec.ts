import { describe, expect, it } from 'vitest';
import { invalidatedBy } from './invalidation.js';

describe('stream invalidation', () => {
	it('keeps every invalidation inside the current account', () => {
		const keys = [
			invalidatedBy({ type: 'datasetChanged', datasetId: 'ds' }, 'u'),
			invalidatedBy({ type: 'datasetJobsChanged', datasetId: 'ds' }, 'u'),
			invalidatedBy({ type: 'importsChanged' }, 'u'),
			invalidatedBy({ type: 'preferencesChanged' }, 'u')
		].flat();
		for (const key of keys) expect(key.slice(0, 2)).toEqual(['account', 'u']);
	});

	it('refreshes the session and presence on the heartbeat cadence', () => {
		expect(invalidatedBy({ type: 'heartbeat' }, 'u')).toEqual([
			['session'],
			['account', 'u', 'presence']
		]);
	});

	it('marks a dataset’s reads, the list and presence stale on a dataset change', () => {
		expect(invalidatedBy({ type: 'datasetChanged', datasetId: 'ds' }, 'u')).toEqual([
			['account', 'u', 'datasets'],
			['account', 'u', 'dataset', 'ds'],
			['account', 'u', 'presence']
		]);
	});
});

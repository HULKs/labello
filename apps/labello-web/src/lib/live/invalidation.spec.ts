import { describe, expect, it } from 'vitest';
import { QueryObserver } from '@tanstack/svelte-query';
import { ApiError } from '#lib/api/errors.js';
import { statsQuery } from '#lib/stats/queries.js';
import { createQueryClient, queryKeys } from '#lib/query.js';
import { invalidatedBy, refreshReads } from './invalidation.js';

describe('stream invalidation', () => {
	it.each([{ type: 'datasetChanged', datasetId: 'ds' }, { type: 'resync' }] as const)(
		'replaces unfinished first reads on $type without accepting the old response',
		async (event) => {
			const client = createQueryClient();
			let release!: () => void;
			const delayed = new Promise<void>((resolve) => (release = resolve));
			function watch(queryKey: readonly string[]) {
				const seen: number[] = [];
				let calls = 0;
				const observer = new QueryObserver(client, {
					queryKey,
					queryFn: async () => {
						const sample = ++calls;
						// Even transports that complete after cancellation must not refill the cache.
						if (sample === 1) await delayed;
						return sample;
					}
				});
				const close = observer.subscribe(({ data }) => {
					if (data !== undefined) seen.push(data);
				});
				return { seen, close };
			}
			const catalog = watch(queryKeys.datasets('one'));
			const individual = watch([...queryKeys.dataset('one', 'ds'), 'statistics', 'progress']);
			const all = watch([...queryKeys.datasets('one'), 'statistics', 'ds', 'summary']);
			const neighbor = watch(queryKeys.dataset('one', 'neighbor'));
			const other = watch(queryKeys.dataset('other', 'ds'));
			const refreshed = invalidatedBy(event, 'one').map((key) => refreshReads(client, key));
			release();
			await Promise.all(refreshed);
			for (const { close } of [catalog, individual, all, neighbor, other]) close();
			client.clear();
			expect(catalog.seen).toEqual([2]);
			expect(individual.seen).toEqual([2]);
			expect(all.seen).toEqual([2]);
			expect(neighbor.seen).toEqual([event.type === 'resync' ? 2 : 1]);
			expect(other.seen).toEqual([1]);
		}
	);

	it.each([403, 503])(
		'keeps a pending summary after closing Statistics so its %s still applies to the rail',
		async (status) => {
			const client = createQueryClient();
			const progress = statsQuery('one', 'ds', ['progress'], () => Promise.resolve(7));
			const rail = new QueryObserver(client, progress);
			const closeRail = rail.subscribe(() => {});
			let release!: () => void;
			const pending = new Promise<void>((resolve) => (release = resolve));
			const summary = statsQuery('one', 'ds', ['summary'], async () => {
				await pending;
				throw new ApiError({ kind: 'unexpected', status });
			});
			const observer = new QueryObserver(client, summary);
			const close = observer.subscribe(() => {});
			observer.setOptions({ ...summary, enabled: false });
			await refreshReads(client, queryKeys.dataset('one', 'ds'));
			expect(client.getQueryData(progress.queryKey)).toBe(7);
			release();
			await expect.poll(() => observer.getCurrentResult().fetchStatus).toBe('idle');
			expect(client.getQueryData(progress.queryKey)).toBe(status === 403 ? null : 7);
			close();
			closeRail();
			client.clear();
		}
	);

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

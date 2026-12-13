import { QueryClient } from '@tanstack/svelte-query';
import { describe, expect, it } from 'vitest';
import { recordedDeliveryActivity, type JobResource } from '#lib/api/contract.js';
import { jobAccess, jobsQuery, recentRuns, running } from './jobs.js';

const job = (id: number, phase: JobResource['phase'] = 'finished'): JobResource => ({
	...(recordedDeliveryActivity.job as JobResource),
	id: `job-${String(id)}`,
	phase
});

describe('jobsQuery', () => {
	it('distinguishes changing grants from ordinary catalog refreshes', () => {
		const entry = { datasetId: 'ds', name: 'Dataset', totalImages: 1, roles: [] };
		const scope = jobAccess([entry], false);
		expect(jobAccess([{ ...entry, totalImages: 2 }], false)).toBe(scope);
		expect(jobAccess([{ ...entry, roles: ['data_admin'] }], false)).not.toBe(scope);
		expect(jobAccess([], false)).not.toBe(scope);
		expect(jobAccess([entry], true)).not.toBe(scope);
	});

	it.each([99, 100])(
		'finds a resumed conversion after a new job arrives with %i newer jobs already cached',
		async (count) => {
			const older: JobResource = { ...job(0), kind: 'conversion', outcome: 'cancelled' };
			let stored = [...Array.from({ length: count }, (_, i) => job(count - i)), older];
			const options = jobsQuery(
				{
					list: ({ before, limit }) => {
						const start = before ? stored.findIndex((entry) => entry.id === before) + 1 : 0;
						return Promise.resolve({ ok: true, value: stored.slice(start).slice(0, limit) });
					},
					get: () => {
						throw new Error('No running jobs were cached');
					}
				},
				'someone'
			);
			const client = new QueryClient();
			expect(await client.fetchQuery(options)).toEqual(stored);
			const resumed = { ...older, phase: 'publishing', outcome: null } satisfies JobResource;
			stored = [job(count + 1), ...stored.slice(0, -1), resumed];
			await client.invalidateQueries({ queryKey: options.queryKey });
			const updated = await client.fetchQuery(options);
			expect(recentRuns(updated)).toEqual([...stored.slice(0, 5), resumed]);
		}
	);

	it('scans every page once, then reads the first page and the running jobs beyond it', async () => {
		let stored = Array.from({ length: 230 }, (_, index) =>
			job(999 - index, index === 210 ? 'scanning' : 'finished')
		);
		// A legacy import's random ID sorts before older jobs, but its creation time is newer.
		stored[50] = { ...stored[50]!, id: 'aaa-import', createdAtMs: 950 };
		stored[215] = { ...stored[215]!, id: 'zzz-import', createdAtMs: 785 };
		let requests: string[] = [];
		const options = jobsQuery(
			{
				list: ({ limit, before }) => {
					requests.push(`list ${before ?? 'first'}`);
					const value = stored
						.slice(before ? stored.findIndex((entry) => entry.id === before) + 1 : 0)
						.slice(0, limit);
					return Promise.resolve({ ok: true, value });
				},
				get: (id) => {
					requests.push(`get ${id}`);
					return Promise.resolve({ ok: true, value: stored.find((entry) => entry.id === id)! });
				}
			},
			'someone'
		);
		const client = new QueryClient();
		expect((await client.fetchQuery(options)).filter(running)).toHaveLength(1);
		expect(requests).toEqual(['list first', 'list job-900', 'list job-800']);

		// Another tab starts a job, and the old one finishes.
		requests = [];
		stored = [job(999, 'queued'), ...stored.slice(1)].map((entry) =>
			entry.id === 'job-789' ? job(789) : entry
		);
		const next = await client.fetchQuery(options);
		expect(requests).toEqual(['list first', 'get job-789']);
		expect(next).toEqual(stored);
	});
});

import { describe, expect, it } from 'vitest';
import { recordedDeliveryActivity, type JobResource } from '#lib/api/contract.js';
import { everyJob, running } from './jobs.js';

describe('everyJob', () => {
	it('finds a running job on any page', async () => {
		const stored = Array.from({ length: 230 }, (_, index) => ({
			...(recordedDeliveryActivity.job as JobResource),
			id: `job-${String(999 - index)}`,
			phase: index === 210 ? ('scanning' as const) : ('finished' as const)
		}));
		const pages: (string | undefined)[] = [];
		const jobs = await everyJob({
			list: ({ limit, before }) => {
				pages.push(before);
				const value = stored.filter((job) => !before || job.id < before).slice(0, limit);
				return Promise.resolve({ ok: true, value });
			}
		});
		expect(jobs).toEqual(stored);
		expect(jobs.filter(running)).toHaveLength(1);
		expect(pages).toEqual([undefined, 'job-900', 'job-800']);
	});
});

import type { LabelloApi } from '#lib/api/client.js';
import type { JobResource } from '#lib/api/contract.js';
import { unwrap } from '#lib/api/errors.js';
import type { GlyphState } from '#lib/components/ui/state/index.js';

/** A job's state word and shape; a ready export past its expiry is expired. */
export function jobState(job: JobResource, now = Date.now()): { key: string; glyph: GlyphState } {
	if (job.outcome === 'completed') {
		const expires = 'export' in job.payload ? Date.parse(job.payload.export.expiresAt) : NaN;
		if (expires <= now) return { key: 'expired', glyph: 'excluded' };
		return { key: 'completed', glyph: 'complete' };
	}
	if (job.outcome === 'cancelled') return { key: 'cancelled', glyph: 'excluded' };
	if (job.outcome) return { key: job.outcome, glyph: 'danger' };
	if (job.phase === 'cancelPending') return { key: 'cancelPending', glyph: 'pending' };
	return { key: job.phase, glyph: job.phase === 'queued' ? 'pending' : 'progress' };
}

export const running = (job: JobResource) => job.phase !== 'finished';

/** This dataset's jobs of one kind, newest first as the server lists them. */
export function datasetJobs(
	jobs: readonly JobResource[] | undefined,
	datasetId: string,
	kind: JobResource['kind']
): JobResource[] {
	return (jobs ?? []).filter((job) => job.kind === kind && job.dataset === datasetId);
}

const pageSize = 100;

/**
 * Every job the account may see. The server orders jobs by ID, not by state or
 * age, so a running one can be on any page.
 */
export async function everyJob(
	jobs: Pick<LabelloApi['jobs'], 'list'>,
	kind?: JobResource['kind']
): Promise<JobResource[]> {
	const all: JobResource[] = [];
	for (;;) {
		const page = unwrap(
			await jobs.list({
				...(kind && { kind }),
				limit: pageSize,
				...(all.length && { before: all.at(-1)!.id })
			})
		);
		all.push(...page);
		if (page.length < pageSize) return all;
	}
}

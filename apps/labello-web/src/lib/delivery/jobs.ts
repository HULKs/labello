import type { QueryClient } from '@tanstack/svelte-query';
import type { LabelloApi } from '#lib/api/client.js';
import type { JobResource } from '#lib/api/contract.js';
import { statusOf, unwrap } from '#lib/api/errors.js';
import { queryKeys } from '#lib/query.js';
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
type Reads = Pick<LabelloApi['jobs'], 'list' | 'get'>;

const readPage = async (jobs: Reads, before?: string) =>
	unwrap(await jobs.list({ limit: pageSize, ...(before && { before }) }));

/** Every job the account may see, page by page. */
async function scan(jobs: Reads): Promise<JobResource[]> {
	const all: JobResource[] = [];
	for (;;) {
		const page = await readPage(jobs, all.at(-1)?.id);
		all.push(...page);
		if (page.length < pageSize) return all;
	}
}

/**
 * `known`, brought up to date with its first page and the running jobs beyond
 * it. The server lists jobs by descending ID, so what the page doesn't reach
 * keeps its place.
 */
async function update(jobs: Reads, known: () => JobResource[]): Promise<JobResource[]> {
	const page = await readPage(jobs);
	if (page.length < pageSize) return page;
	const last = page.at(-1)!.id;
	const older = known().filter((job) => job.id < last);
	const read = await Promise.all(
		older.filter(running).map(async (job) => {
			const answer = await jobs.get(job.id);
			// Gone jobs leave the list; one that can't be read now keeps its last state.
			return {
				id: job.id,
				job: answer.ok ? answer.value : statusOf(answer.failure) === 404 ? null : job
			};
		})
	);
	return [
		...page,
		...older.flatMap((job) => {
			const fresh = read.find((entry) => entry.id === job.id);
			return fresh ? (fresh.job ? [fresh.job] : []) : [job];
		})
	];
}

const listKey = (userId: string) => [...queryKeys.jobs(userId), 'list'];

/** The account's jobs, shared by the header and every panel: one full scan, then small updates. */
export function jobsQuery(jobs: Reads, userId: string) {
	return {
		queryKey: listKey(userId),
		queryFn: ({ client }: { client: QueryClient }) => {
			const known = () => client.getQueryData<JobResource[]>(listKey(userId));
			return known() ? update(jobs, () => known() ?? []) : scan(jobs);
		},
		enabled: !!userId
	};
}

/** A job this tab just started joins the list at once. */
export function rememberJob(client: QueryClient, userId: string, job: JobResource): void {
	client.setQueryData<JobResource[]>(
		listKey(userId),
		(list) => list && [job, ...list.filter((entry) => entry.id !== job.id)]
	);
}

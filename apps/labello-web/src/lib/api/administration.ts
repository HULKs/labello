/**
 * Dataset administration: in-place conversion (package 34) and the resources
 * the admin sections edit (package 40), typed by the generated contract.
 */
import type { Client } from 'openapi-fetch';
import type {
	ConversionPreview,
	ConvertTask,
	JobResource,
	LabelloPaths,
	StartConversion
} from './contract.js';
import { listOf, shaped } from './shape.js';
import { settle, type ApiResult } from './settle.js';

type Watch = <T>(pending: Promise<ApiResult<T>>) => Promise<ApiResult<T>>;

const decodePreview = shaped<ConversionPreview>('conversion preview', {
	images: 'number',
	pending: 'number',
	annotated: 'number',
	excluded: 'number',
	outstanding: 'number',
	conflicts: 'number',
	blockers: 'array',
	revision: 'string'
});
const decodeJob = shaped<JobResource>('job', {
	id: 'string',
	kind: 'string',
	phase: 'string',
	cancelable: 'boolean',
	payload: 'object',
	progress: 'object'
});
const decodeJobs = listOf('job list', decodeJob);

export interface Administration {
	conversions: {
		/** Counts, blockers and the revision a start has to name. */
		dryRun(task: ConvertTask): Promise<ApiResult<ConversionPreview>>;
		/** 409 `staleRevision` when the selection or dataset changed since the dry run. */
		start(body: StartConversion): Promise<ApiResult<JobResource>>;
		/** The account's conversion jobs, newest first. */
		runs(): Promise<ApiResult<JobResource[]>>;
		cancel(jobId: string): Promise<ApiResult<JobResource>>;
	};
}

export function createAdministration(client: Client<LabelloPaths>, watched: Watch): Administration {
	return {
		conversions: {
			dryRun: (body) =>
				watched(settle(() => client.POST('/jobs/conversion/dry-run', { body }), decodePreview)),
			start: (body) => watched(settle(() => client.POST('/jobs/conversion', { body }), decodeJob)),
			runs: () =>
				watched(
					settle(
						() => client.GET('/jobs', { params: { query: { kind: 'conversion', limit: 50 } } }),
						decodeJobs
					)
				),
			cancel: (id) =>
				watched(
					settle(() => client.POST('/jobs/{id}/cancel', { params: { path: { id } } }), decodeJob)
				)
		}
	};
}

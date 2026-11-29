import { expect, it } from 'vitest';
import { recordedIngestActivity, type JobProgressEvent, type JobResource } from './contract.js';

type IngestActivity = { job: JobResource; event: JobProgressEvent };

function decodeRecordedActivity(value: unknown): asserts value is IngestActivity {
	const id = '00000000-0000-0000-0000-000000000000';
	const progress = { processed: 2, total: 5 };
	expect(value).toStrictEqual({
		job: {
			id,
			kind: 'ingest',
			dataset: 'ds',
			creator: 'creator',
			phase: 'scanning',
			progress,
			cancelable: true,
			outcome: null,
			recoverableAction: null,
			diagnosticsLink: `jobs/${id}/diagnostics`,
			payload: {
				ingest: {
					newImages: 0,
					duplicateFiles: 0,
					changedPaths: 0,
					detachedImages: 0,
					restoredImages: 0,
					unreadable: 0
				}
			}
		},
		event: { type: 'jobProgress', datasetId: 'ds', jobId: id, phase: 'scanning', progress }
	} satisfies IngestActivity);
}

it.each(['/', '/api/'])('decodes ingest activity under the %s API base', (base) => {
	decodeRecordedActivity(recordedIngestActivity);
	const { job } = recordedIngestActivity;
	const diagnostics = new URL(job.diagnosticsLink, new URL(base, 'http://labello.test'));
	expect(diagnostics.pathname).toBe(`${base}jobs/${job.id}/diagnostics`);
});

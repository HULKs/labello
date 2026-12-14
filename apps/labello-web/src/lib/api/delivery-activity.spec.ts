import { expect, it } from 'vitest';
import {
	recordedDeliveryActivity,
	type ExportPreview,
	type JobProgressEvent,
	type JobResource,
	type SnapshotRow
} from './contract.js';

it('resolves the export, its progress event and the summary-only snapshot row', () => {
	const { preview, job, event, catalogRow } = recordedDeliveryActivity;
	expect(preview).toMatchObject({
		includedImages: 1,
		objects: 0,
		omittedImages: 0,
		blockingImages: 0
	} satisfies Partial<ExportPreview>);
	expect(job).toMatchObject({
		kind: 'export',
		creator: 'admin',
		outcome: 'completed'
	} satisfies Partial<JobResource>);
	expect(event).toStrictEqual({
		type: 'jobProgress',
		jobId: job.id,
		datasetId: job.dataset,
		phase: 'finished',
		progress: job.progress
	} satisfies JobProgressEvent);
	expect(catalogRow).toStrictEqual({
		snapshotId: 'snapshot-job',
		createdAt: '2026-01-01T00:00:00+00:00',
		files: 5,
		totalBytes: '2048'
	} satisfies SnapshotRow);
	const url = new URL(job.diagnosticsLink, 'https://labello.test/api/');
	expect(url.pathname).toBe('/api/datasets/export/exports/export-job/diagnostics');
});

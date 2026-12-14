import { describe, expect, it } from 'vitest';
import {
	recordedSessionResponses,
	type DatasetSummary,
	type ErrorEnvelope,
	type SessionInfo
} from './contract.js';
import { decodeDatasets, decodeErrorEnvelope, decodeSessionInfo } from './decode.js';

/**
 * The consumer half of the session contract: the Rust test records real
 * responses into the shared fixture and fails on drift; this decodes the same
 * file with the generated types, so a change on either side fails a test.
 */
describe('recorded session and catalog responses', () => {
	const raw = recordedSessionResponses as Record<string, unknown>;

	it('decodes both sign-in answers as the generated SessionInfo', () => {
		for (const key of ['signedIn', 'localAdmin']) {
			const info: SessionInfo = decodeSessionInfo(raw[key]);
			expect(info.account.userId).toBe('local_admin');
			expect(info.canCreateDatasets).toBe(true);
			expect(info.csrfToken).toBe('csrf-placeholder');
		}
	});

	it('tells a missing session from an ended one', () => {
		const missing: ErrorEnvelope = decodeErrorEnvelope(raw.unauthenticated);
		const ended: ErrorEnvelope = decodeErrorEnvelope(raw.sessionExpired);
		expect(missing.code).toBe('unauthenticated');
		expect(ended.code).toBe('sessionExpired');
	});

	it('decodes the dataset catalog', () => {
		const datasets: DatasetSummary[] = decodeDatasets(raw.datasets);
		expect(datasets).toEqual([
			{
				datasetId: 'ds',
				name: 'Dataset',
				roles: ['annotator', 'reviewer', 'data_admin'],
				totalImages: 0
			}
		]);
	});
});

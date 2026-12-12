import { expect, it } from 'vitest';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { admin } from '#lib/strings/en.js';
import { createLabelloApi } from './client.js';
import { ContractMismatch } from './decode.js';
import { decodeQueueDiagnostics } from './queue-diagnostics.js';

async function sample() {
	const api = createLabelloApi({
		baseUrl: 'http://fixture.invalid/api',
		fetch: scenarioFetch('workbench')
	});
	const result = await api.queueDiagnostics('robots');
	if (!result.ok || result.value.status !== 'ready') throw new Error('Expected queue sample');
	return result.value.sample;
}

it('reads the admin queue and preserves only aggregate data in current and previous samples', async () => {
	const row = await sample();
	expect(row).toMatchObject({
		configuredReviewers: 2,
		oneWorkflowRemaining: 28,
		completeImages: 31,
		noIndependentReviewerImages: 2,
		observedCompletions: 9,
		medianAssignmentToCompletionSeconds: 2760,
		awaitingOverviewImages: 13,
		awaitingReviewImages: 17,
		reviewCapacityBlockedImages: 4,
		oldestEligibleSeconds: 12420,
		meanAfterSwitchSeconds: 38
	});
	const extra = { ...row, reviewerName: 'hidden', imageId: 'private' };
	expect(decodeQueueDiagnostics({ status: 'ready', sample: extra, userId: 'private' })).toEqual({
		status: 'ready',
		sample: row
	});
	for (const status of ['building', 'unavailable']) {
		expect(decodeQueueDiagnostics({ status, previous: extra })).toEqual({ status, previous: row });
		expect(decodeQueueDiagnostics({ status, previous: null })).toEqual({ status, previous: null });
	}
});

it('refuses missing, inconsistent, fractional and unsafe queue metrics', async () => {
	const row = await sample();
	for (const change of [
		{ sampledAt: 'bad' },
		{ configuredReviewers: undefined },
		{ oneWorkflowRemaining: -1 },
		{ reviewOnlyImages: 4.5 },
		{ observedCompletions: 25 },
		{ reviewCapacityBlockedImages: 18 },
		{ awaitingReviewImages: 1 },
		{ awaitingOverviewImages: 96 },
		{ meanAfterSwitchSeconds: -2 },
		{ medianAssignmentToCompletionSeconds: 0.5 },
		{ oldestEligibleSeconds: '12' },
		{ noIndependentReviewerImages: 7 },
		{ unassessedReviewImages: 5 },
		{ observedSwitches: row.observedDisplays },
		{ observedActiveMillis: 0xffff_ffff + 1 },
		{ meanCompletionSeconds: null },
		{ oldestReviewSeconds: '12' }
	]) {
		expect(() =>
			decodeQueueDiagnostics({ status: 'ready', sample: { ...row, ...change } })
		).toThrow(ContractMismatch);
	}
	expect(() => decodeQueueDiagnostics({ status: 'ready' })).toThrow(ContractMismatch);
	expect(() => decodeQueueDiagnostics({ status: 'waiting' })).toThrow(ContractMismatch);
});

it('distinguishes no timing data from a measured zero and uses milliseconds for active hours', () => {
	const copy = admin.queueDiagnostics;
	expect(copy.rate(0, 0)).toBe('No data');
	expect(copy.rate(0, 60_000)).toBe('0.0');
	expect(copy.rate(3, 7_200_000)).toBe('1.5');
	expect(copy.elapsed(null)).toBe('No data');
	expect(copy.elapsed(0)).toBe('0 s');
	expect(copy.elapsed(4230)).toBe('1 h 10 min');
});

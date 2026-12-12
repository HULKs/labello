import type { QueueDiagnostics, QueueDiagnosticsSample } from './contract.js';
import { ContractMismatch } from './decode.js';
import { shaped } from './shape.js';

const what = 'queue diagnostics';
const envelope = shaped<Record<string, unknown>>(what, { status: 'string' });
const sample = shaped<Record<string, unknown>>(what, { sampledAt: 'string' });

function decodeSample(value: unknown): QueueDiagnosticsSample {
	const row = sample(value);
	const count = (key: keyof QueueDiagnosticsSample) => {
		const n = row[key];
		if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 0xffff_ffff)
			throw new ContractMismatch(what);
		return n;
	};
	const duration = (key: keyof QueueDiagnosticsSample) => (row[key] == null ? null : count(key));
	const sampledAt = row.sampledAt;
	if (typeof sampledAt !== 'string' || !Number.isFinite(Date.parse(sampledAt)))
		throw new ContractMismatch(what);

	// Only the documented aggregates enter the account-scoped cache.
	const result = {
		sampledAt,
		configuredReviewers: count('configuredReviewers'),
		approvalWorkflows: count('approvalWorkflows'),
		enabledWorkflows: count('enabledWorkflows'),
		indexedImages: count('indexedImages'),
		completeImages: count('completeImages'),
		reviewOnlyImages: count('reviewOnlyImages'),
		oneWorkflowRemaining: count('oneWorkflowRemaining'),
		repairImages: count('repairImages'),
		outsideFullCoverage: count('outsideFullCoverage'),
		unknownImages: count('unknownImages'),
		lastReviewImages: count('lastReviewImages'),
		awaitingReviewImages: count('awaitingReviewImages'),
		reviewCapacityBlockedImages: count('reviewCapacityBlockedImages'),
		awaitingOverviewImages: count('awaitingOverviewImages'),
		oldestEligibleSeconds: duration('oldestEligibleSeconds'),
		medianAssignmentToCompletionSeconds: duration('medianAssignmentToCompletionSeconds'),
		observedCompletions: count('observedCompletions'),
		meanAfterSwitchSeconds: duration('meanAfterSwitchSeconds'),
		noIndependentReviewerImages: count('noIndependentReviewerImages'),
		unassessedReviewImages: count('unassessedReviewImages'),
		timedCompletions: count('timedCompletions'),
		meanCompletionSeconds: duration('meanCompletionSeconds'),
		completedTodayUtc: count('completedTodayUtc'),
		oldestReviewSeconds: duration('oldestReviewSeconds'),
		oldestOverviewSeconds: duration('oldestOverviewSeconds'),
		observedDisplays: count('observedDisplays'),
		observedSwitches: count('observedSwitches'),
		observedActiveMillis: count('observedActiveMillis'),
		suggestionsFollowed: count('suggestionsFollowed'),
		suggestionsDeclined: count('suggestionsDeclined'),
		displacedReservations: count('displacedReservations')
	};
	if (
		result.approvalWorkflows > result.enabledWorkflows ||
		result.completeImages +
			result.outsideFullCoverage +
			result.unknownImages +
			result.reviewOnlyImages +
			result.repairImages >
			result.indexedImages ||
		result.oneWorkflowRemaining + result.completeImages > result.indexedImages ||
		result.lastReviewImages > Math.min(result.reviewOnlyImages, result.oneWorkflowRemaining) ||
		result.noIndependentReviewerImages + result.unassessedReviewImages > result.lastReviewImages ||
		result.awaitingReviewImages < result.reviewOnlyImages ||
		result.awaitingReviewImages > result.indexedImages - result.completeImages ||
		result.reviewCapacityBlockedImages > result.awaitingReviewImages ||
		result.reviewCapacityBlockedImages < result.noIndependentReviewerImages ||
		result.awaitingOverviewImages > result.indexedImages - result.completeImages ||
		result.observedCompletions > result.timedCompletions ||
		(result.meanAfterSwitchSeconds !== null && !result.observedSwitches) ||
		(result.medianAssignmentToCompletionSeconds !== null && !result.completeImages) ||
		result.timedCompletions > result.completeImages ||
		result.completedTodayUtc > result.timedCompletions ||
		(result.timedCompletions === 0) !== (result.meanCompletionSeconds === null) ||
		result.observedSwitches > Math.max(0, result.observedDisplays - 1) ||
		result.observedSwitches > result.observedActiveMillis
	)
		throw new ContractMismatch(what);
	return result;
}

export function decodeQueueDiagnostics(value: unknown): QueueDiagnostics {
	const read = envelope(value);
	if (read.status === 'ready') return { status: read.status, sample: decodeSample(read.sample) };
	if (read.status === 'building' || read.status === 'unavailable')
		return {
			status: read.status,
			previous: read.previous == null ? null : decodeSample(read.previous)
		};
	throw new ContractMismatch(what);
}

import {
	recordedBoxObjectResponses,
	recordedCommandOutcomes,
	recordedWorkspaceResponses,
	type AcquireOutcome,
	type AnnotationCommandOutcome,
	type ClaimedOutcome,
	type ConfirmationReceipt,
	type ErrorEnvelope,
	type TakeoverResult,
	type WorkspaceOutcome
} from '#lib/api/contract.js';
import {
	ContractMismatch,
	decodeAcquireOutcome,
	decodeCommandOutcome,
	decodeErrorEnvelope,
	decodeReceipt,
	decodeTakeover,
	decodeWorkspaceOutcome
} from '#lib/api/decode.js';

export interface RecordedBoxObjectResponses {
	claimed: ClaimedOutcome;
	empty: Extract<AcquireOutcome, { outcome: 'empty' }>;
	blocked: Extract<AcquireOutcome, { outcome: 'blocked' }>;
	retryLater: Extract<AcquireOutcome, { outcome: 'retryLater' }>;
	conflict: ErrorEnvelope;
	duplicateReceipt: ConfirmationReceipt;
	errorEnvelope: ErrorEnvelope;
}

function outcome<K extends AcquireOutcome['outcome']>(
	value: unknown,
	kind: K
): Extract<AcquireOutcome, { outcome: K }> {
	const decoded = decodeAcquireOutcome(value);
	if (decoded.outcome !== kind) throw new ContractMismatch(`recorded ${kind} outcome`);
	return decoded as Extract<AcquireOutcome, { outcome: K }>;
}

/** Decode the Rust-recorded responses; drift in either direction fails loudly. */
export function decodeRecordedResponses(value: unknown): RecordedBoxObjectResponses {
	if (typeof value !== 'object' || value === null) throw new ContractMismatch('recorded responses');
	const raw = value as Record<string, unknown>;
	return {
		claimed: outcome(raw.claimed, 'claimed'),
		empty: outcome(raw.empty, 'empty'),
		blocked: outcome(raw.blocked, 'blocked'),
		retryLater: outcome(raw.retryLater, 'retryLater'),
		conflict: decodeErrorEnvelope(raw.conflict),
		duplicateReceipt: decodeReceipt(raw.duplicateReceipt),
		errorEnvelope: decodeErrorEnvelope(raw.errorEnvelope)
	};
}

export const recorded: RecordedBoxObjectResponses = decodeRecordedResponses(
	recordedBoxObjectResponses
);

export interface RecordedWorkspaceResponses {
	claimed: Extract<WorkspaceOutcome, { outcome: 'claimed' }>;
	otherTab: Extract<WorkspaceOutcome, { outcome: 'claimed' }>;
	takeover: TakeoverResult;
	receipt: ConfirmationReceipt;
}

function claimedWork(value: unknown): Extract<WorkspaceOutcome, { outcome: 'claimed' }> {
	const decoded = decodeWorkspaceOutcome(value);
	if (decoded.outcome !== 'claimed') throw new ContractMismatch('recorded workspace claim');
	return decoded;
}

/** Decode the workspace responses the Rust workflow item test recorded. */
export function decodeRecordedWorkspace(value: unknown): RecordedWorkspaceResponses {
	if (typeof value !== 'object' || value === null) throw new ContractMismatch('recorded workspace');
	const raw = value as Record<string, unknown>;
	return {
		claimed: claimedWork(raw.claimed),
		otherTab: claimedWork(raw.otherTab),
		takeover: decodeTakeover(raw.takeover),
		receipt: decodeReceipt(raw.receipt)
	};
}

export const recordedWork: RecordedWorkspaceResponses = decodeRecordedWorkspace(
	recordedWorkspaceResponses
);

export interface RecordedCommandOutcomes {
	committed: Extract<AnnotationCommandOutcome, { outcome: 'committed' }>;
	confirmed: Extract<AnnotationCommandOutcome, { outcome: 'confirmed' }>;
	confirmedRetry: Extract<AnnotationCommandOutcome, { outcome: 'confirmed' }>;
	requiresUpgradedDataset: Extract<AnnotationCommandOutcome, { outcome: 'blocked' }>;
}

function commandOutcome<K extends AnnotationCommandOutcome['outcome']>(
	value: unknown,
	kind: K
): Extract<AnnotationCommandOutcome, { outcome: K }> {
	const decoded = decodeCommandOutcome(value);
	if (decoded.outcome !== kind) throw new ContractMismatch(`recorded ${kind} command`);
	return decoded as Extract<AnnotationCommandOutcome, { outcome: K }>;
}

export function decodeRecordedCommands(value: unknown): RecordedCommandOutcomes {
	if (typeof value !== 'object' || value === null) throw new ContractMismatch('recorded commands');
	const raw = value as Record<string, unknown>;
	return {
		committed: commandOutcome(raw.committed, 'committed'),
		confirmed: commandOutcome(raw.confirmed, 'confirmed'),
		confirmedRetry: commandOutcome(raw.confirmedRetry, 'confirmed'),
		requiresUpgradedDataset: commandOutcome(raw.requiresUpgradedDataset, 'blocked')
	};
}

export const recordedCommands: RecordedCommandOutcomes =
	decodeRecordedCommands(recordedCommandOutcomes);

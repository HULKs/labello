import {
	recordedBoxObjectResponses,
	type AcquireOutcome,
	type ClaimedOutcome,
	type ConfirmationReceipt,
	type ErrorEnvelope
} from '#lib/api/contract.js';
import {
	ContractMismatch,
	decodeAcquireOutcome,
	decodeErrorEnvelope,
	decodeReceipt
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

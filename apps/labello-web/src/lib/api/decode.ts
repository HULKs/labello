import type {
	AcquireOutcome,
	BoxObjectItem,
	ClaimBlockReason,
	ConfirmationReceipt,
	ErrorCode,
	ErrorEnvelope,
	ObjectSource
} from './contract.js';

/** A response that does not match the generated contract. */
export class ContractMismatch extends Error {
	constructor(what: string) {
		super(`Response does not match the ${what} contract`);
		this.name = 'ContractMismatch';
	}
}

type Json = Record<string, unknown>;

function record(value: unknown, what: string): Json {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new ContractMismatch(what);
	}
	return value as Json;
}

function text(value: unknown, what: string): string {
	if (typeof value !== 'string') throw new ContractMismatch(what);
	return value;
}

function member<T extends string>(value: unknown, members: Record<T, true>, what: string): T {
	if (typeof value !== 'string' || !Object.hasOwn(members, value)) {
		throw new ContractMismatch(what);
	}
	return value as T;
}

// Records keyed by the generated unions: adding a member in Rust fails the
// TypeScript check until the client decides how to present it.
const blockReasons: Record<ClaimBlockReason, true> = {
	imbalanceLimit: true,
	reservationLimit: true,
	overviewLimit: true,
	preparationFailed: true,
	workflowDisabled: true,
	legacyPassRequiresMigration: true
};

const errorCodes: Record<ErrorCode, true> = {
	validation: true,
	sessionExpired: true,
	csrfFailure: true,
	methodNotAllowed: true,
	payloadTooLarge: true,
	archiveTooLarge: true,
	unsupportedFocusRule: true,
	staleInspectionCursor: true,
	staleInspectionSequence: true,
	busy: true,
	unauthenticated: true,
	forbidden: true,
	notFound: true,
	conflict: true,
	internalError: true
};

function textMap(value: unknown, what: string): Record<string, string> {
	const entries = Object.entries(record(value, what));
	return Object.fromEntries(entries.map(([key, entry]) => [key, text(entry, what)]));
}

function objectSource(value: unknown): ObjectSource {
	const source = record(value, 'object source');
	switch (source.kind) {
		case 'annotation':
			return { kind: 'annotation', annotationId: text(source.annotationId, 'object source') };
		case 'prelabel':
			return { kind: 'prelabel', suggestionId: text(source.suggestionId, 'object source') };
		case 'migration':
			return { kind: 'migration', objectGroupId: text(source.objectGroupId, 'object source') };
		default:
			throw new ContractMismatch('object source');
	}
}

export function decodeBoxObjectItem(value: unknown): BoxObjectItem {
	const item = record(value, 'box object item');
	return {
		assignmentId: text(item.assignmentId, 'box object item'),
		imageId: text(item.imageId, 'box object item'),
		taskId: text(item.taskId, 'box object item'),
		revision: text(item.revision, 'box object item'),
		source: objectSource(item.source)
	};
}

export function decodeAcquireOutcome(value: unknown): AcquireOutcome {
	const outcome = record(value, 'acquisition outcome');
	switch (outcome.outcome) {
		case 'claimed':
			return { outcome: 'claimed', ...decodeBoxObjectItem(outcome) };
		case 'empty':
			return { outcome: 'empty' };
		case 'retryLater':
			return { outcome: 'retryLater' };
		case 'blocked':
			return {
				outcome: 'blocked',
				reason: member(outcome.reason, blockReasons, 'blocked reason')
			};
		default:
			throw new ContractMismatch('acquisition outcome');
	}
}

export function decodeReceipt(value: unknown): ConfirmationReceipt {
	const receipt = record(value, 'confirmation receipt');
	return {
		eventId: text(receipt.eventId, 'confirmation receipt'),
		operationId: text(receipt.operationId, 'confirmation receipt')
	};
}

export function decodeErrorEnvelope(value: unknown): ErrorEnvelope {
	const envelope = record(value, 'error envelope');
	const fieldErrors = envelope.fieldErrors;
	if (!Array.isArray(fieldErrors)) throw new ContractMismatch('error envelope');
	return {
		code: member(envelope.code, errorCodes, 'error code'),
		message: text(envelope.message, 'error envelope'),
		requestId: text(envelope.requestId, 'error envelope'),
		fieldErrors: fieldErrors.map((entry) => {
			const field = record(entry, 'field error');
			return {
				path: text(field.path, 'field error'),
				code: text(field.code, 'field error'),
				params: textMap(field.params, 'field error')
			};
		})
	};
}

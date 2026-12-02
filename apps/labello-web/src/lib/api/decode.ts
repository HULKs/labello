import type {
	AcquireOutcome,
	AuthOptions,
	BoxObjectItem,
	BuildIdentity,
	ClaimBlockReason,
	ConfirmationReceipt,
	DatasetRole,
	DatasetSummary,
	ErrorCode,
	ErrorEnvelope,
	ObjectSource,
	SessionEvent,
	SessionInfo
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

function flag(value: unknown, what: string): boolean {
	if (typeof value !== 'boolean') throw new ContractMismatch(what);
	return value;
}

function optionalText(value: unknown, what: string): string | null {
	if (value === null || value === undefined) return null;
	return text(value, what);
}

export function decodeAuthOptions(value: unknown): AuthOptions {
	const options = record(value, 'auth options');
	return {
		githubOauth: flag(options.githubOauth, 'auth options'),
		localAdminLogin: flag(options.localAdminLogin, 'auth options')
	};
}

/** The CSRF value stays in memory; nothing here logs or stores it. */
export function decodeSessionInfo(value: unknown): SessionInfo {
	const session = record(value, 'session');
	const account = record(session.account, 'session account');
	const csrfToken = text(session.csrfToken, 'session');
	if (!csrfToken) throw new ContractMismatch('session');
	return {
		account: {
			userId: text(account.userId, 'session account'),
			displayName: text(account.displayName, 'session account'),
			githubLogin: optionalText(account.githubLogin, 'session account'),
			githubUserId: optionalText(account.githubUserId, 'session account'),
			createdAt: text(account.createdAt, 'session account'),
			updatedAt: text(account.updatedAt, 'session account')
		},
		canCreateDatasets: flag(session.canCreateDatasets, 'session'),
		prelabelAvailable: flag(session.prelabelAvailable, 'session'),
		csrfToken
	};
}

const datasetRoles: Record<DatasetRole, true> = {
	annotator: true,
	reviewer: true,
	adjudicator: true,
	data_admin: true
};

export function decodeDatasets(value: unknown): DatasetSummary[] {
	if (!Array.isArray(value)) throw new ContractMismatch('dataset list');
	return value.map((entry) => {
		const dataset = record(entry, 'dataset summary');
		if (!Array.isArray(dataset.roles)) throw new ContractMismatch('dataset summary');
		const totalImages = dataset.totalImages;
		if (typeof totalImages !== 'number' || !Number.isSafeInteger(totalImages) || totalImages < 0) {
			throw new ContractMismatch('dataset summary');
		}
		return {
			datasetId: text(dataset.datasetId, 'dataset summary'),
			name: text(dataset.name, 'dataset summary'),
			roles: dataset.roles.map((role) => member(role, datasetRoles, 'dataset role')),
			totalImages
		};
	});
}

export function decodeBuildIdentity(value: unknown): BuildIdentity {
	const build = record(value, 'build identity');
	if (!('releaseTag' in build) || !('sourceCommit' in build)) {
		throw new ContractMismatch('build identity');
	}
	return {
		releaseTag: optionalText(build.releaseTag, 'build identity'),
		sourceCommit: optionalText(build.sourceCommit, 'build identity')
	};
}

// Every event kind the stream can carry. A new kind in Rust fails the
// TypeScript check here until the shell decides what it invalidates.
const sessionEventTypes: Record<SessionEvent['type'], true> = {
	resync: true,
	datasetChanged: true,
	datasetJobsChanged: true,
	jobProgress: true,
	importProgress: true,
	importsChanged: true,
	preferencesChanged: true,
	heartbeat: true
};

/**
 * Decode one stream frame. Only the type is checked strictly; kind-specific
 * payloads are read by their consumers, which decode their own fields.
 * Returns `undefined` for anything the contract does not describe.
 */
export function decodeSessionEvent(data: string): SessionEvent | undefined {
	let value: unknown;
	try {
		value = JSON.parse(data);
	} catch {
		return undefined;
	}
	if (typeof value !== 'object' || value === null) return undefined;
	const { type, datasetId } = value as Record<string, unknown>;
	if (typeof type !== 'string' || !Object.hasOwn(sessionEventTypes, type)) return undefined;
	if ((type === 'datasetChanged' || type === 'datasetJobsChanged') && typeof datasetId !== 'string')
		return undefined;
	return value as SessionEvent;
}

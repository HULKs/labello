import type { ErrorCode } from './contract.js';
import type { ApiFailure, ApiResult } from './settle.js';

/** A failed read, thrown inside query functions so TanStack Query keeps the failure. */
export class ApiError extends Error {
	constructor(readonly failure: ApiFailure) {
		super(failure.kind);
		this.name = 'ApiError';
	}
}

export function unwrap<T>(result: ApiResult<T>): T {
	if (result.ok) return result.value;
	throw new ApiError(result.failure);
}

export function failureOf(error: unknown): ApiFailure | undefined {
	return error instanceof ApiError ? error.failure : undefined;
}

export function rejectedWith(failure: ApiFailure | undefined, code: ErrorCode): boolean {
	return failure?.kind === 'rejected' && failure.envelope.code === code;
}

export function statusOf(failure: ApiFailure | undefined): number | undefined {
	return failure && 'status' in failure ? failure.status : undefined;
}

/** A stale-revision conflict: the server's preview changed under the panel. */
export function staleRevision(failure: ApiFailure | undefined): boolean {
	return (
		failure?.kind === 'rejected' &&
		failure.status === 409 &&
		failure.envelope.fieldErrors.some(
			(field) => field.code === 'staleRevision' || field.code === 'sourceChanged'
		)
	);
}

/**
 * Whether a command may have taken effect although it failed: no answer, or
 * one that is not the server's own (a proxy's error page, a cut-off body).
 */
export function outcomeUnknown(failure: ApiFailure): boolean {
	return (
		failure.kind === 'unreachable' ||
		(failure.kind === 'unexpected' && (failure.status < 400 || failure.status >= 500))
	);
}

/**
 * Whether a refusal of a command sent `again` proves that its first, unanswered
 * attempt did nothing either. One for who is asking, or for now, does not.
 */
export function refusedAgain(failure: ApiFailure): boolean {
	const status = statusOf(failure) ?? 0;
	return !outcomeUnknown(failure) && status < 500 && ![401, 403, 429].includes(status);
}

/** A fresh identity for an operation the server deduplicates. */
export function newOperationId(): string {
	return crypto.randomUUID();
}

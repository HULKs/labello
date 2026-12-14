import type { ApiFailure } from '#lib/api/client.js';
import { work as copy } from '#lib/strings/en.js';

/** Title, body and request reference for a failed workflow request. */
export function failureNotice(failure: ApiFailure): {
	title: string;
	body: string;
	reference: string | undefined;
} {
	if (failure.kind === 'rejected') {
		return {
			...copy.rejected[failure.envelope.code],
			reference: copy.reference(failure.envelope.requestId)
		};
	}
	if (failure.kind === 'unreachable') return { ...copy.unreachable, reference: undefined };
	return { title: copy.rejected.internalError.title, body: copy.unexpected, reference: undefined };
}

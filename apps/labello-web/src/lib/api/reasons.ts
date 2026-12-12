/**
 * Saved workflow reasons of an image: why work came back, and what reviewers
 * said. Source: the legacy `GET /datasets/{id}/images/{image}/reasons` route
 * (any role), outside the generated contract, decoded at the trust boundary.
 */
import { ContractMismatch } from './decode.js';

export interface WorkflowReason {
	eventId: string;
	timestamp: string;
	action: string;
	/** The author's GitHub handle, or their user ID. */
	author: string;
	taskId: string | null;
	annotationId: string | null;
	text: string | null;
	/** The reason applies to the round now open, and nothing replaced it. */
	current: boolean;
}

const optional = (value: unknown) => (typeof value === 'string' ? value : null);

export function decodeReasons(value: unknown): WorkflowReason[] {
	if (!Array.isArray(value)) throw new ContractMismatch('workflow reasons');
	return value.map((entry: unknown) => {
		const reason = entry as Record<string, unknown> | null;
		if (
			!reason ||
			typeof reason.eventId !== 'string' ||
			typeof reason.timestamp !== 'string' ||
			typeof reason.action !== 'string' ||
			typeof reason.actorUserId !== 'string'
		)
			throw new ContractMismatch('workflow reason');
		const login = optional((reason.author as Record<string, unknown> | null)?.githubLogin);
		return {
			eventId: reason.eventId,
			timestamp: reason.timestamp,
			action: reason.action,
			author: login ? `@${login}` : reason.actorUserId,
			taskId: optional(reason.taskId),
			annotationId: optional(reason.annotationId),
			text: optional(reason.text),
			current: reason.currentRound === true && reason.superseded !== true
		};
	});
}

const fromReview = new Set([
	'review_comment',
	'review_revision_comment',
	'reviewer_correction',
	'work_returned_to_review'
]);

/** What reviewers said about this workflow (and object), newest first. */
export function reviewFeedback(
	reasons: readonly WorkflowReason[] | undefined,
	taskId: string,
	annotationId: string | undefined
): WorkflowReason[] {
	return (reasons ?? [])
		.filter(
			(reason) =>
				reason.current &&
				!!reason.text &&
				fromReview.has(reason.action) &&
				reason.taskId === taskId &&
				(!annotationId || !reason.annotationId || reason.annotationId === annotationId)
		)
		.toReversed();
}

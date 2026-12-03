/**
 * Review rules the workspace applies to the reviewer's local draft (package
 * 33): what the comparison shows, which blocker the server reports for an
 * action, and the comment budget. The server stays the authority; these only
 * decide what to show before a command is sent.
 */
import type {
	ConversionGuide,
	DispositionProposal,
	EditorAnnotation,
	OriginalDisposition,
	ReviewAction,
	ReviewBlock,
	ReviewWorkspace
} from '#lib/api/contract.js';
import type { WorkContent } from './content.js';
import { annotationChanges, withChanges } from './scene/types.js';

/** The whole-submission comment budget in UTF-8 bytes (REV-15). */
export const commentLimit = 2000;

const encoder = new TextEncoder();
export const utf8Length = (text: string): number => encoder.encode(text).length;

/** Review content: the reviewer's changes and comment. */
export type ReviewContent = Extract<WorkContent, { kind: 'review' }>;

/** A correction needs a change; a comment alone never rejects (REV-16). */
export const hasCorrection = (local: WorkContent | undefined): boolean =>
	local?.kind === 'review' && local.changes.length > 0;

/**
 * Why the server would refuse `action` now, if it would. Blockers that only
 * restate the saved draft (`noSubstantiveChanges`, `pendingChanges`) are
 * left to the local draft, which may be newer than the projection.
 */
export function reviewBlock(
	review: ReviewWorkspace | null | undefined,
	action: ReviewAction
): ReviewBlock | undefined {
	const blocked = review?.operations.find((operation) => operation.action === action)?.blocked;
	if (!blocked || blocked === 'noSubstantiveChanges' || blocked === 'pendingChanges')
		return undefined;
	return blocked;
}

/** The comparison's input from the local draft, not only the saved one. */
export function localProposal(
	annotations: readonly EditorAnnotation[],
	review: ReviewWorkspace,
	local: WorkContent | undefined,
	guides: readonly ConversionGuide[] = []
): Pick<ReviewWorkspace, 'changes' | 'proposal' | 'dispositions'> {
	if (local?.kind !== 'review')
		return {
			changes: review.changes,
			proposal: review.proposal,
			dispositions: review.dispositions
		};
	const replaced = proposedDispositions(local);
	const excluded = new Set(
		review.dispositions.flatMap((entry) =>
			entry.status.kind === 'annotated' && replaced.get(entry.objectGroupId)?.kind === 'exclude'
				? [entry.status.annotationId]
				: []
		)
	);
	const proposal = withChanges(annotations, annotationChanges(local))
		.annotations.filter((entry) => !excluded.has(entry.annotationId))
		.map(({ annotationId, classId, geometry }) => ({ annotationId, classId, geometry }));
	for (const guide of guides) {
		const posed = replaced.get(guide.disposition.objectGroupId);
		if (posed?.kind !== 'skeleton') continue;
		proposal.push({
			annotationId: guide.outputId,
			classId: guide.annotation.classId,
			geometry: posed.geometry
		});
	}
	return {
		changes: local.changes,
		proposal,
		dispositions: review.dispositions
	};
}

/** The local draft's replacement for a converted box, by its object group. */
export function proposedDispositions(
	local: WorkContent | undefined
): Map<string, DispositionProposal> {
	return new Map(
		local?.kind === 'review'
			? local.changes.flatMap((change) =>
					change.kind === 'disposition' ? [[change.objectGroupId, change.replacement]] : []
				)
			: []
	);
}

/**
 * The draft with a box's disposition replaced, or back as submitted. An
 * excluded object carries no other change: its pose is removed with it.
 */
export function withDisposition(
	local: ReviewContent,
	disposition: OriginalDisposition,
	replacement: DispositionProposal | undefined
): ReviewContent {
	const { status, objectGroupId } = disposition;
	const annotated = status.kind === 'annotated' ? status.annotationId : undefined;
	const changes = local.changes.filter((change) =>
		change.kind === 'disposition'
			? change.objectGroupId !== objectGroupId
			: !replacement || change.change.annotationId !== annotated
	);
	if (replacement)
		changes.push({
			kind: 'disposition',
			objectGroupId,
			expectedVersion: disposition.version,
			replacement
		});
	return { ...local, changes };
}

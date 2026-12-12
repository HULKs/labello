/**
 * The review comparison scene (decision 06 REV-11, A5), built from the
 * package 10 review projection: the original submission (the editor's
 * annotations), the proposal and its structured change list. The change
 * list drives the statuses and the words; the proposal is the authoritative
 * proposed set. Nothing is diffed on the client except to describe a change.
 */
import type {
	DispositionProposal,
	EditorAnnotation,
	EditorGeometry,
	OriginalDisposition,
	ReviewWorkspace
} from '#lib/api/contract.js';
import { canvas as canvasCopy, comparison as copy } from '#lib/strings/en.js';
import type { Rect } from '../geometry.js';
import {
	comparisonKind,
	comparisonKinds,
	type ChangeWords,
	type ComparisonKind,
	type DecodeContext,
	type DrawableGeometry
} from './kinds.js';

export type ObjectStatus = 'unchanged' | 'added' | 'edited' | 'removed';

export interface SceneObject {
	id: string;
	classId: string;
	name: string;
	status: ObjectStatus;
	/** The submission's geometry, decoded for drawing. */
	original?: DrawableGeometry;
	/** The proposal's geometry, decoded for drawing. */
	proposed?: DrawableGeometry;
	/** Geometry the client cannot decode (unknown kind or pin): listed, never drawn. */
	unreadable: boolean;
}

export type ChangeKind = 'added' | 'edited' | 'removed' | 'disposition';

export interface ChangeEntry {
	key: string;
	kind: ChangeKind;
	/** The scene object the change is about, when it has one to show. */
	objectId?: string;
	name: string;
	words: ChangeWords;
}

export interface ComparisonScene {
	objects: SceneObject[];
	changes: ChangeEntry[];
}

export interface ComparisonInput {
	/** The original submission: `AnnotationEditor.annotations`. */
	originals: readonly EditorAnnotation[];
	guideNumbers?: ReadonlyMap<string, number>;
	review: Pick<ReviewWorkspace, 'changes' | 'proposal' | 'dispositions'>;
}

function decode(
	geometry: EditorGeometry | undefined,
	context: DecodeContext,
	kinds: readonly ComparisonKind[]
): { drawable?: DrawableGeometry; unreadable: boolean } {
	if (!geometry) return { unreadable: false };
	const drawable = comparisonKind(geometry, kinds)?.decode(geometry, context);
	return { drawable, unreadable: !drawable };
}

function dispositionLabel(status: OriginalDisposition['status'] | undefined): string {
	if (!status) return copy.disposition.pending;
	return copy.disposition[status.kind];
}

function proposalLabel(
	proposal: DispositionProposal,
	context: DecodeContext,
	kinds: readonly ComparisonKind[]
): string {
	if (proposal.kind === 'exclude')
		return copy.disposition.exclude(copy.disposition.reasons[proposal.reason]);
	const decoded = decode(proposal.geometry, context, kinds).drawable;
	const kind = comparisonKind(proposal.geometry, kinds);
	const words = decoded && kind ? kind.describe(undefined, decoded, context).detail : '';
	return words ? `${copy.disposition.skeleton}, ${words}` : copy.disposition.skeleton;
}

/** Structural equality of wire values, independent of object key order. */
function sameValue(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const left = a as Record<string, unknown>;
	const right = b as Record<string, unknown>;
	const keys = Object.keys(left);
	if (keys.length !== Object.keys(right).length) return false;
	return keys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]));
}

function sameContent(
	before: Pick<EditorAnnotation, 'classId' | 'geometry'>,
	after: Pick<EditorAnnotation, 'classId' | 'geometry'>
): boolean {
	return before.classId === after.classId && sameValue(before.geometry, after.geometry);
}

export function comparisonScene(
	input: ComparisonInput,
	context: DecodeContext,
	className: (classId: string) => string | undefined,
	kinds: readonly ComparisonKind[] = comparisonKinds
): ComparisonScene {
	const originals = new Map(
		input.originals.map((annotation) => [annotation.annotationId, annotation])
	);
	const proposals = new Map(
		input.review.proposal.map((proposed) => [proposed.annotationId, proposed])
	);
	const order = [
		...input.originals.map((annotation) => annotation.annotationId),
		...input.review.proposal
			.map((proposed) => proposed.annotationId)
			.filter((id) => !originals.has(id))
	];
	const changed = new Map<string, ObjectStatus>();
	for (const change of input.review.changes) {
		if (change.kind !== 'annotation') continue;
		const { change: edit } = change;
		changed.set(
			edit.annotationId,
			edit.kind === 'add' ? 'added' : edit.kind === 'edit' ? 'edited' : 'removed'
		);
	}

	const ordinals = new Map<string, number>();
	const objects: SceneObject[] = order.map((id) => {
		const before = originals.get(id);
		const after = proposals.get(id);
		const classId = after?.classId ?? before?.classId ?? '';
		const ordinal = (ordinals.get(classId) ?? 0) + 1;
		ordinals.set(classId, ordinal);
		const name = canvasCopy.objectName(className(classId) ?? canvasCopy.unknownClass, ordinal);
		const original = decode(before?.geometry, context, kinds);
		const proposed = decode(after?.geometry, context, kinds);
		// A disposition correction replaces a migration skeleton under the same
		// annotation ID with no annotation change, so compare content, not IDs.
		const status =
			changed.get(id) ??
			(before && !after
				? 'removed'
				: !before && after
					? 'added'
					: before && after && !sameContent(before, after)
						? 'edited'
						: 'unchanged');
		return {
			id,
			classId,
			name,
			status,
			original: original.drawable,
			proposed: status === 'removed' ? undefined : proposed.drawable,
			unreadable: original.unreadable || proposed.unreadable
		};
	});
	const byId = new Map(objects.map((object) => [object.id, object]));

	const dispositions = new Map(
		input.review.dispositions.map((disposition, index) => [
			disposition.objectGroupId,
			{
				status: disposition.status,
				ordinal: input.guideNumbers?.get(disposition.objectGroupId) ?? index + 1
			}
		])
	);
	const changes: ChangeEntry[] = input.review.changes.map((change, index): ChangeEntry => {
		if (change.kind === 'disposition') {
			const from = dispositionLabel(dispositions.get(change.objectGroupId)?.status);
			const to = proposalLabel(change.replacement, context, kinds);
			return {
				key: `disposition:${change.objectGroupId}:${index}`,
				kind: 'disposition',
				name: copy.disposition.guide(dispositions.get(change.objectGroupId)?.ordinal ?? 1),
				words: { detail: `${from} → ${to}`, spoken: `from ${from.toLowerCase()} to ${to}` }
			};
		}
		const edit = change.change;
		const object = byId.get(edit.annotationId);
		const kind: ChangeKind =
			edit.kind === 'add' ? 'added' : edit.kind === 'edit' ? 'edited' : 'removed';
		const before = edit.kind === 'add' ? undefined : object?.original;
		const after =
			edit.kind === 'remove' ? undefined : decode(edit.geometry, context, kinds).drawable;
		const geometry =
			edit.kind === 'remove' ? originals.get(edit.annotationId)?.geometry : edit.geometry;
		const describer = geometry ? comparisonKind(geometry, kinds) : undefined;
		return {
			key: `${edit.kind}:${edit.annotationId}`,
			kind,
			objectId: object ? edit.annotationId : undefined,
			name: object?.name ?? copy.unknownObject,
			words: describer ? describer.describe(before, after, context) : { detail: '', spoken: '' }
		};
	});
	return { objects, changes };
}

/** What Refocus or Show brings into view for one scene object. */
export function objectBounds(
	object: SceneObject,
	kinds: readonly ComparisonKind[] = comparisonKinds
): Rect | undefined {
	const geometry = object.proposed ?? object.original;
	if (!geometry) return undefined;
	return kinds.find((kind) => kind.geometry === geometry.kind)?.bounds(geometry);
}

/** The canvas's accessible description: what is shown, then every change in words. */
export function describeComparison(
	scene: ComparisonScene,
	mode: 'proposed' | 'original' | 'overlay'
): string {
	const parts: string[] = [copy.showing[mode]];
	if (!scene.changes.length) parts.push(copy.noChanges);
	else {
		parts.push(`${copy.count(scene.changes.length)}:`);
		parts.push(
			scene.changes
				.map((change) => {
					const words = change.words.spoken ? `, ${change.words.spoken}` : '';
					return `${copy.kinds[change.kind]} ${change.name}${words}`;
				})
				.join('; ') + '.'
		);
	}
	return parts.join(' ');
}

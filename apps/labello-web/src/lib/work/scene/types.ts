/**
 * Scene adapters bind a kind's editor to the work coordinator's draft content
 * (decision 13, F9). The workspace names no kind: it looks up the adapter by
 * the projection's kind ID, builds the editor's draft from the projection and
 * the coordinator's `local` content, and turns every committed editor change
 * back into content for `WorkCoordinator.edit`. Persisting, saving and
 * confirming stay with the coordinator; geometry stays with the editor.
 */
import type { EditorAnnotation, EditorChange, WorkKind, WorkspaceItem } from '#lib/api/contract.js';
import type { Size } from '#lib/canvas/geometry.js';
import type { BoxDraft } from '#lib/canvas/tools/box/model.js';
import type { SlotLabels } from '#lib/canvas/tools/pose/template.js';
import { editSource, type WorkContent } from '../content.js';

export interface SceneInput {
	item: WorkspaceItem;
	overviewGuide?: NonNullable<NonNullable<WorkspaceItem['editor']>['guide']>;
	kind: WorkKind;
	/** What the user sees and edits: the coordinator's `draft.local`. */
	local: WorkContent;
	/** The original image size in pixels; geometry is edited in these. */
	original: Size;
	/** The lease and draft protection allow edits now. */
	editable: boolean;
	/** Display names for keypoint slots. */
	labels: SlotLabels;
	/** Reveal boxes hidden by overlap suppression, read-only (CNV-30). */
	showSuppressed: boolean;
}

export interface Scene<Draft = unknown> {
	/** The draft to load into the editor. */
	draft: Draft;
	/** What the server committed, for change lists. */
	baseline: Draft;
	/** The one object an Objects pass is about. */
	focusId?: string;
	/** Blank space adds an object: Overview and reviewer additions. */
	canCreate: boolean;
	/** Annotations this build cannot draw faithfully; they stay on the server untouched. */
	unreadable: string[];
	/** Read-only boxes drawn under the editor, such as a conversion's source boxes. */
	guides?: BoxDraft;
}

export interface SceneAdapter<Draft = unknown> {
	/** The kind ID in the capability manifest. */
	kindId: string;
	build(input: SceneInput): Scene<Draft>;
	/** The content for a committed editor draft, or undefined when the server would reject it. */
	content(input: SceneInput, scene: Scene<Draft>, draft: Draft): WorkContent | undefined;
	/** What an object in `local` still lacks before the server accepts a decision with it. */
	unfinished?(local: WorkContent): string | undefined;
}

/**
 * Whether the draft is one object's geometry. Only an annotator's Objects
 * pass is; a review is a change list in both passes, and a whole-image pass
 * always is.
 */
export const draftsOneObject = (input: SceneInput): boolean =>
	input.kind === 'annotation' && !!editSource(input.item);

/** The persisted annotation a review's Objects pass is about; undefined in Overview. */
export function reviewedId(input: SceneInput): string | undefined {
	const source = input.item.source;
	if (!source) return undefined;
	if (source.kind === 'annotation') return source.annotationId;
	if (source.kind === 'prelabel') return source.suggestionId;
	const guide = input.item.editor?.guide;
	const status = guide?.disposition.status;
	return status?.kind === 'annotated' ? status.annotationId : guide?.outputId;
}

/** The annotation changes a pass's content carries. */
export function annotationChanges(local: WorkContent): EditorChange[] {
	if (local.kind === 'overview') return local.changes;
	if (local.kind === 'review') {
		return local.changes.flatMap((entry) => (entry.kind === 'annotation' ? [entry.change] : []));
	}
	return [];
}

/**
 * The image's annotations with `changes` applied: edits replace geometry,
 * removals drop the object, additions follow without a version, so a change
 * list rebuilt from them adds them again.
 */
export function withChanges(
	annotations: readonly EditorAnnotation[],
	changes: readonly EditorChange[]
): { annotations: EditorAnnotation[]; added: Set<string> } {
	let result = annotations.map((annotation) => ({ ...annotation }));
	const added = new Set<string>();
	for (const change of changes) {
		switch (change.kind) {
			case 'edit':
				result = result.map((annotation) =>
					annotation.annotationId === change.annotationId
						? { ...annotation, geometry: change.geometry }
						: annotation
				);
				break;
			case 'remove':
				result = result.filter((annotation) => annotation.annotationId !== change.annotationId);
				break;
			case 'add':
				if (result.some((annotation) => annotation.annotationId === change.annotationId)) break;
				added.add(change.annotationId);
				result.push({
					annotationId: change.annotationId,
					classId: change.classId,
					geometry: change.geometry,
					version: 0
				});
				break;
		}
	}
	return { annotations: result, added };
}

/** Disposition changes of a review draft, kept as they are while annotations are edited. */
export function dispositionChanges(local: WorkContent) {
	return local.kind === 'review'
		? local.changes.filter((entry) => entry.kind === 'disposition')
		: [];
}

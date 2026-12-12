/**
 * The box editor's draft model. It is plain data: the host (the annotation,
 * review or inspect workspace) loads it from the server projection or a
 * device draft, and receives every committed edit back. The canvas never
 * persists, confirms or sends anything itself.
 */
import type { Rect } from '../../geometry.js';

/**
 * How a box is drawn and what it allows (design-system.md, Strokes). The
 * form carries the state; the class colour never changes.
 */
export type BoxRole =
	/** An object in this workflow that the user may edit. */
	| 'editable'
	/** An object in this workflow shown without editing rights. */
	| 'locked'
	/** A prediction not yet confirmed. Selectable; the host decides what accepting means. */
	| 'suggested'
	/** Another workflow's object, read-only, never selectable. */
	| 'context'
	/** A migration or companion source, read-only, never selectable. */
	| 'guide'
	/** A box hidden by overlap suppression, shown only on request. */
	| 'suppressed';

export interface BoxObject {
	/** Stable identity: the annotation ID, suggestion ID or a new client ID. */
	id: string;
	classId: string;
	rect: Rect;
	role: BoxRole;
	/** Single-object drafts can change geometry only. */
	removable?: boolean;
	/** The persisted version this geometry was read at, if any. */
	version?: number;
	/** For a suppressed box: the object that replaced it, for its tag. */
	suppressedBy?: string;
	/** A guide's earlier geometry, drawn dotted beside the current one. */
	superseded?: boolean;
	/** Text at the box, for guides that must be told apart. */
	tag?: string;
}

export interface BoxDraft {
	readonly objects: readonly BoxObject[];
}

export const emptyDraft: BoxDraft = { objects: [] };

export function isSelectable(object: BoxObject): boolean {
	return object.role === 'editable' || object.role === 'locked' || object.role === 'suggested';
}

export function isEditable(object: BoxObject): boolean {
	return object.role === 'editable' || object.role === 'suggested';
}

/**
 * A committed change. `before` lets the host build an exact server change
 * (an edit references the persisted ID and version) without diffing.
 */
export type BoxEdit =
	| { kind: 'add'; object: BoxObject }
	| { kind: 'change'; id: string; rect: Rect; before: Rect }
	| { kind: 'remove'; id: string; before: BoxObject };

export function applyEdit(draft: BoxDraft, edit: BoxEdit): BoxDraft {
	switch (edit.kind) {
		case 'add':
			return { objects: [...draft.objects, edit.object] };
		case 'change':
			return {
				objects: draft.objects.map((object) =>
					object.id === edit.id ? { ...object, rect: edit.rect } : object
				)
			};
		case 'remove':
			return { objects: draft.objects.filter((object) => object.id !== edit.id) };
	}
}

export function findObject(draft: BoxDraft, id: string | undefined): BoxObject | undefined {
	return id === undefined ? undefined : draft.objects.find((object) => object.id === id);
}

/** The objects a person can move between with the list and Up/Down, in draft order. */
export function selectableObjects(draft: BoxDraft): BoxObject[] {
	return draft.objects.filter(isSelectable);
}

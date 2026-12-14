/**
 * The pose editor's draft model (decision 05). A pose is one answer per slot
 * of its pinned template revision, in template order. Each slot is in exactly
 * one of the four states of the v4 pose draft codec (package 16):
 *
 * - positioned: placed and visible, with a point;
 * - occluded: placed behind something, with a point;
 * - absent: deliberately answered "Not present", no point;
 * - unanswered: still open, no point.
 *
 * Absent and unanswered are never inferred from each other (D09). Points are
 * original-image pixels; the codec owns the normalized wire form. The model is
 * plain data: the host loads it and receives every committed edit back.
 */
import type { Point, Rect } from '../../geometry.js';
import type { PoseTemplate } from './template.js';

export type SlotState = 'positioned' | 'occluded' | 'absent' | 'unanswered';

export type PoseSlot =
	| { state: 'positioned'; point: Point }
	| { state: 'occluded'; point: Point }
	| { state: 'absent' }
	| { state: 'unanswered' };

export type PlacedSlot = Extract<PoseSlot, { point: Point }>;

export const unansweredSlot: PoseSlot = { state: 'unanswered' };

/**
 * How a pose is drawn and what it allows (design-system.md, Strokes and
 * Skeletons). The form carries the state; the class colour never changes.
 */
export type PoseRole =
	/** A pose in this workflow that the user may edit. */
	| 'editable'
	/** A pose in this workflow shown without editing rights. */
	| 'locked'
	/** A predicted pose not yet confirmed. Selectable; the host decides what accepting means. */
	| 'suggested'
	/** Another workflow's pose, read-only, never selectable. */
	| 'context';

/**
 * An explicit relation to another object, shown in the inspector and never
 * on the image: a pose needs no box (decision 05, Standalone poses).
 */
export interface PoseLink {
	kind: 'companion' | 'imported' | 'generated' | 'migration';
	/** What the link points at, in the user's words: "Robot 1 box in Robot boxes". */
	label: string;
}

export interface PoseObject {
	/** Stable identity: the annotation ID, suggestion ID or a new client ID. */
	id: string;
	classId: string;
	role: PoseRole;
	/** Some passes accept point edits but require a separate decision to remove the pose. */
	removable?: boolean;
	/** The pinned template revision. Rendering and editing use this revision, never the current config. */
	template: string;
	/** One answer per template slot, in pinned order. */
	slots: readonly PoseSlot[];
	/** The persisted version this geometry was read at, if any. */
	version?: number;
	link?: PoseLink;
}

/**
 * The draft carries the pinned templates its poses use, so it is complete on
 * its own: undo, device storage and a reclaim on another device draw it with
 * the same revisions, whatever the configuration says by then.
 */
export interface PoseDraft {
	readonly objects: readonly PoseObject[];
	/** Every template revision the objects pin, plus the one new poses pin. */
	readonly templates: readonly PoseTemplate[];
	/** The revision new poses pin: the assignment's. Undefined where nothing can be created. */
	readonly pin?: string;
}

export const emptyPoseDraft: PoseDraft = { objects: [], templates: [] };

export function templateFor(draft: PoseDraft, revision: string | undefined) {
	return revision === undefined
		? undefined
		: draft.templates.find((template) => template.revision === revision);
}

export function hasPoint(slot: PoseSlot): slot is PlacedSlot {
	return slot.state === 'positioned' || slot.state === 'occluded';
}

export function poseBounds(slots: readonly PoseSlot[]): Rect | undefined {
	const points = slots.flatMap((slot) => (hasPoint(slot) ? [slot.point] : []));
	if (!points.length) return undefined;
	const xs = points.map((point) => point.x);
	const ys = points.map((point) => point.y);
	const x = Math.min(...xs);
	const y = Math.min(...ys);
	return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

export function isAnswered(slot: PoseSlot): boolean {
	return slot.state !== 'unanswered';
}

export function isSelectable(object: PoseObject): boolean {
	return object.role === 'editable' || object.role === 'locked' || object.role === 'suggested';
}

export function isEditable(object: PoseObject): boolean {
	return object.role === 'editable' || object.role === 'suggested';
}

export function findPose(draft: PoseDraft, id: string | undefined): PoseObject | undefined {
	return id === undefined ? undefined : draft.objects.find((object) => object.id === id);
}

export function selectablePoses(draft: PoseDraft): PoseObject[] {
	return draft.objects.filter(isSelectable);
}

/** Two slots are the same answer: same state and, for placed slots, the same point. */
export function sameSlot(a: PoseSlot, b: PoseSlot): boolean {
	if (a.state !== b.state) return false;
	if (!hasPoint(a) || !hasPoint(b)) return true;
	return a.point.x === b.point.x && a.point.y === b.point.y;
}

/**
 * A committed change. `before` lets the host build an exact server change and
 * a change description without diffing.
 */
export type PoseEdit =
	| { kind: 'add'; object: PoseObject }
	| { kind: 'slot'; id: string; index: number; slot: PoseSlot; before: PoseSlot }
	| { kind: 'remove'; id: string; before: PoseObject };

export function applyPoseEdit(draft: PoseDraft, edit: PoseEdit): PoseDraft {
	switch (edit.kind) {
		case 'add':
			return { ...draft, objects: [...draft.objects, edit.object] };
		case 'slot':
			return {
				...draft,
				objects: draft.objects.map((object) =>
					object.id === edit.id
						? {
								...object,
								slots: object.slots.map((slot, index) => (index === edit.index ? edit.slot : slot))
							}
						: object
				)
			};
		case 'remove':
			return { ...draft, objects: draft.objects.filter((object) => object.id !== edit.id) };
	}
}

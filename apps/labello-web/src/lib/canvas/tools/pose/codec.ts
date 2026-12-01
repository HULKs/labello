/**
 * The pose editor's wire codec: the contract's `EditorGeometry` kind `pose`
 * to the draft model and back. The four slot states map one to one onto the
 * v4 pose draft codec (package 16): `positioned` and `occluded` carry
 * normalized coordinates, `absent` is a deliberate answer and `unanswered`
 * leaves the slot open. Nothing here infers one state from another (D09).
 *
 * The workspace (packages 32 to 34) decides when to send what this returns.
 */
import type {
	EditorAnnotation,
	EditorChange,
	EditorGeometry,
	EditorSlot,
	EditorTemplate
} from '#lib/api/contract.js';
import { geometryEpsilon, sizeValid, wireEdgeTolerance, type Size } from '../../geometry.js';
import {
	hasPoint,
	type PoseDraft,
	type PoseObject,
	type PoseRole,
	type PoseSlot
} from './model.js';
import {
	slotPermitted,
	templateCatalog,
	templateFromWire,
	type PoseTemplate,
	type SlotLabels,
	type TemplateLookup
} from './template.js';

export type WirePose = Extract<EditorGeometry, { kind: 'pose' }>;

/** Mirrors `labello_domain::geometry::validate_unit`: finite and within [0, 1] ± tolerance. */
function unit(value: number): boolean {
	return Number.isFinite(value) && value >= -wireEdgeTolerance && value <= 1 + wireEdgeTolerance;
}

export function slotFromWire(slot: EditorSlot, original: Size): PoseSlot | undefined {
	switch (slot.state) {
		case 'positioned':
		case 'occluded':
			if (!unit(slot.x) || !unit(slot.y)) return undefined;
			return {
				state: slot.state,
				point: { x: slot.x * original.width, y: slot.y * original.height }
			};
		case 'absent':
			return { state: 'absent' };
		case 'unanswered':
			return { state: 'unanswered' };
		default:
			return undefined;
	}
}

export function slotToWire(slot: PoseSlot, original: Size): EditorSlot | undefined {
	if (!hasPoint(slot)) return { state: slot.state };
	const x = slot.point.x / original.width;
	const y = slot.point.y / original.height;
	if (!unit(x) || !unit(y)) return undefined;
	return { state: slot.state, x, y };
}

/**
 * A wire pose against the template it pinned. Undefined when the pin is
 * unknown, the slot count differs from the pinned order, a coordinate is not
 * normalized or a state is forbidden by the pinned layout: such a pose stays
 * on its read-only path instead of being reinterpreted.
 */
export function poseFromWire(
	geometry: WirePose,
	templates: TemplateLookup,
	original: Size
): { template: PoseTemplate; slots: PoseSlot[] } | undefined {
	if (!sizeValid(original)) return undefined;
	const template = templates(geometry.templateRevision);
	if (!template || geometry.slots.length !== template.slots.length) return undefined;
	const slots: PoseSlot[] = [];
	for (const wire of geometry.slots) {
		const slot = slotFromWire(wire, original);
		if (!slot || !slotPermitted(template, slot)) return undefined;
		slots.push(slot);
	}
	return { template, slots };
}

export function poseToWire(object: PoseObject, original: Size): WirePose | undefined {
	if (!sizeValid(original)) return undefined;
	const slots: EditorSlot[] = [];
	for (const slot of object.slots) {
		const wire = slotToWire(slot, original);
		if (!wire) return undefined;
		slots.push(wire);
	}
	return { kind: 'pose', templateRevision: object.template, slots };
}

export interface PoseDecodeResult {
	objects: PoseObject[];
	/** Annotations whose geometry is a pose the editor cannot decode (unknown pin, bad slots). */
	unreadable: string[];
}

/** Server annotations as draft poses. Box geometry is not this editor's and is left out silently. */
export function posesFromAnnotations(
	annotations: readonly EditorAnnotation[],
	templates: TemplateLookup,
	original: Size,
	role: PoseRole = 'editable'
): PoseDecodeResult {
	const objects: PoseObject[] = [];
	const unreadable: string[] = [];
	for (const annotation of annotations) {
		if (annotation.geometry.kind !== 'pose') continue;
		const decoded = poseFromWire(annotation.geometry, templates, original);
		if (!decoded) {
			unreadable.push(annotation.annotationId);
			continue;
		}
		objects.push({
			id: annotation.annotationId,
			classId: annotation.classId,
			role,
			template: decoded.template.revision,
			slots: decoded.slots,
			version: annotation.version
		});
	}
	return { objects, unreadable };
}

/**
 * A draft from the annotation projection: its poses decoded against the
 * assignment's pinned template, which new poses also pin. A projection
 * without a template (a box kind) or with one the editor cannot trust yields
 * no editable poses, and every pose annotation is reported unreadable.
 */
export function poseDraftFromProjection(
	projection: { annotations: readonly EditorAnnotation[]; template?: EditorTemplate | null },
	original: Size,
	options: { labels?: SlotLabels; role?: PoseRole; canCreate?: boolean } = {}
): PoseDecodeResult & { draft: PoseDraft } {
	const template = projection.template
		? templateFromWire(projection.template, options.labels)
		: undefined;
	const templates = template ? [template] : [];
	const decoded = posesFromAnnotations(
		projection.annotations,
		templateCatalog(templates),
		original,
		options.role
	);
	return {
		...decoded,
		draft: {
			objects: decoded.objects,
			templates,
			pin: options.canCreate === false ? undefined : template?.revision
		}
	};
}

/** Whether two slot answers differ: state, or a point moved by more than f32 epsilon (normalized). */
export function slotChanged(a: PoseSlot, b: PoseSlot, original: Size): boolean {
	if (a.state !== b.state) return true;
	if (!hasPoint(a) || !hasPoint(b)) return false;
	return (
		Math.abs(a.point.x - b.point.x) / original.width > geometryEpsilon ||
		Math.abs(a.point.y - b.point.y) / original.height > geometryEpsilon
	);
}

export function poseChanged(a: PoseObject, b: PoseObject, original: Size): boolean {
	return (
		a.template !== b.template ||
		a.slots.length !== b.slots.length ||
		a.slots.some((slot, index) => slotChanged(slot, b.slots[index]!, original))
	);
}

export type PoseChangeList =
	| { ok: true; changes: EditorChange[] }
	/** A pose whose geometry the server would reject; the draft keeps it. */
	| { ok: false; invalid: string };

/**
 * The changes that turn `baseline` (what the server holds) into `draft`:
 * adds for new poses, edits referencing the persisted version, removals of
 * persisted poses. Read-only poses never produce changes.
 */
export function poseChangesFrom(
	baseline: PoseDraft,
	draft: PoseDraft,
	original: Size
): PoseChangeList {
	const editable = (object: PoseObject) => object.role === 'editable';
	const before = new Map(baseline.objects.filter(editable).map((object) => [object.id, object]));
	const changes: EditorChange[] = [];
	for (const object of draft.objects.filter(editable)) {
		const persisted = before.get(object.id);
		before.delete(object.id);
		if (persisted && !poseChanged(persisted, object, original)) continue;
		const geometry = poseToWire(object, original);
		if (!geometry) return { ok: false, invalid: object.id };
		changes.push(
			persisted?.version !== undefined
				? { kind: 'edit', annotationId: object.id, expectedVersion: persisted.version, geometry }
				: { kind: 'add', annotationId: object.id, classId: object.classId, geometry }
		);
	}
	for (const removed of before.values()) {
		if (removed.version !== undefined)
			changes.push({ kind: 'remove', annotationId: removed.id, expectedVersion: removed.version });
	}
	return { ok: true, changes };
}

/** The pose editor's scene adapter: projection and draft content to `PoseDraft` and back. */
import { fromWireBox } from '#lib/canvas/geometry.js';
import type { BoxDraft } from '#lib/canvas/tools/box/model.js';
import {
	poseChangesFrom,
	poseFromWire,
	posesFromAnnotations,
	poseToWire
} from '#lib/canvas/tools/pose/codec.js';
import type { PoseDraft, PoseObject, PoseRole } from '#lib/canvas/tools/pose/model.js';
import {
	templateCatalog,
	templateFromWire,
	type PoseTemplate
} from '#lib/canvas/tools/pose/template.js';
import type { WorkContent } from '../content.js';
import {
	annotationChanges,
	dispositionChanges,
	draftsOneObject,
	reviewedId,
	withChanges,
	type Scene,
	type SceneAdapter,
	type SceneInput
} from './types.js';

function templates(input: SceneInput): PoseTemplate[] {
	const wire = input.item.editor?.template;
	const template = wire ? templateFromWire(wire, input.labels) : undefined;
	return template ? [template] : [];
}

/** The conversion's source box, drawn under the pose being made. */
function guides(input: SceneInput): BoxDraft | undefined {
	const guide = input.item.editor?.guide;
	if (!guide || guide.frozenGeometry.kind !== 'box') return undefined;
	const rect = fromWireBox(guide.frozenGeometry, input.original);
	return rect
		? {
				objects: [
					{
						id: `guide:${guide.annotation.annotationId}`,
						classId: guide.annotation.classId,
						rect,
						role: 'guide'
					}
				]
			}
		: undefined;
}

function objectsPass(input: SceneInput): Scene<PoseDraft> {
	const editor = input.item.editor!;
	const source = input.item.source!;
	const pinned = templates(input);
	const lookup = templateCatalog(pinned);
	const role: PoseRole = input.editable ? 'editable' : 'locked';
	let focusId: string;
	let classId: string | undefined;
	let version: number | undefined;
	switch (source.kind) {
		case 'annotation': {
			focusId = source.annotationId;
			const annotation = editor.annotations.find((entry) => entry.annotationId === focusId);
			classId = annotation?.classId;
			version = annotation?.version;
			break;
		}
		case 'prelabel':
			focusId = source.suggestionId;
			classId = editor.suggestions.find((entry) => entry.suggestionId === focusId)?.classId;
			break;
		case 'migration': {
			const guide = editor.guide;
			const disposition = guide?.disposition.status;
			focusId =
				disposition?.kind === 'annotated'
					? disposition.annotationId
					: (guide?.outputId ?? source.objectGroupId);
			classId = guide?.annotation.classId ?? editor.classIds[0];
			version = disposition?.kind === 'annotated' ? disposition.version : undefined;
			break;
		}
	}
	const context = posesFromAnnotations(
		editor.annotations.filter((annotation) => annotation.annotationId !== focusId),
		lookup,
		input.original,
		'context'
	);
	const decoded =
		input.local.kind === 'pose' ? poseFromWire(input.local, lookup, input.original) : undefined;
	const focus: PoseObject | undefined =
		decoded && classId
			? {
					id: focusId,
					classId,
					role: source.kind === 'prelabel' && input.editable ? 'suggested' : role,
					template: decoded.template.revision,
					slots: decoded.slots,
					version,
					...(source.kind === 'migration'
						? { link: { kind: 'migration' as const, label: 'Converted from a box' } }
						: {})
				}
			: undefined;
	const draft: PoseDraft = {
		objects: [...context.objects, ...(focus ? [focus] : [])],
		templates: pinned
	};
	return {
		draft,
		baseline: draft,
		focusId: focus?.id,
		canCreate: false,
		unreadable: [...context.unreadable, ...(focus ? [] : [focusId])],
		guides: guides(input)
	};
}

function wholeImage(input: SceneInput): Scene<PoseDraft> {
	const editor = input.item.editor!;
	const pinned = templates(input);
	const lookup = templateCatalog(pinned);
	const role: PoseRole = input.editable ? 'editable' : 'locked';
	const canCreate =
		input.editable &&
		pinned.length > 0 &&
		(input.kind === 'annotation' ||
			!!editor.review?.operations.some(
				(operation) => operation.action === 'addMissingObject' && !operation.blocked
			));
	// A review of one object edits only that object; the others are context.
	const focusId = reviewedId(input);
	const roles = (objects: PoseObject[]) =>
		objects.map((object) =>
			focusId === undefined || object.id === focusId
				? object
				: { ...object, role: 'context' as const }
		);
	const baseline = posesFromAnnotations(editor.annotations, lookup, input.original, role);
	const { annotations, added } = withChanges(editor.annotations, annotationChanges(input.local));
	const current = posesFromAnnotations(annotations, lookup, input.original, role);
	const pin = canCreate ? pinned[0]?.revision : undefined;
	return {
		draft: {
			objects: roles(current.objects).map((object) =>
				added.has(object.id) ? { ...object, version: undefined } : object
			),
			templates: pinned,
			pin
		},
		baseline: { objects: roles(baseline.objects), templates: pinned, pin },
		focusId: current.objects.find((object) => object.id === focusId)?.id,
		canCreate,
		unreadable: current.unreadable,
		guides: guides(input)
	};
}

export const poseScene: SceneAdapter<PoseDraft> = {
	kindId: 'skeleton',
	build: (input) => (draftsOneObject(input) ? objectsPass(input) : wholeImage(input)),
	content(input, scene, draft): WorkContent | undefined {
		if (draftsOneObject(input)) {
			const focus = draft.objects.find((object) => object.id === scene.focusId);
			return focus && poseToWire(focus, input.original);
		}
		const list = poseChangesFrom(scene.baseline, draft, input.original);
		if (!list.ok) return undefined;
		if (input.kind === 'review') {
			return {
				kind: 'review',
				changes: [
					...dispositionChanges(input.local),
					...list.changes.map((change) => ({ kind: 'annotation' as const, change }))
				],
				comment: input.local.kind === 'review' ? input.local.comment : null
			};
		}
		return { kind: 'overview', changes: list.changes };
	}
};

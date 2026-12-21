/** The pose editor's scene adapter: projection and draft content to `PoseDraft` and back. */
import { fromWireBox } from '#lib/canvas/geometry.js';
import type { BoxDraft, BoxObject } from '#lib/canvas/tools/box/model.js';
import {
	poseChangesFrom,
	poseFromWire,
	posesFromAnnotations,
	poseToWire
} from '#lib/canvas/tools/pose/codec.js';
import type { PoseDraft, PoseObject, PoseRole } from '#lib/canvas/tools/pose/model.js';
import {
	templateCatalog,
	projectionTemplates,
	type PoseTemplate
} from '#lib/canvas/tools/pose/template.js';
import type { EditorGeometry, ReviewChange } from '#lib/api/contract.js';
import { isAnswered } from '#lib/canvas/tools/pose/model.js';
import { guide as guideCopy, unfinishedPose as copy } from '#lib/strings/en.js';
import { editSource, emptyPose, sameContent, type WorkContent } from '../content.js';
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
	return projectionTemplates(input.item.editor, input.labels);
}

/**
 * The conversion's source box, drawn under the pose being made. Saving accepts
 * the box's current version, so that is the one drawn; if it changed since the
 * conversion started, the box as it was is drawn too, dotted and named.
 */
function guides(input: SceneInput): BoxDraft | undefined {
	const guide = input.overviewGuide ?? input.item.editor?.guide;
	if (!guide) return undefined;
	const { annotation, frozenGeometry, frozenVersion, deleted } = guide;
	const box = (id: string, geometry: EditorGeometry, extra: Partial<BoxObject>): BoxObject[] => {
		const rect = geometry.kind === 'box' ? fromWireBox(geometry, input.original) : undefined;
		return rect
			? [
					{
						id: `${id}:${annotation.annotationId}`,
						classId: annotation.classId,
						rect,
						role: 'guide',
						...extra
					}
				]
			: [];
	};
	const changed = !sameContent(annotation.geometry, frozenGeometry);
	const frozen = () =>
		box('frozen', frozenGeometry, { superseded: true, tag: guideCopy.frozenTag(frozenVersion) });
	if (deleted) return { objects: frozen() };
	const now = box(
		'guide',
		annotation.geometry,
		changed ? { tag: guideCopy.currentTag(annotation.version) } : {}
	);
	return { objects: changed ? [...frozen(), ...now] : now };
}

function objectsPass(input: SceneInput): Scene<PoseDraft> {
	const editor = input.item.editor!;
	const source = editSource(input.item)!;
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
					removable: false,
					classId,
					role: source.kind === 'prelabel' && input.editable ? 'suggested' : role,
					template: decoded.template.revision,
					slots: decoded.slots,
					version,
					...(source.kind === 'migration'
						? { link: { kind: 'migration' as const, label: copy.guideLabel } }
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

type DispositionChange = Extract<ReviewChange, { kind: 'disposition' }>;

/**
 * The pose a reviewer may place on a box the annotator excluded (MIG-27). It
 * is drafted as the box's new disposition, not as an added annotation.
 */
function replacementPose(
	input: SceneInput,
	pinned: readonly PoseTemplate[]
): PoseObject | undefined {
	const editor = input.item.editor!;
	const guide = input.overviewGuide ?? editor.guide;
	if (input.kind !== 'review' || (!input.overviewGuide && input.item.source?.kind !== 'migration'))
		return undefined;
	if (!guide || guide.deleted || guide.disposition.status.kind === 'annotated') return undefined;
	const group = guide.disposition.objectGroupId;
	const proposed = dispositionChanges(input.local).find(
		(change): change is DispositionChange => change.objectGroupId === group
	)?.replacement;
	const geometry = proposed?.kind === 'skeleton' ? proposed.geometry : emptyPose(input.item);
	if (geometry?.kind !== 'pose') return undefined;
	const decoded = poseFromWire(geometry, templateCatalog(pinned), input.original);
	return (
		decoded && {
			id: guide.outputId,
			removable: false,
			classId: guide.annotation.classId,
			role: input.editable ? 'editable' : 'locked',
			template: decoded.template.revision,
			slots: decoded.slots
		}
	);
}

/** Poses the draft excludes: shown, but no longer editable. */
function excludedPoses(input: SceneInput): Set<string> {
	const excluded = new Set(
		dispositionChanges(input.local).flatMap((change) =>
			change.replacement.kind === 'exclude' ? [change.objectGroupId] : []
		)
	);
	return new Set(
		(input.item.editor?.review?.dispositions ?? []).flatMap((entry) =>
			entry.status.kind === 'annotated' && excluded.has(entry.objectGroupId)
				? [entry.status.annotationId]
				: []
		)
	);
}

function wholeImage(input: SceneInput): Scene<PoseDraft> {
	const editor = input.item.editor!;
	const pinned = templates(input);
	const lookup = templateCatalog(pinned);
	const role: PoseRole = input.editable ? 'editable' : 'locked';
	const canCreate =
		input.editable &&
		pinned.length > 0 &&
		(input.kind !== 'annotation' ||
			!editor.conversion ||
			editor.capabilities.includes('createDiscovery')) &&
		(input.kind === 'annotation' ||
			!!editor.review?.operations.some(
				(operation) => operation.action === 'addMissingObject' && !operation.blocked
			));
	// A review of one object edits only that object; the others are context.
	const focusId = reviewedId(input);
	const excluded = excludedPoses(input);
	const replacement = replacementPose(input, pinned);
	// Keep poses proposed for other excluded boxes visible while editing this one.
	const proposals = dispositionChanges(input.local);
	const context = (editor.conversion?.guides ?? []).flatMap((guide) => {
		if (
			input.kind !== 'review' ||
			input.item.variant !== 'overview' ||
			guide.outputId === replacement?.id ||
			!proposals.some(
				(change) =>
					change.objectGroupId === guide.disposition.objectGroupId &&
					change.replacement.kind === 'skeleton'
			)
		)
			return [];
		const pose = replacementPose({ ...input, overviewGuide: guide, editable: false }, pinned);
		return pose ? [{ ...pose, role: 'context' as const }] : [];
	});
	const discoveryIds =
		input.kind === 'annotation' && editor.conversion
			? new Set(
					editor.conversion.discoveries
						.filter((entry) => entry.companion !== 'independent')
						.map((entry) => entry.annotationId)
				)
			: undefined;
	// A source box needs a disposition (including a reason for exclusion).
	// A discovery can be removed only when its own command is available.
	const linked = new Set(
		editor.review?.dispositions.flatMap(({ status }) =>
			status.kind === 'annotated' ? [status.annotationId] : []
		) ?? editor.guidePoseIds
	);
	const roles = (objects: PoseObject[]) =>
		objects.map((object) =>
			(focusId === undefined || object.id === focusId) &&
			!excluded.has(object.id) &&
			(!discoveryIds || discoveryIds.has(object.id) || added.has(object.id))
				? object
				: { ...object, role: 'context' as const }
		);
	const baseline = posesFromAnnotations(editor.annotations, lookup, input.original, role);
	const { annotations, added } = withChanges(editor.annotations, annotationChanges(input.local));
	const current = posesFromAnnotations(annotations, lookup, input.original, role);
	const pin = canCreate ? pinned[0]?.revision : undefined;
	return {
		draft: {
			objects: [
				...roles(current.objects).map((object) => {
					if (added.has(object.id)) return { ...object, version: undefined };
					if (
						linked.has(object.id) ||
						(discoveryIds && !editor.capabilities.includes('removeDiscovery'))
					)
						return { ...object, removable: false };
					return object;
				}),
				...context,
				...(replacement ? [replacement] : [])
			],
			templates: pinned,
			pin
		},
		baseline: { objects: roles(baseline.objects), templates: pinned, pin },
		focusId: replacement?.id ?? current.objects.find((object) => object.id === focusId)?.id,
		canCreate,
		unreadable: current.unreadable,
		guides: guides(input)
	};
}

/** The draft's disposition changes after editing the pose on an excluded box. */
function replaced(input: SceneInput, draft: PoseDraft, id: string): ReviewChange[] {
	const disposition = (input.overviewGuide ?? input.item.editor!.guide!).disposition;
	const pose = draft.objects.find((object) => object.id === id);
	const proposals = dispositionChanges(input.local);
	// A cleared last position is still an incomplete correction. Only an untouched
	// placeholder should leave the original exclusion or changed reason in force.
	const started = proposals.some(
		(change) =>
			change.objectGroupId === disposition.objectGroupId && change.replacement.kind === 'skeleton'
	);
	const geometry =
		pose && (started || pose.slots.some(isAnswered)) ? poseToWire(pose, input.original) : undefined;
	const rest = proposals.filter(
		(change) =>
			change.objectGroupId !== disposition.objectGroupId ||
			(!geometry && change.replacement.kind === 'exclude')
	);
	return geometry
		? [
				...rest,
				{
					kind: 'disposition',
					objectGroupId: disposition.objectGroupId,
					expectedVersion: disposition.version,
					replacement: { kind: 'skeleton', geometry }
				}
			]
		: rest;
}

/** Every pose the draft would write. */
function poses(local: WorkContent): Extract<EditorGeometry, { kind: 'pose' }>[] {
	const written = annotationChanges(local).flatMap((change) =>
		change.kind === 'remove' ? [] : [change.geometry]
	);
	const replacements = dispositionChanges(local).flatMap((change) =>
		change.replacement.kind === 'skeleton' ? [change.replacement.geometry] : []
	);
	const own = local.kind === 'pose' || local.kind === 'box' ? [local] : [];
	return [...own, ...written, ...replacements].filter((geometry) => geometry.kind === 'pose');
}

export const poseScene: SceneAdapter<PoseDraft> = {
	kindId: 'skeleton',
	build: (input) => (draftsOneObject(input) ? objectsPass(input) : wholeImage(input)),
	unfinished(local) {
		let left = 0;
		for (const { slots } of poses(local)) {
			if (!slots.some((slot) => slot.state === 'positioned' || slot.state === 'occluded'))
				return copy.noPoint;
			left += slots.filter((slot) => slot.state === 'unanswered').length;
		}
		return left ? copy.unanswered(left) : undefined;
	},
	content(input, scene, draft): WorkContent | undefined {
		if (draftsOneObject(input)) {
			const focus = draft.objects.find((object) => object.id === scene.focusId);
			return focus && poseToWire(focus, input.original);
		}
		const replacement = replacementPose(input, draft.templates);
		const objects = draft.objects.filter((object) => object.id !== replacement?.id);
		const list = poseChangesFrom(scene.baseline, { ...draft, objects }, input.original);
		if (!list.ok) return undefined;
		if (input.kind === 'review') {
			return {
				kind: 'review',
				changes: [
					...(replacement
						? replaced(input, draft, replacement.id)
						: dispositionChanges(input.local)),
					...list.changes.map((change) => ({ kind: 'annotation' as const, change }))
				],
				comment: input.local.kind === 'review' ? input.local.comment : null
			};
		}
		return { kind: 'overview', changes: list.changes };
	}
};

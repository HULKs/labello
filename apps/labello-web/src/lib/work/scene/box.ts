/** The box editor's scene adapter: projection and draft content to `BoxDraft` and back. */
import { fromWireBox, toWireBox } from '#lib/canvas/geometry.js';
import { changesFrom, draftFromAnnotations } from '#lib/canvas/tools/box/codec.js';
import type { BoxDraft, BoxObject, BoxRole } from '#lib/canvas/tools/box/model.js';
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

function suppressed(input: SceneInput): BoxObject[] {
	if (!input.showSuppressed) return [];
	const editor = input.item.editor;
	return (editor?.suppressed ?? []).flatMap((entry) =>
		draftFromAnnotations([entry.annotation], input.original, 'suppressed').map((object) => ({
			...object,
			suppressedBy: entry.retainedAnnotationId
		}))
	);
}

function objectsPass(input: SceneInput): Scene<BoxDraft> {
	const editor = input.item.editor!;
	const source = input.item.source!;
	const role: BoxRole = input.editable ? 'editable' : 'locked';
	const rect = input.local.kind === 'box' ? fromWireBox(input.local, input.original) : undefined;
	const focusId =
		source.kind === 'annotation'
			? source.annotationId
			: source.kind === 'prelabel'
				? source.suggestionId
				: source.objectGroupId;
	const context = draftFromAnnotations(
		editor.annotations.filter((annotation) => annotation.annotationId !== focusId),
		input.original,
		'context'
	);
	let focus: BoxObject | undefined;
	if (rect && source.kind === 'annotation') {
		const annotation = editor.annotations.find((entry) => entry.annotationId === focusId);
		if (annotation)
			focus = { id: focusId, classId: annotation.classId, rect, role, version: annotation.version };
	} else if (rect && source.kind === 'prelabel') {
		const suggestion = editor.suggestions.find((entry) => entry.suggestionId === focusId);
		if (suggestion)
			focus = {
				id: focusId,
				classId: suggestion.classId,
				rect,
				role: input.editable ? 'suggested' : 'locked'
			};
	}
	if (focus) focus.removable = false;
	const objects = [...context, ...suppressed(input), ...(focus ? [focus] : [])];
	return {
		draft: { objects },
		baseline: { objects },
		focusId: focus?.id,
		canCreate: false,
		unreadable: []
	};
}

function wholeImage(input: SceneInput): Scene<BoxDraft> {
	const editor = input.item.editor!;
	const role: BoxRole = input.editable ? 'editable' : 'locked';
	// A review of one object edits only that object; the others are context.
	const focusId = reviewedId(input);
	const roles = (objects: BoxObject[]) =>
		objects.map((object) =>
			focusId === undefined || object.id === focusId
				? object
				: { ...object, role: 'context' as const }
		);
	const baseline = roles(draftFromAnnotations(editor.annotations, input.original, role));
	const { annotations, added } = withChanges(editor.annotations, annotationChanges(input.local));
	const current = roles(draftFromAnnotations(annotations, input.original, role)).map((object) =>
		added.has(object.id) ? { ...object, version: undefined } : object
	);
	const canCreate =
		input.editable &&
		(input.kind === 'annotation' ||
			!!editor.review?.operations.some(
				(operation) => operation.action === 'addMissingObject' && !operation.blocked
			));
	return {
		draft: { objects: [...suppressed(input), ...current] },
		baseline: { objects: baseline },
		focusId: current.find((object) => object.id === focusId)?.id,
		canCreate,
		unreadable: []
	};
}

export const boxScene: SceneAdapter<BoxDraft> = {
	kindId: 'bounding_box',
	build: (input) => (draftsOneObject(input) ? objectsPass(input) : wholeImage(input)),
	content(input, scene, draft): WorkContent | undefined {
		if (draftsOneObject(input)) {
			const focus = draft.objects.find((object) => object.id === scene.focusId);
			const box = focus && toWireBox(focus.rect, input.original);
			return box ? { kind: 'box', ...box } : undefined;
		}
		const list = changesFrom(scene.baseline, draft, input.original);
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

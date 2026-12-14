/**
 * The box editor's wire codec: server annotations to the draft model, and a
 * draft back to the contract's `EditorChange` list, normalized against the
 * original image size. The workspace (package 32) decides when to send it.
 */
import type { EditorAnnotation, EditorChange } from '#lib/api/contract.js';
import { fromWireBox, rectChanged, toWireBox, type Size } from '../../geometry.js';
import type { BoxDraft, BoxObject, BoxRole } from './model.js';

/** Server annotations as draft objects. Non-box or invalid geometry is left out. */
export function draftFromAnnotations(
	annotations: readonly EditorAnnotation[],
	original: Size,
	role: BoxRole = 'editable'
): BoxObject[] {
	return annotations.flatMap((annotation) => {
		if (annotation.geometry.kind !== 'box') return [];
		const rect = fromWireBox(annotation.geometry, original);
		if (!rect) return [];
		return [
			{
				id: annotation.annotationId,
				classId: annotation.classId,
				rect,
				role,
				version: annotation.version
			}
		];
	});
}

export type ChangeList =
	| { ok: true; changes: EditorChange[] }
	/** An object whose geometry the server would reject; the draft keeps it. */
	| { ok: false; invalid: string };

/**
 * The changes that turn `baseline` (what the server holds) into `draft`:
 * adds for new objects, edits referencing the persisted version, removals of
 * persisted objects. Read-only marks never produce changes.
 */
export function changesFrom(baseline: BoxDraft, draft: BoxDraft, original: Size): ChangeList {
	const editable = (object: BoxObject) => object.role === 'editable';
	const before = new Map(baseline.objects.filter(editable).map((object) => [object.id, object]));
	const changes: EditorChange[] = [];
	for (const object of draft.objects.filter(editable)) {
		const persisted = before.get(object.id);
		before.delete(object.id);
		if (persisted && !rectChanged(persisted.rect, object.rect, original)) continue;
		const box = toWireBox(object.rect, original);
		if (!box) return { ok: false, invalid: object.id };
		const geometry = { kind: 'box' as const, ...box };
		changes.push(
			persisted?.version !== undefined
				? {
						kind: 'edit',
						annotationId: object.id,
						expectedVersion: persisted.version,
						geometry
					}
				: { kind: 'add', annotationId: object.id, classId: object.classId, geometry }
		);
	}
	for (const removed of before.values()) {
		if (removed.version !== undefined)
			changes.push({
				kind: 'remove',
				annotationId: removed.id,
				expectedVersion: removed.version
			});
	}
	return { ok: true, changes };
}

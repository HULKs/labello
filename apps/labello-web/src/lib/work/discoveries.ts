import type { AnnotationIntent, EditorChange, WorkspaceItem } from '#lib/api/contract.js';
import type { OverviewContent, WorkContent } from './content.js';

export type DiscoveryCommand = Extract<
	AnnotationIntent,
	{ kind: 'createDiscovery' | 'editDiscovery' | 'removeDiscovery' }
>;

/** Only the change for this discovery is acknowledged by the object receipt. */
export function discoveryCommand(
	item: WorkspaceItem,
	change: EditorChange
): DiscoveryCommand | undefined {
	const editor = item.editor;
	if (
		!item.writable ||
		item.variant !== 'overview' ||
		item.source ||
		editor?.guide ||
		!editor?.conversion
	)
		return;
	if (change.kind !== 'remove') {
		const { geometry } = change;
		const captured =
			change.kind === 'edit'
				? editor.annotations.find(
						(entry) =>
							entry.annotationId === change.annotationId && entry.version === change.expectedVersion
					)?.geometry
				: undefined;
		const pin = change.kind === 'add' ? editor.template : undefined;
		const revision =
			pin?.revision ?? (captured?.kind === 'pose' ? captured.templateRevision : undefined);
		const slotCount =
			pin?.keypoints.length ?? (captured?.kind === 'pose' ? captured.slots.length : undefined);
		if (
			geometry.kind !== 'pose' ||
			geometry.templateRevision !== revision ||
			geometry.slots.length !== slotCount ||
			geometry.slots.some((slot) => slot.state === 'unanswered') ||
			!geometry.slots.some((slot) => slot.state === 'positioned' || slot.state === 'occluded')
		)
			return;
	}
	if (change.kind === 'add') {
		return editor.capabilities.includes('createDiscovery') &&
			editor.classIds.includes(change.classId)
			? { kind: 'createDiscovery', geometry: change.geometry }
			: undefined;
	}
	const saved = editor.conversion.discoveries.find(
		(entry) => entry.annotationId === change.annotationId
	);
	if (!saved || saved.version !== change.expectedVersion || saved.companion === 'independent')
		return;
	const target = { annotationId: saved.annotationId, expectedVersion: saved.version };
	if (change.kind === 'remove')
		return editor.capabilities.includes('removeDiscovery')
			? { kind: 'removeDiscovery', ...target }
			: undefined;
	return editor.capabilities.includes('editDiscovery')
		? { kind: 'editDiscovery', ...target, geometry: change.geometry }
		: undefined;
}

/** A second blank click on a one-point template saves the preceding object.
 * The next add stays in the device draft until the first receipt is known. */
export function rapidDiscovery(
	item: WorkspaceItem,
	before: WorkContent | undefined,
	after: WorkContent
) {
	if (
		item.editor?.template?.keypoints.length !== 1 ||
		before?.kind !== 'overview' ||
		!before.changes.length ||
		after.kind !== 'overview' ||
		after.changes.length !== before.changes.length + 1
	)
		return;
	const prior = before.changes[0]!;
	const staged = after.changes.find((change) => change.annotationId === prior.annotationId);
	// A press that began while saving can end after the receipt. The action
	// gate retains that placement as a draft until a fresh press can save.
	const queued = after.changes.filter((change) => change.annotationId !== prior.annotationId);
	const next = queued[0];
	if (
		!staged ||
		prior.kind === 'remove' ||
		prior.geometry.kind !== 'pose' ||
		prior.geometry.slots.length !== 1 ||
		!next ||
		!discoveryCommand(item, staged) ||
		queued.some((change) => change.kind !== 'add' || !discoveryCommand(item, change))
	)
		return;
	return { saving: prior.annotationId, next: next.annotationId };
}

/** Validate the intended next placement against the new lease's displayed pin. */
export function rememberedPlacement(item: WorkspaceItem, content: OverviewContent, nextId: string) {
	const next = content.changes.find((change) => change.annotationId === nextId);
	return next?.kind === 'add' && discoveryCommand(item, next) ? next : undefined;
}

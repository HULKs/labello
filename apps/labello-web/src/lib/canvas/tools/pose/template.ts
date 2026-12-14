/**
 * Pinned pose templates (decision 05, SKL-06/35; package 16). A pose is
 * drawn and edited with the template revision its assignment or annotation
 * pinned, never with whatever the dataset configuration says now: slot order,
 * required flags, edges and permitted states all come from the pin. Labels are
 * display-only presentation keyed by the stable slot ID, so a label edit never
 * changes a revision.
 */
import type { EditorTemplate } from '#lib/api/contract.js';
import type { PoseSlot, SlotState } from './model.js';

export interface TemplateSlot {
	/** Stable slot identity within the template. */
	id: string;
	/** Display name: "Left knee". Falls back to the ID. */
	label: string;
	required: boolean;
}

export interface PoseTemplate {
	/** The pinned structural revision. */
	revision: string;
	slots: readonly TemplateSlot[];
	/** Bones as slot index pairs. */
	edges: readonly (readonly [number, number])[];
	allowOccluded: boolean;
	allowAbsent: boolean;
}

/** Finds a template by the revision a pose pinned. */
export type TemplateLookup = (revision: string) => PoseTemplate | undefined;

export type SlotLabels = (slotId: string) => string | undefined;

/**
 * The server's pinned `EditorTemplate` as a template. Returns undefined for a
 * layout the editor cannot trust: no slots, duplicate IDs, unknown required
 * slots or edges, or a slot joined to itself.
 */
export function templateFromWire(
	wire: EditorTemplate,
	labels: SlotLabels = () => undefined
): PoseTemplate | undefined {
	const ids = wire.keypoints;
	if (!ids.length || !wire.revision || new Set(ids).size !== ids.length) return undefined;
	if (ids.some((id) => typeof id !== 'string' || id.length === 0)) return undefined;
	const index = new Map(ids.map((id, position) => [id, position]));
	if (wire.required.some((id) => !index.has(id))) return undefined;
	const required = new Set(wire.required);
	const edges: [number, number][] = [];
	for (const edge of wire.edges) {
		if (edge.length !== 2) return undefined;
		const from = index.get(edge[0]!);
		const to = index.get(edge[1]!);
		if (from === undefined || to === undefined || from === to) return undefined;
		edges.push([from, to]);
	}
	return {
		revision: wire.revision,
		slots: ids.map((id) => ({ id, label: labels(id) ?? id, required: required.has(id) })),
		edges,
		allowOccluded: wire.allowHidden,
		allowAbsent: wire.allowAbsent
	};
}

/** One workflow's lease default followed by the captured layouts used by its poses. */
export function projectionTemplates(
	editor:
		| { template?: EditorTemplate | null; historicalTemplates?: readonly EditorTemplate[] }
		| undefined
		| null,
	labels?: SlotLabels
): PoseTemplate[] {
	if (!editor?.template) return [];
	const templates: PoseTemplate[] = [];
	const revisions = new Set<string>();
	for (const wire of [editor.template, ...(editor.historicalTemplates ?? [])]) {
		const template = templateFromWire(wire, labels);
		if (!template || revisions.has(template.revision)) return [];
		templates.push(template);
		revisions.add(template.revision);
	}
	return templates;
}

/** A lookup over a fixed set of revisions, as a workspace collects them from its projection. */
export function templateCatalog(templates: Iterable<PoseTemplate>): TemplateLookup {
	const byRevision = new Map<string, PoseTemplate>();
	for (const template of templates) byRevision.set(template.revision, template);
	return (revision) => byRevision.get(revision);
}

/**
 * Whether the editor offers `state` for a slot (SKL-19, decision 05). Not
 * present needs an optional slot in a layout that allows absence; Occluded
 * needs a layout that allows it. Clearing an answer is always allowed. The
 * codec still decodes an absent required slot, which a partial draft may hold.
 */
export function canAnswer(template: PoseTemplate, index: number, state: SlotState): boolean {
	const slot = template.slots[index];
	if (!slot) return false;
	switch (state) {
		case 'positioned':
		case 'unanswered':
			return true;
		case 'occluded':
			return template.allowOccluded;
		case 'absent':
			return template.allowAbsent && !slot.required;
	}
}

/** Whether a slot value is permitted by the pinned layout at all (the codec's rule). */
export function slotPermitted(template: PoseTemplate, slot: PoseSlot): boolean {
	if (slot.state === 'occluded') return template.allowOccluded;
	if (slot.state === 'absent') return template.allowAbsent;
	return true;
}

export interface PoseProgress {
	answered: number;
	total: number;
	/** Every slot answered and every required slot placed: final submission may proceed. */
	complete: boolean;
	/** The first slot that blocks completion, for the decision bar's reason. */
	blocking?: number;
}

/**
 * Completion under policy (decision 05, Review auto-stage): every slot is
 * answered, and required slots have a position. Not every slot needs one.
 */
export function poseProgress(template: PoseTemplate, slots: readonly PoseSlot[]): PoseProgress {
	let answered = 0;
	let blocking: number | undefined;
	template.slots.forEach((spec, index) => {
		const slot = slots[index] ?? { state: 'unanswered' };
		if (slot.state !== 'unanswered') answered += 1;
		const ok =
			slot.state === 'positioned' ||
			slot.state === 'occluded' ||
			(slot.state === 'absent' && !spec.required);
		if (!ok && blocking === undefined) blocking = index;
	});
	return {
		answered,
		total: template.slots.length,
		complete: blocking === undefined && slots.length === template.slots.length,
		blocking
	};
}

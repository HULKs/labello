/**
 * The pose editor: a pure editor over a pose draft (decision 05, F9). It
 * holds the draft, the selected pose, the active slot, the in-flight gesture
 * and grouped undo, and implements the viewport's tool boundary. It persists
 * nothing and sends nothing: every change goes to `onChange`, where the
 * workspace's draft storage and command coordinator take over (packages 29
 * and 32 to 34).
 *
 * Any slot can be answered in any order: the active slot is a cursor the
 * person moves freely with the point list, the canvas or the keyboard, and
 * "Place next" (the next unanswered slot) is only where it lands by default.
 */
import { pose as copy, canvas as canvasCopy } from '#lib/strings/en.js';
import { clamp, type Point, type Rect, type Size } from '../../geometry.js';
import { EditHistory } from '../../history.js';
import type { EditorInit } from '../../editors/module.js';
import type { DraftChange, EditCause, EditingTool, ToolFrame, ToolPointer } from '../../types.js';
import { poseCursor, poseHitTest, type PoseHit } from './hit-test.js';
import {
	applyPoseEdit,
	emptyPoseDraft,
	findPose,
	hasPoint,
	isAnswered,
	isEditable,
	isSelectable,
	selectablePoses,
	templateFor,
	type PoseDraft,
	type PoseEdit,
	type PoseObject,
	type PoseSlot
} from './model.js';
import {
	answerSlot,
	beginMove,
	createPose,
	firstOpenSlot,
	nextOpenSlot,
	pointMoved,
	previewPoint,
	toggledState,
	updatePoseGesture,
	type PoseGesture,
	type SlotAnswer
} from './reducer.js';
import { canAnswer, poseProgress, type PoseTemplate } from './template.js';

export interface PoseChange extends DraftChange<PoseDraft> {
	/** The committed edit, for `cause: 'edit'`. Undo and redo restore whole drafts. */
	edit?: PoseEdit;
}

export type PoseEditorOptions = EditorInit<PoseDraft> & {
	onChange?: (change: PoseChange) => void;
};

/** Arrow keys move a placed point by this many original pixels, Shift by the large step. */
export const pointStep = 1;
export const pointLargeStep = 10;

function defaultId(): string {
	return globalThis.crypto?.randomUUID?.() ?? `pose-${Math.random().toString(36).slice(2)}`;
}

export class PoseEditor implements EditingTool<PoseDraft> {
	draft = $state.raw<PoseDraft>(emptyPoseDraft);
	selectedId = $state<string | undefined>();
	/**
	 * The slot a press on blank image space answers: of the selected pose, or
	 * of the new pose when nothing is selected and creation is allowed.
	 */
	activeSlot = $state<number | undefined>();
	/** The pose the list's keyboard focus is on, mirrored on the canvas as a dotted ring. */
	focusedId = $state<string | undefined>();
	/** The next placement is Occluded (H on an unplaced slot). */
	placeOccluded = $state(false);
	/** Restrict new answers without changing how saved or recovered slots are decoded. */
	absenceDisabledReason = $state<string>();
	gesture = $state.raw<PoseGesture | undefined>();
	classId = $state('');
	canCreate = $state(false);
	/** All local discoveries awaiting a receipt, including queued placements after the active one. */
	pendingDiscoveryIds = $state.raw<readonly string[]>([]);
	/** A staged discovery must be saved or discarded before switching objects. */
	pendingObject = $state<string>();
	/** During a save the host may accept blank hits without unlocking the draft. */
	onBlank = $state<(id: string, point: Point, image: Size) => void>();
	/** The visible part of the image, kept by the overlay, so list answers can place without a pointer. */
	visible: Rect | undefined;
	image: Size | undefined;
	#readOnly = $state(false);
	#revision = $state(0);
	#history = new EditHistory<PoseDraft>();
	/** Explicit point-list and keyboard selection arm one click to reposition a single point. */
	#replacePoint = false;
	#className: (classId: string) => string | undefined;
	#newId: () => string;
	#onChange: ((change: PoseChange) => void) | undefined;

	constructor(options: PoseEditorOptions = {}) {
		this.draft = options.draft ?? emptyPoseDraft;
		this.classId = options.classId ?? '';
		this.canCreate = options.canCreate ?? false;
		this.readOnly = options.readOnly ?? false;
		this.#className = options.className ?? (() => undefined);
		this.#newId = options.newId ?? defaultId;
		this.#onChange = options.onChange;
		this.activeSlot = this.#creating ? 0 : undefined;
	}

	get readOnly(): boolean {
		return this.#readOnly;
	}

	/** Select only. Turning it on abandons any gesture in flight (CNV-08). */
	set readOnly(value: boolean) {
		if (value && !this.readOnly) this.cancel();
		this.#readOnly = value;
	}

	get selected(): PoseObject | undefined {
		return findPose(this.draft, this.selectedId);
	}

	/** The template a pose pinned; undefined when the draft lacks that revision. */
	templateOf(object: PoseObject): PoseTemplate | undefined {
		return templateFor(this.draft, object.template);
	}

	/** The template new poses pin, when creation is possible. */
	get newTemplate(): PoseTemplate | undefined {
		return this.canCreate ? templateFor(this.draft, this.draft.pin) : undefined;
	}

	/** Answering a slot now would start a new pose. */
	get #creating(): boolean {
		return !this.readOnly && this.selectedId === undefined && !!this.newTemplate;
	}

	get creating(): boolean {
		return this.#creating;
	}

	get canStartPose(): boolean {
		if (this.readOnly || this.gesture || !this.newTemplate) return false;
		const selected = this.selected;
		if (!selected || !isEditable(selected)) return true;
		const template = this.templateOf(selected);
		return (
			!!template && poseProgress(template, selected.slots).complete && selected.slots.some(hasPoint)
		);
	}

	/** Exit point editing without changing the draft or sending a decision. */
	startPose(): boolean {
		if (!this.canStartPose) return false;
		this.select(undefined);
		return true;
	}

	/** The template whose slots the point list shows: the selected pose's, or the new pose's. */
	get activeTemplate(): PoseTemplate | undefined {
		const selected = this.selected;
		return selected ? this.templateOf(selected) : this.newTemplate;
	}

	/** The slots the point list shows; all unanswered for a new pose. */
	get activeSlots(): readonly PoseSlot[] {
		const selected = this.selected;
		if (selected) return selected.slots;
		return this.newTemplate?.slots.map(() => ({ state: 'unanswered' as const })) ?? [];
	}

	/** Whether the person may answer the point list's slots now. */
	get canEdit(): boolean {
		if (this.readOnly) return false;
		const selected = this.selected;
		if (selected) return isEditable(selected) && !!this.templateOf(selected);
		return this.#creating;
	}

	get canUndo(): boolean {
		void this.#revision;
		return !this.readOnly && this.#history.canUndo;
	}

	get canRedo(): boolean {
		void this.#revision;
		return !this.readOnly && this.#history.canRedo;
	}

	get objectCount(): number {
		return selectablePoses(this.draft).length;
	}

	/** Context contributes visible marks, but never a keyboard target or selection ordinal. */
	get contextSummary(): string | undefined {
		const count = this.draft.objects.filter(
			(object) =>
				object.role === 'context' && this.templateOf(object) && object.slots.some(hasPoint)
		).length;
		return count ? copy.contextSummary(count, this.objectCount) : undefined;
	}

	get canDeletePose(): boolean {
		return !!this.selected && this.selected.removable !== false && this.canEdit && !this.gesture;
	}

	get canDelete(): boolean {
		if (this.activeSlot === undefined) return this.canDeletePose;
		if (!this.canEdit || this.gesture) return false;
		const slot = this.activeSlots[this.activeSlot];
		return !!slot && isAnswered(slot);
	}

	get occluded(): boolean {
		if (this.activeSlot === undefined) return false;
		const slot = this.activeSlots[this.activeSlot];
		return slot && hasPoint(slot) ? slot.state === 'occluded' : this.placeOccluded;
	}

	get canToggleOccluded(): boolean {
		const template = this.activeTemplate;
		const index = this.activeSlot;
		return this.canEdit && !!template && index !== undefined && template.allowOccluded;
	}

	get canMarkNotPresent(): boolean {
		const template = this.activeTemplate;
		const index = this.activeSlot;
		return (
			this.canEdit &&
			!!template &&
			index !== undefined &&
			!this.absenceDisabledReason &&
			canAnswer(template, index, 'absent') &&
			this.activeSlots[index]?.state !== 'absent'
		);
	}

	/** Replace the draft from the host (a claim, a recovered draft). Clears undo. */
	load(draft: PoseDraft, options: { keepSelection?: boolean } = {}): void {
		// A receipt on this image may land between press and release.
		if (!this.onBlank || this.gesture?.kind !== 'place' || !options.keepSelection) this.cancel();
		this.draft = draft;
		this.#history.clear();
		this.#replacePoint = false;
		this.#revision += 1;
		this.placeOccluded = false;
		const keep = options.keepSelection && findPose(draft, this.selectedId);
		if (!keep) this.select(undefined);
		else if (this.activeSlot !== undefined && this.activeSlot >= keep.slots.length)
			this.activeSlot = firstOpenSlot(keep.slots);
		if (!findPose(draft, this.focusedId)) this.focusedId = undefined;
	}

	/** Apply one committed edit. Edits sharing `group` within 600 ms undo together. */
	apply(edit: PoseEdit, group?: string): void {
		if (this.readOnly) return;
		this.#history.record(this.draft, group);
		this.#revision += 1;
		this.draft = applyPoseEdit(this.draft, edit);
		if (edit.kind === 'add') this.selectedId = edit.object.id;
		if (edit.kind === 'remove' && this.selectedId === edit.id) this.select(undefined);
		this.#onChange?.({ draft: this.draft, cause: 'edit', edit });
	}

	replace(draft: PoseDraft): void {
		if (this.readOnly) return;
		this.cancel();
		this.#history.record(this.draft);
		this.#revision += 1;
		this.#replacePoint = false;
		this.draft = draft;
		const selected = findPose(draft, this.selectedId);
		if (selected) this.activeSlot = firstOpenSlot(selected.slots);
		else this.select(undefined);
		this.#onChange?.({ draft, cause: 'edit' });
	}

	undo(): boolean {
		return this.#restore('undo');
	}

	redo(): boolean {
		return this.#restore('redo');
	}

	#restore(cause: 'undo' | 'redo'): boolean {
		if (this.readOnly) return false;
		this.cancel();
		const next = cause === 'undo' ? this.#history.undo(this.draft) : this.#history.redo(this.draft);
		if (!next) return false;
		this.#revision += 1;
		this.#replacePoint = false;
		this.draft = next;
		this.placeOccluded = false;
		const selected = findPose(next, this.selectedId);
		if (!selected) this.select(undefined);
		else if (this.activeSlot === undefined || this.activeSlot >= selected.slots.length)
			this.activeSlot = firstOpenSlot(selected.slots);
		this.#onChange?.({ draft: next, cause });
		return true;
	}

	deleteSelected(): boolean {
		// An unanswered point still owns Delete, including after clearing it.
		if (!this.canDelete) return false;
		return this.activeSlot === undefined ? this.deletePose() : this.clearSlot(this.activeSlot);
	}

	deletePose(): boolean {
		const selected = this.selected;
		if (!selected || !this.canDeletePose) return false;
		this.#history.seal();
		this.apply({ kind: 'remove', id: selected.id, before: selected });
		return true;
	}

	/**
	 * Select a pose, and optionally one of its slots. Without a slot the cursor
	 * goes to the first unanswered one ("Place next"). Selecting nothing puts
	 * the cursor on the new pose's first slot where creation is allowed.
	 */
	select(id: string | undefined, slot?: number): void {
		if (id !== undefined) {
			const object = findPose(this.draft, id);
			if (!object || !isSelectable(object) || (this.pendingObject && id !== this.pendingObject))
				return;
			if (this.selectedId !== id) this.#history.seal();
			this.selectedId = id;
			this.activeSlot =
				slot !== undefined && slot >= 0 && slot < object.slots.length
					? slot
					: firstOpenSlot(object.slots);
		} else {
			if (this.selectedId !== undefined) this.#history.seal();
			this.selectedId = undefined;
			this.activeSlot = this.#creating
				? slot !== undefined && slot < (this.newTemplate?.slots.length ?? 0)
					? slot
					: 0
				: undefined;
		}
		this.#replacePoint = false;
		this.placeOccluded = false;
	}

	/** Make slot `index` the active one: the named point selection that needs no pointer. */
	selectSlot(index: number): void {
		const count = this.activeSlots.length;
		if (index < 0 || index >= count) return;
		if (this.activeSlot !== index) this.#history.seal();
		this.activeSlot = index;
		this.#replacePoint = true;
		this.placeOccluded = false;
	}

	/** The previous or next slot, wrapping. */
	selectAdjacentSlot(direction: 1 | -1): void {
		const count = this.activeSlots.length;
		if (!count) return;
		const from = this.activeSlot ?? (direction > 0 ? -1 : 0);
		this.selectSlot((from + direction + count) % count);
	}

	/** Up and Down through selectable poses, wrapping (CNV-25). */
	selectAdjacent(direction: 1 | -1): void {
		const objects = selectablePoses(this.draft);
		if (!objects.length) return;
		const index = objects.findIndex((object) => object.id === this.selectedId);
		const next =
			index === -1
				? direction > 0
					? 0
					: objects.length - 1
				: (index + direction + objects.length) % objects.length;
		this.select(objects[next]!.id);
	}

	/**
	 * Answer slot `index` of the selected pose, or start a new pose with it.
	 * Answering moves the cursor to the next unanswered slot. Returns whether
	 * an edit was committed.
	 */
	answer(index: number, answer: SlotAnswer, group?: string): boolean {
		if (this.readOnly || (answer.state === 'absent' && this.absenceDisabledReason)) return false;
		const image = this.image;
		const selected = this.selected;
		let edit: PoseEdit | undefined;
		if (selected) {
			const template = this.templateOf(selected);
			if (!template || !image) return false;
			edit = answerSlot(selected, template, index, answer, image);
		} else if (this.#creating) {
			const template = this.newTemplate!;
			if (!image && (answer.state === 'positioned' || answer.state === 'occluded')) return false;
			edit = createPose(
				this.#newId(),
				this.classId,
				template,
				index,
				answer,
				image ?? { width: 1, height: 1 }
			);
		}
		if (!edit) return false;
		if (group === undefined) this.#history.seal();
		this.#replacePoint = false;
		this.apply(edit, group);
		// A newly answered slot moves the cursor on ("Place next"); changing or
		// clearing an answer keeps it where the person is working.
		const newlyAnswered =
			edit.kind === 'add' ||
			(edit.kind === 'slot' &&
				edit.before.state === 'unanswered' &&
				edit.slot.state !== 'unanswered');
		if (newlyAnswered) this.activeSlot = nextOpenSlot(this.selected?.slots ?? [], index);
		else if (edit.kind === 'slot') this.activeSlot = index;
		this.placeOccluded = false;
		return true;
	}

	/** The answer for placing the active slot at `point`: Visible, or Occluded after H. */
	#placement(point: Point): SlotAnswer {
		return { state: this.placeOccluded ? 'occluded' : 'positioned', point };
	}

	/**
	 * Answer the active slot with a position. Without a point, the slot keeps
	 * its position if it has one, or lands in the middle of the view.
	 */
	place(index: number, point?: Point): boolean {
		const slot = this.activeSlots[index];
		if (!slot) return false;
		const at = point ?? (hasPoint(slot) ? slot.point : this.#viewCentre());
		if (!at) return false;
		if (!point && hasPoint(slot)) {
			// Visible chosen for a placed point: keep the point, change the state.
			return this.answer(index, { state: 'positioned', point: at });
		}
		return this.answer(index, this.#placement(at));
	}

	/**
	 * Set a slot Visible, keeping its position, or placing it in the view. An
	 * explicit choice: it ignores Occluded armed with H (and `answer` disarms it).
	 */
	show(index: number): boolean {
		const slot = this.activeSlots[index];
		if (!slot) return false;
		const at = hasPoint(slot) ? slot.point : this.#viewCentre();
		return at ? this.answer(index, { state: 'positioned', point: at }) : false;
	}

	/** Set a slot Occluded, keeping its position, or placing it in the view. */
	occlude(index: number): boolean {
		const slot = this.activeSlots[index];
		if (!slot) return false;
		const at = hasPoint(slot) ? slot.point : this.#viewCentre();
		return at ? this.answer(index, { state: 'occluded', point: at }) : false;
	}

	/** H: switch a placed active point between Visible and Occluded, or arm the next placement. */
	toggleOccluded(): boolean {
		if (!this.canToggleOccluded) return false;
		const index = this.activeSlot!;
		const slot = this.activeSlots[index]!;
		const next = toggledState(slot.state);
		if (next && hasPoint(slot)) return this.answer(index, { state: next, point: slot.point });
		this.placeOccluded = !this.placeOccluded;
		return true;
	}

	/** N: mark the active optional slot Not present and move on. */
	markNotPresent(): boolean {
		if (!this.canMarkNotPresent) return false;
		return this.answer(this.activeSlot!, { state: 'absent' });
	}

	/** Return a slot to unanswered. */
	clearSlot(index: number): boolean {
		return this.answer(index, { state: 'unanswered' });
	}

	#viewCentre(): Point | undefined {
		const view = this.visible;
		const image = this.image;
		if (!image) return undefined;
		if (!view) return { x: image.width / 2, y: image.height / 2 };
		return {
			x: clamp(Math.round(view.x + view.width / 2), 0, image.width),
			y: clamp(Math.round(view.y + view.height / 2), 0, image.height)
		};
	}

	name(object: PoseObject): string {
		const className = this.#className(object.classId) ?? canvasCopy.unknownClass;
		const sameClass = this.draft.objects.filter(
			(other) => other.classId === object.classId && isSelectable(other)
		);
		const ordinal = sameClass.findIndex((other) => other.id === object.id) + 1;
		return ordinal > 0 ? canvasCopy.objectName(className, ordinal) : className;
	}

	className(classId: string): string {
		return this.#className(classId) ?? canvasCopy.unknownClass;
	}

	/** The point to draw for a slot, including the drag preview. */
	pointOf(object: PoseObject, index: number): Point | undefined {
		const preview = previewPoint(this.gesture, object.id, index);
		if (preview) return preview;
		const slot = object.slots[index];
		return slot && hasPoint(slot) ? slot.point : undefined;
	}

	// -- CanvasTool ----------------------------------------------------------

	get active(): boolean {
		return this.gesture !== undefined && this.gesture.kind !== 'select';
	}

	get gestureCursor(): string {
		const gesture = this.gesture;
		if (!gesture) return 'default';
		if (gesture.kind === 'move') return 'grabbing';
		if (gesture.kind === 'place') return 'crosshair';
		return 'pointer';
	}

	/** Whether a press on blank image space answers a slot now. */
	get #canPlace(): boolean {
		if (this.readOnly) return false;
		const selected = this.selected;
		if (selected && isEditable(selected) && this.activeSlot !== undefined) return true;
		return this.canCreate && !!this.newTemplate;
	}

	#hit(input: ToolPointer, frame: ToolFrame): PoseHit {
		const hit = poseHitTest(this.draft, input.point, {
			image: frame.image,
			scale: frame.transform.scale,
			pointer: input.pointer,
			selectedId: this.selectedId,
			canPlace: this.#canPlace,
			allowBlank: this.readOnly && !!this.onBlank,
			readOnly: this.readOnly
		});
		return hit.kind === 'point' && this.pendingObject && hit.id !== this.pendingObject
			? { kind: 'none' }
			: hit;
	}

	hover(input: ToolPointer, frame: ToolFrame): string {
		return poseCursor(this.#hit(input, frame));
	}

	pointerDown(input: ToolPointer, frame: ToolFrame): boolean {
		this.image = frame.image;
		const hit = this.#hit(input, frame);
		if (hit.kind === 'point') {
			this.select(hit.id, hit.index);
			this.gesture = hit.editable
				? beginMove(this.draft, hit.id, hit.index, input.point)
				: { kind: 'select', id: hit.id, index: hit.index };
			return this.gesture !== undefined;
		}
		if (hit.kind === 'place') {
			this.gesture = updatePoseGesture(
				{ kind: 'place', preview: input.point },
				input.point,
				frame.image
			);
			return true;
		}
		return false;
	}

	pointerMove(input: ToolPointer, frame: ToolFrame): void {
		const gesture = this.gesture;
		if (!gesture || (this.readOnly && (!this.onBlank || gesture.kind !== 'place'))) return;
		this.gesture = updatePoseGesture(gesture, input.point, frame.image);
	}

	pointerUp(input: ToolPointer, frame: ToolFrame): void {
		const gesture = this.gesture;
		if (!gesture) return;
		this.gesture = undefined;
		if (gesture.kind === 'select') return;
		if (this.readOnly) {
			if (gesture.kind === 'place' && this.onBlank) {
				const finished = updatePoseGesture(gesture, input.point, frame.image);
				if (finished.kind === 'place') this.onBlank(this.#newId(), finished.preview, frame.image);
			}
			return;
		}
		const finished = updatePoseGesture(gesture, input.point, frame.image);
		this.image = frame.image;
		if (finished.kind === 'move') {
			if (!pointMoved(finished.origin, finished.preview, frame.image)) return;
			const object = findPose(this.draft, finished.id);
			const slot = object?.slots[finished.index];
			if (!slot || !hasPoint(slot)) return;
			this.answer(finished.index, { state: slot.state, point: finished.preview });
			return;
		}
		if (finished.kind === 'place') this.#placeAt(finished.preview);
	}

	/** Blank-space placement: the active slot, or a new pose once the selected one is finished. */
	#placeAt(point: Point): void {
		const selected = this.selected;
		// A pointer hit selects a point for dragging, nudging or clearing. On
		// a completed one-point template, blank space still adds another pose.
		const addSingle = selected?.slots.length === 1 && !this.#replacePoint && this.canStartPose;
		if (!addSingle && selected && isEditable(selected) && this.activeSlot !== undefined) {
			this.answer(this.activeSlot, this.#placement(point));
			return;
		}
		if (!this.canCreate || !this.newTemplate) return;
		const occluded = this.placeOccluded;
		if (selected) this.select(undefined);
		this.placeOccluded = occluded;
		this.answer(this.activeSlot ?? 0, this.#placement(point));
	}

	cancel(): void {
		this.gesture = undefined;
	}

	/**
	 * Canvas keys (decision 04, keyboard geometry): arrows move the active
	 * placed point by 1 original pixel, Shift by 10, grouped for undo; Enter
	 * places the active slot in the middle of the view; comma and period choose
	 * the previous or next point. Primary-modified chords belong to the
	 * action catalogue.
	 */
	keydown(event: KeyboardEvent, frame: ToolFrame): boolean {
		if (this.readOnly || event.ctrlKey || event.metaKey || event.altKey) return false;
		this.image = frame.image;
		this.visible = frame.visible;
		if (event.key === ',' || event.key === '.') {
			if (!this.activeSlots.length) return false;
			this.selectAdjacentSlot(event.key === '.' ? 1 : -1);
			return true;
		}
		if (this.gesture) return false;
		if (event.key === 'Escape' && this.selected) return this.startPose();
		if (event.key === 'Enter' && !event.shiftKey) {
			const index = this.activeSlot;
			if (index === undefined || !this.canEdit) {
				if (!this.canCreate || !this.newTemplate) return false;
				this.select(undefined);
				return this.place(this.activeSlot ?? 0);
			}
			const slot = this.activeSlots[index];
			if (slot && hasPoint(slot)) return false;
			return this.place(index);
		}
		const arrows: Record<string, [number, number]> = {
			ArrowLeft: [-1, 0],
			ArrowRight: [1, 0],
			ArrowUp: [0, -1],
			ArrowDown: [0, 1]
		};
		const direction = arrows[event.key];
		const selected = this.selected;
		const index = this.activeSlot;
		if (!direction || !selected || index === undefined || !isEditable(selected)) return false;
		const slot = selected.slots[index];
		if (!slot || !hasPoint(slot)) return false;
		const step = event.shiftKey ? pointLargeStep : pointStep;
		const point = {
			x: clamp(slot.point.x + direction[0] * step, 0, frame.image.width),
			y: clamp(slot.point.y + direction[1] * step, 0, frame.image.height)
		};
		if (pointMoved(slot.point, point, frame.image))
			this.answer(index, { state: slot.state, point }, `keys:${selected.id}:${index}`);
		// Consumed even at the image edge, so an arrow never falls through to object navigation.
		return true;
	}

	/** One sentence a screen reader can act on: the selected pose, its answers and the next point. */
	get description(): string {
		const poses = selectablePoses(this.draft);
		const parts: string[] = [this.contextSummary ?? copy.poseCount(poses.length)];
		const selected = this.selected;
		const template = this.activeTemplate;
		if (selected) {
			parts.push(
				copy.selected(
					this.name(selected),
					poses.findIndex((object) => object.id === selected.id) + 1,
					poses.length
				)
			);
			if (template) {
				const progress = poseProgress(template, selected.slots);
				parts.push(copy.answered(progress.answered, progress.total) + '.');
				parts.push(
					copy.summary(
						template.slots.map((spec, slot) => ({
							label: spec.label,
							state: selected.slots[slot]?.state ?? 'unanswered'
						}))
					)
				);
			} else parts.push(copy.templateUnavailable);
		} else if (this.#creating) parts.push(copy.newPoseHint);
		else parts.push(canvasCopy.nothingSelected);
		const index = this.activeSlot;
		if (template && index !== undefined && template.slots[index]) {
			const slot = this.activeSlots[index] ?? { state: 'unanswered' as const };
			parts.push(
				copy.activePoint(
					template.slots[index].label,
					copy.stateNames[slot.state],
					this.placeOccluded && !hasPoint(slot)
				)
			);
		}
		if (this.readOnly) parts.push(this.onBlank ? copy.queuedPlacement : canvasCopy.readOnly);
		else if (this.canEdit) parts.push(copy.keys);
		return parts.join(' ');
	}

	/** Refocus: the selected pose's placed points, padded so a single point gets context. */
	get focusTarget(): Rect | undefined {
		const selected = this.selected;
		if (!selected) return undefined;
		const points = selected.slots
			.map((_, index) => this.pointOf(selected, index))
			.filter((point): point is Point => !!point);
		if (!points.length) return undefined;
		const xs = points.map((point) => point.x);
		const ys = points.map((point) => point.y);
		const x = Math.min(...xs);
		const y = Math.min(...ys);
		const width = Math.max(...xs) - x;
		const height = Math.max(...ys) - y;
		const pad = Math.max(16, Math.max(width, height) * 0.1);
		return { x: x - pad, y: y - pad, width: width + 2 * pad, height: height + 2 * pad };
	}
}

export type PoseEditCause = EditCause;

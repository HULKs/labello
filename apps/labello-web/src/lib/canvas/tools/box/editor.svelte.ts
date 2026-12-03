/**
 * The box editor: a pure editor over a draft model. It holds the draft, the
 * selection, the in-flight gesture and grouped undo, and implements the
 * viewport's tool boundary. It persists nothing and sends nothing: every
 * change goes to `onChange`, where the workspace's draft storage and command
 * coordinator take over (packages 29 and 32).
 */
import { canvas as copy } from '#lib/strings/en.js';
import { pixelSize, rectChanged, type Rect, type Size } from '../../geometry.js';
import { EditHistory } from '../../history.js';
import type { DraftChange, EditCause, EditingTool, ToolFrame, ToolPointer } from '../../types.js';
import { cursorFor, hitTest } from './hit-test.js';
import { applyKeyCommand, keyboardCreateRect, keyCommand } from './keyboard.js';
import {
	applyEdit,
	emptyDraft,
	findObject,
	isEditable,
	isSelectable,
	selectableObjects,
	type BoxDraft,
	type BoxEdit,
	type BoxObject
} from './model.js';
import { beginGesture, commitGesture, updateGesture, type BoxGesture } from './reducer.js';

export type BoxChangeCause = EditCause;

export interface BoxChange extends DraftChange<BoxDraft> {
	/** The committed edit, for `cause: 'edit'`. Undo and redo restore whole drafts. */
	edit?: BoxEdit;
}

export interface BoxEditorOptions {
	draft?: BoxDraft;
	/** Class for new boxes. */
	classId?: string;
	/** Blank space starts a new box (Overview and reviewer additions). */
	canCreate?: boolean;
	/** Select only; nothing moves, resizes or is added. */
	readOnly?: boolean;
	/** Display names for the accessible description and tags. */
	className?: (classId: string) => string | undefined;
	newId?: () => string;
	onChange?: (change: BoxChange) => void;
}

function defaultId(): string {
	return globalThis.crypto?.randomUUID?.() ?? `box-${Math.random().toString(36).slice(2)}`;
}

export class BoxEditor implements EditingTool<BoxDraft> {
	draft = $state.raw<BoxDraft>(emptyDraft);
	selectedId = $state<string | undefined>();
	/** The object the list's keyboard focus is on, mirrored on the canvas as a dotted ring. */
	focusedId = $state<string | undefined>();
	gesture = $state.raw<BoxGesture | undefined>();
	classId = $state('');
	canCreate = $state(false);
	/** Untouched companion boxes are shown as their linked source points. */
	pendingBoxes = $state.raw<readonly string[]>([]);
	/** Drawing replaces the selected companion at this exact version. */
	redrawBox = $state.raw<{ id: string; version: number }>();
	#readOnly = $state(false);
	/** Increments with every change to the undo stacks, for `canUndo` readers. */
	#revision = $state(0);
	#history = new EditHistory<BoxDraft>();
	#className: (classId: string) => string | undefined;
	#newId: () => string;
	#onChange: ((change: BoxChange) => void) | undefined;

	constructor(options: BoxEditorOptions = {}) {
		this.draft = options.draft ?? emptyDraft;
		this.classId = options.classId ?? '';
		this.canCreate = options.canCreate ?? false;
		this.readOnly = options.readOnly ?? false;
		this.#className = options.className ?? (() => undefined);
		this.#newId = options.newId ?? defaultId;
		this.#onChange = options.onChange;
	}

	/** Select only. Turning it on abandons any gesture in flight (CNV-08). */
	get readOnly(): boolean {
		return this.#readOnly;
	}

	set readOnly(value: boolean) {
		if (value) this.cancel();
		this.#readOnly = value;
	}

	get selected(): BoxObject | undefined {
		return findObject(this.draft, this.selectedId);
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
		return selectableObjects(this.draft).length;
	}

	get canDelete(): boolean {
		const selected = this.selected;
		return !this.readOnly && !!selected && isEditable(selected);
	}

	/** Replace the draft from the host (a claim, a recovered draft). Clears undo. */
	load(draft: BoxDraft, options: { keepSelection?: boolean } = {}): void {
		this.cancel();
		this.draft = draft;
		this.#history.clear();
		this.#revision += 1;
		if (!options.keepSelection || !findObject(draft, this.selectedId)) this.selectedId = undefined;
		if (!findObject(draft, this.focusedId)) this.focusedId = undefined;
	}

	/** Apply one committed edit. Edits sharing `group` within 600 ms undo together. */
	apply(edit: BoxEdit, group?: string): void {
		if (this.readOnly) return;
		this.#history.record(this.draft, group);
		this.#revision += 1;
		this.draft = applyEdit(this.draft, edit);
		if (edit.kind === 'add') this.selectedId = edit.object.id;
		if (edit.kind === 'remove' && this.selectedId === edit.id) this.selectedId = undefined;
		this.#onChange?.({ draft: this.draft, cause: 'edit', edit });
	}

	replace(draft: BoxDraft): void {
		if (this.readOnly) return;
		this.cancel();
		this.#history.record(this.draft);
		this.#revision += 1;
		this.draft = draft;
		if (!findObject(draft, this.selectedId)) this.selectedId = undefined;
		this.#onChange?.({ draft, cause: 'edit' });
	}

	/** Set the selected box's geometry from the inspector fields. */
	setRect(id: string, rect: Rect, image: Size): void {
		const object = findObject(this.draft, id);
		if (this.readOnly || !object || !isEditable(object) || !rectChanged(object.rect, rect, image))
			return;
		this.apply({ kind: 'change', id, rect, before: object.rect }, `fields:${id}`);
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
		this.draft = next;
		if (!findObject(next, this.selectedId)) this.selectedId = undefined;
		this.#onChange?.({ draft: next, cause });
		return true;
	}

	deleteSelected(): boolean {
		const selected = this.selected;
		if (!selected || !this.canDelete) return false;
		this.apply({ kind: 'remove', id: selected.id, before: selected });
		return true;
	}

	select(id: string | undefined): void {
		if (id !== undefined) {
			const object = findObject(this.draft, id);
			if (!object || !isSelectable(object)) return;
		}
		if (this.selectedId !== id) this.#history.seal();
		this.selectedId = id;
	}

	/** Up and Down through selectable objects, wrapping (CNV-25). */
	selectAdjacent(direction: 1 | -1): void {
		const objects = selectableObjects(this.draft);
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

	name(object: BoxObject): string {
		const className = this.#className(object.classId) ?? copy.unknownClass;
		const sameClass = this.draft.objects.filter(
			(other) => other.classId === object.classId && isSelectable(other)
		);
		const ordinal = sameClass.findIndex((other) => other.id === object.id) + 1;
		return ordinal > 0 ? copy.objectName(className, ordinal) : className;
	}

	className(classId: string): string {
		return this.#className(classId) ?? copy.unknownClass;
	}

	/** Geometry to draw for `object`, including the gesture preview. */
	rectOf(object: BoxObject): Rect {
		const gesture = this.gesture;
		if ((gesture?.kind === 'move' || gesture?.kind === 'resize') && gesture.id === object.id)
			return gesture.preview;
		return object.rect;
	}

	// -- CanvasTool ----------------------------------------------------------

	get active(): boolean {
		return this.gesture !== undefined && this.gesture.kind !== 'select';
	}

	get gestureCursor(): string {
		const gesture = this.gesture;
		if (!gesture) return 'default';
		if (gesture.kind === 'move') return 'grabbing';
		if (gesture.kind === 'resize')
			return cursorFor({ kind: 'handle', id: gesture.id, handle: gesture.handle });
		if (gesture.kind === 'create') return 'crosshair';
		return 'pointer';
	}

	get #redrawTarget() {
		const target = this.redrawBox;
		const selected = this.selected;
		return target &&
			selected?.id === target.id &&
			selected.version === target.version &&
			isEditable(selected)
			? target
			: undefined;
	}

	#hit(input: ToolPointer, frame: ToolFrame) {
		const draft = this.pendingBoxes.length
			? { objects: this.draft.objects.filter((o) => !this.pendingBoxes.includes(o.id)) }
			: this.draft;
		return hitTest(draft, this.selectedId, input.point, {
			image: frame.image,
			scale: frame.transform.scale,
			pointer: input.pointer,
			canCreate: this.canCreate || !!this.#redrawTarget,
			readOnly: this.readOnly
		});
	}

	hover(input: ToolPointer, frame: ToolFrame): string {
		return cursorFor(this.#hit(input, frame));
	}

	pointerDown(input: ToolPointer, frame: ToolFrame): boolean {
		const hit = this.#hit(input, frame);
		if (hit.kind === 'select') this.select(hit.id);
		const gesture = beginGesture(
			this.draft,
			hit,
			input.point,
			{
				image: frame.image,
				scale: frame.transform.scale
			},
			this.#redrawTarget
		);
		this.gesture = gesture;
		return gesture !== undefined;
	}

	pointerMove(input: ToolPointer, frame: ToolFrame): void {
		const gesture = this.gesture;
		if (!gesture || (this.readOnly && gesture.kind !== 'select')) return;
		this.gesture = updateGesture(gesture, input.point, {
			image: frame.image,
			scale: frame.transform.scale
		});
	}

	pointerUp(input: ToolPointer, frame: ToolFrame): void {
		const gesture = this.gesture;
		if (!gesture) return;
		if (this.readOnly) {
			this.gesture = undefined;
			return;
		}
		const finished = updateGesture(gesture, input.point, {
			image: frame.image,
			scale: frame.transform.scale
		});
		this.gesture = undefined;
		if (
			finished.kind === 'create' &&
			finished.replacement &&
			(this.#redrawTarget?.id !== finished.replacement.id ||
				this.#redrawTarget.version !== finished.replacement.version)
		)
			return;

		const edit = commitGesture(this.draft, finished, {
			image: frame.image,
			scale: frame.transform.scale,
			classId: this.classId,
			newId: this.#newId
		});
		if (edit) {
			this.#history.seal();
			this.apply(edit);
		}
	}

	cancel(): void {
		this.gesture = undefined;
	}

	keydown(event: KeyboardEvent, frame: ToolFrame): boolean {
		if (this.readOnly) return false;
		const command = keyCommand(event);
		if (!command) return false;
		if (command.kind === 'create') {
			if (!this.canCreate || this.gesture) return false;
			this.#history.seal();
			this.apply({
				kind: 'add',
				object: {
					id: this.#newId(),
					classId: this.classId,
					rect: keyboardCreateRect(frame.visible, frame.image),
					role: 'editable'
				}
			});
			return true;
		}
		const selected = this.selected;
		if (!selected || !isEditable(selected) || this.gesture) return false;
		const rect = applyKeyCommand(selected.rect, command, frame.image);
		if (rectChanged(selected.rect, rect, frame.image))
			this.apply(
				{ kind: 'change', id: selected.id, rect, before: selected.rect },
				`keys:${selected.id}`
			);
		// Consumed even at the image edge, so an arrow never falls through to object navigation.
		return true;
	}

	get description(): string {
		const objects = selectableObjects(this.draft);
		const parts = [copy.objectCount(objects.length)];
		const selected = this.selected;
		if (selected) {
			const size = pixelSize(this.rectOf(selected));
			parts.push(
				copy.selected(
					this.name(selected),
					objects.findIndex((object) => object.id === selected.id) + 1,
					objects.length,
					copy.spokenSize(size.width, size.height)
				)
			);
		} else parts.push(copy.nothingSelected);
		if (this.readOnly) parts.push(copy.readOnly);
		else {
			if (selected && isEditable(selected)) parts.push(copy.keysEditable);
			if (this.canCreate) parts.push(copy.keysCreate);
		}
		return parts.join(' ');
	}

	get focusTarget(): Rect | undefined {
		const selected = this.selected;
		return selected ? this.rectOf(selected) : undefined;
	}
}

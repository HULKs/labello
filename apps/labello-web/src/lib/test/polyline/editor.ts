/**
 * A test-only polyline editor (F9 design probe, never shipped). It proves a
 * kind can register outside the core: nothing under `canvas/` names it.
 */
import type { Point } from '#lib/canvas/geometry.js';
import type { EditorInit } from '#lib/canvas/editors/module.js';
import type { EditingTool, ToolPointer } from '#lib/canvas/types.js';

export interface PolylineDraft {
	lines: { id: string; classId: string; points: Point[] }[];
}

export class PolylineEditor implements EditingTool<PolylineDraft> {
	draft: PolylineDraft;
	readOnly: boolean;
	selectedId: string | undefined;
	#pending: Point[] | undefined;
	#undo: PolylineDraft[] = [];
	#init: EditorInit<PolylineDraft>;

	constructor(init: EditorInit<PolylineDraft>) {
		this.#init = init;
		this.draft = init.draft ?? { lines: [] };
		this.readOnly = init.readOnly ?? false;
	}

	get active() {
		return this.#pending !== undefined;
	}
	readonly gestureCursor = 'crosshair';
	get canUndo() {
		return !this.readOnly && this.#undo.length > 0;
	}
	readonly canRedo = false;
	readonly canDelete = false;
	get objectCount() {
		return this.draft.lines.length;
	}
	get description() {
		return `${this.draft.lines.length} polylines`;
	}
	readonly focusTarget = undefined;

	hover() {
		return 'crosshair';
	}
	pointerDown(input: ToolPointer) {
		if (this.readOnly) return false;
		this.#pending = [input.point];
		return true;
	}
	pointerMove(input: ToolPointer) {
		this.#pending?.push(input.point);
	}
	pointerUp(input: ToolPointer) {
		const points = this.#pending;
		this.#pending = undefined;
		if (!points) return;
		this.#undo.push(this.draft);
		const id = this.#init.newId?.() ?? `line-${this.draft.lines.length + 1}`;
		this.draft = {
			lines: [
				...this.draft.lines,
				{ id, classId: this.#init.classId ?? '', points: [...points, input.point] }
			]
		};
		this.#init.onChange?.({ draft: this.draft, cause: 'edit' });
	}
	cancel() {
		this.#pending = undefined;
	}
	keydown() {
		return false;
	}
	load(draft: PolylineDraft) {
		this.draft = draft;
		this.#undo = [];
	}
	replace(draft: PolylineDraft) {
		this.#undo.push(this.draft);
		this.draft = draft;
		this.#init.onChange?.({ draft, cause: 'edit' });
	}
	select(id: string | undefined) {
		this.selectedId = id;
	}
	undo() {
		const previous = this.readOnly ? undefined : this.#undo.pop();
		if (!previous) return false;
		this.draft = previous;
		this.#init.onChange?.({ draft: previous, cause: 'undo' });
		return true;
	}
	redo() {
		return false;
	}
	deleteSelected() {
		return false;
	}
	selectAdjacent() {}
}

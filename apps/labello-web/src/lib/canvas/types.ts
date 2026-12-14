/**
 * The boundary between the viewport and the editors registered for each
 * annotation kind (decision 04, Tool boundary; F9). The viewport owns the
 * transform, hit tolerance, pointer capture, navigation and cancellation; a
 * tool owns its geometry, gestures, keyboard commands and description.
 */
import type { Point, Rect, Size } from './geometry.js';
import type { PointerKind } from './hit-tolerance.js';
import type { Transform } from './transform.js';

export interface ToolFrame {
	image: Size;
	container: Size;
	transform: Transform;
	/** The part of the image on screen, in original pixels. */
	visible: Rect;
}

export interface ToolPointer {
	/** Original-image pixels. */
	point: Point;
	pointer: PointerKind;
}

export interface CanvasTool {
	/** The cursor over `input` while no gesture runs. */
	hover(input: ToolPointer, frame: ToolFrame): string;
	/** A primary press. Returns whether the tool started a gesture and wants the pointer. */
	pointerDown(input: ToolPointer, frame: ToolFrame): boolean;
	pointerMove(input: ToolPointer, frame: ToolFrame): void;
	/** Commit the gesture. */
	pointerUp(input: ToolPointer, frame: ToolFrame): void;
	/** Abandon the gesture without an edit: Escape, lost capture, navigation took over. */
	cancel(): void;
	/** Whether a gesture is in flight. */
	readonly active: boolean;
	/** The cursor while a gesture is in flight. */
	readonly gestureCursor: string;
	/** A key on the focused canvas. Returns whether the tool consumed it. */
	keydown(event: KeyboardEvent, frame: ToolFrame): boolean;
	/** The canvas's accessible description: objects and selection, never coordinates alone. */
	readonly description: string;
	/** What Refocus brings into view. */
	readonly focusTarget: Rect | undefined;
}

export type EditCause = 'edit' | 'undo' | 'redo';

/** A committed change to an editor's draft, whatever its geometry. */
export interface DraftChange<Draft> {
	draft: Draft;
	cause: EditCause;
}

/**
 * A registered editor: a canvas tool with a draft, grouped undo and object
 * navigation. Catalogue actions reach any kind's editor through this.
 */
export interface EditingTool<Draft = unknown> extends CanvasTool {
	readonly draft: Draft;
	/** Select only. Turning it on abandons the gesture in flight; undo and edits are no-ops. */
	readOnly: boolean;
	readonly canUndo: boolean;
	readonly canRedo: boolean;
	readonly canDelete: boolean;
	/** Objects the list and Up/Down reach. */
	readonly objectCount: number;
	/** Replace the draft from the host (a claim, a recovered draft). Clears undo. */
	load(draft: Draft): void;
	/** Replace the draft as one edit that Undo returns from. */
	replace(draft: Draft): void;
	select(id: string | undefined): void;
	undo(): boolean;
	redo(): boolean;
	deleteSelected(): boolean;
	selectAdjacent(direction: 1 | -1): void;
}

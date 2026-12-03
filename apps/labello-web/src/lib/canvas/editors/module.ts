/**
 * The editor-module contract (F9): what one annotation kind supplies to the
 * registry. Kind-agnostic; no kind is named here.
 */
import type { Component } from 'svelte';
import type { KindKey } from '#lib/api/contract.js';
import type { RendererPalette } from '#lib/design/palette.js';
import type { Size } from '../geometry.js';
import type { DraftChange, EditingTool, ToolFrame } from '../types.js';

/** What a host knows when it opens an editor; the draft comes from the same kind's codec. */
export interface EditorInit<Draft> {
	draft?: Draft;
	/** Class for new objects. */
	classId?: string;
	/** Blank space starts a new object. */
	canCreate?: boolean;
	readOnly?: boolean;
	/** Display names for the accessible description and tags. */
	className?: (classId: string) => string | undefined;
	newId?: () => string;
	onChange?: (change: DraftChange<Draft>) => void;
}

export interface OverlayProps<Editor> {
	editor: Editor;
	frame: ToolFrame;
	palette: RendererPalette;
}

export interface ObjectListProps<Editor> {
	editor: Editor;
	palette: RendererPalette;
	class?: string;
}

export interface InspectorProps<Editor> {
	editor: Editor;
	image: Size;
	/** Class colours, for kinds whose fields show them. */
	palette?: RendererPalette;
	class?: string;
}

/** One annotation kind's editor, typed by its own draft and editor. */
export interface EditorModule<Draft, Editor extends EditingTool<Draft>> {
	key: KindKey;
	/** The draft schema properties this editor reads and writes. */
	draftFields: readonly string[];
	/** The `EditorGeometry` kind it produces, as the module names it. */
	geometry: string;
	create(init: EditorInit<Draft>): Editor;
	/** Draws the editor's objects, preview and handles over the image. */
	Overlay: Component<OverlayProps<Editor>>;
	/** The accessible list mirrored with the canvas. */
	ObjectList: Component<ObjectListProps<Editor>>;
	/** Exact geometry fields for the selected object, when the kind has them. */
	Inspector?: Component<InspectorProps<Editor>>;
}

/**
 * A module with its draft and editor types erased, as the registry holds it.
 * Sound because a host passes each component only the editor the same
 * module's `create` returned, and only a draft from the same kind's codec.
 */
export type RegisteredEditor = EditorModule<unknown, EditingTool>;

/** Register a module: the one place its types are erased. */
export function defineEditorModule<Draft, Editor extends EditingTool<Draft>>(
	module: EditorModule<Draft, Editor>
): RegisteredEditor {
	return module as unknown as RegisteredEditor;
}

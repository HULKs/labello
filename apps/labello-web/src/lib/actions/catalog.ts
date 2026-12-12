import { actionCopy } from '#lib/strings/en.js';
import { chordsEqual, chordToString, parseChord, type Chord } from './chords.js';

/**
 * The one action catalogue (decision 15, Action catalog). Every button label,
 * More menu item, command search row and shortcut comes from here, so a
 * command has one name and one key wherever it appears.
 *
 * Contexts and default chords mirror `UserAction` in
 * `crates/labello-domain/src/keybindings.rs`; `binding` is that action's
 * persisted ID, which personal shortcut overrides are keyed by. Several
 * decision actions share `next_image`: they are the variants of the one
 * primary decision and are never available together.
 */
export type ActionContext =
	| 'global'
	| 'workWorkspace'
	| 'workImage'
	| 'annotateWorkspace'
	| 'annotateImage'
	| 'annotateNoImage'
	| 'review'
	| 'inspect'
	| 'data';

export type BindingId =
	| 'next_image'
	| 'previous_image'
	| 'undo_edit'
	| 'redo_edit'
	| 'save_annotations'
	| 'skip_assignment'
	| 'delete_annotation'
	| 'open_tutorial'
	| 'toggle_workflow_panel'
	| 'toggle_inspector_panel'
	| 'open_settings'
	| 'select_previous_workflow'
	| 'select_next_workflow'
	| 'select_previous_object'
	| 'select_next_object'
	| 'select_previous_prelabel'
	| 'select_next_prelabel'
	| 'accept_prelabel'
	| 'discard_prelabel'
	| 'toggle_keypoint_hidden'
	| 'mark_keypoint_absent'
	| 'add_missing_object'
	| 'retry_image_load'
	| 'toggle_pan_mode'
	| 'zoom_in'
	| 'zoom_out'
	| 'fit_image'
	| 'refocus_object'
	| 'accept_review_object'
	| 'reject_review_object';

export type ActionGroup =
	| 'decision'
	| 'workflow'
	| 'navigation'
	| 'panels'
	| 'editing'
	| 'suggestions'
	| 'keypoints'
	| 'view'
	| 'review'
	| 'inspect'
	| 'data'
	| 'app';

/**
 * Where an action sits when a bar runs out of room. `pinned` never leaves the
 * bar: the primary decision, side toggles, fit and refocus stay reachable at
 * every width (decision 15, Viewports). Otherwise lower numbers stay longer.
 */
export type OverflowPriority = 'pinned' | number;

interface ActionSpec {
	shortcuts?: readonly string[];
	binding?: BindingId;
	context: ActionContext;
	group: ActionGroup;
	overflow: OverflowPriority;
	/**
	 * Completion actions send a workflow command: the decisions and the
	 * commands that start, recheck, reload or retry work. They follow the
	 * activation contract in `activation-gate.ts`: a fresh press, and nothing
	 * more until every press since the last one has been released.
	 */
	completion?: boolean;
	destructive?: boolean;
	/** Dispatch even while focus is in a text field (command search only). */
	allowInText?: boolean;
}

const specs = {
	confirmAndNext: {
		shortcuts: ['Space'],
		binding: 'next_image',
		context: 'workImage',
		group: 'decision',
		overflow: 'pinned',
		completion: true
	},
	submitAndNext: {
		shortcuts: ['Space'],
		binding: 'next_image',
		context: 'workImage',
		group: 'decision',
		overflow: 'pinned',
		completion: true
	},
	confirmNoObjects: {
		shortcuts: ['Space'],
		binding: 'next_image',
		context: 'workImage',
		group: 'decision',
		overflow: 'pinned',
		completion: true
	},
	approve: {
		shortcuts: ['Space'],
		binding: 'next_image',
		context: 'workImage',
		group: 'decision',
		overflow: 'pinned',
		completion: true
	},
	submitCorrection: {
		shortcuts: ['Space'],
		binding: 'next_image',
		context: 'workImage',
		group: 'decision',
		overflow: 'pinned',
		completion: true
	},
	// Converting a box to a pose (package 34): resolving one source box, and
	// submitting the whole image once every box is resolved.
	saveObject: {
		shortcuts: ['Space'],
		binding: 'next_image',
		context: 'workImage',
		group: 'decision',
		overflow: 'pinned',
		completion: true
	},
	nextCompanionGuide: {
		shortcuts: ['Space'],
		binding: 'next_image',
		context: 'workImage',
		group: 'decision',
		overflow: 'pinned',
		completion: true
	},
	saveDiscovery: {
		shortcuts: ['Space'],
		binding: 'next_image',
		context: 'workImage',
		group: 'decision',
		overflow: 'pinned',
		completion: true
	},
	editDiscovery: {
		shortcuts: ['Space'],
		binding: 'next_image',
		context: 'workImage',
		group: 'decision',
		overflow: 'pinned',
		completion: true
	},
	removeDiscovery: {
		shortcuts: ['Space'],
		binding: 'next_image',
		context: 'workImage',
		group: 'decision',
		overflow: 'pinned',
		completion: true
	},
	submitImage: {
		shortcuts: ['Space'],
		binding: 'next_image',
		context: 'workImage',
		group: 'decision',
		overflow: 'pinned',
		completion: true
	},
	// Opens the reason; only confirmExclusion records anything.
	excludeObject: { context: 'workImage', group: 'editing', overflow: 4 },
	confirmExclusion: {
		context: 'workImage',
		group: 'workflow',
		overflow: 48,
		completion: true,
		destructive: true
	},
	// Workflow commands on the workspace's notices. No shortcuts: each is
	// offered only while its control is on screen.
	deleteCompanionBox: {
		context: 'workImage',
		group: 'workflow',
		overflow: 53,
		completion: true,
		destructive: true
	},
	revisitGuide: { context: 'workImage', group: 'workflow', overflow: 49, completion: true },
	reconcileCompanion: {
		context: 'workImage',
		group: 'workflow',
		overflow: 50,
		completion: true,
		destructive: true
	},
	refreshDiscovery: { context: 'workImage', group: 'workflow', overflow: 51, completion: true },
	restoreDiscovery: { context: 'workImage', group: 'editing', overflow: 52 },
	startWork: { context: 'workWorkspace', group: 'workflow', overflow: 27, completion: true },
	checkForWork: { context: 'workWorkspace', group: 'workflow', overflow: 28, completion: true },
	reloadObject: { context: 'workImage', group: 'workflow', overflow: 29, completion: true },
	retryConfirmation: {
		context: 'workImage',
		group: 'workflow',
		overflow: 32,
		completion: true
	},
	takeOver: { context: 'workWorkspace', group: 'workflow', overflow: 33, completion: true },
	retrySave: { context: 'workImage', group: 'workflow', overflow: 34, completion: true },
	// Draft protection on this device (decision 13, D12). Local choices, no server command.
	retryDraftRead: { context: 'workImage', group: 'editing', overflow: 35 },
	continueUnprotected: { context: 'workImage', group: 'editing', overflow: 36 },
	retryDeviceSave: { context: 'workImage', group: 'editing', overflow: 37 },
	discardRestored: { context: 'workImage', group: 'editing', overflow: 38 },
	keepMyChanges: { context: 'workImage', group: 'editing', overflow: 39 },
	useCurrentVersion: { context: 'workImage', group: 'editing', overflow: 42 },
	copyMyChanges: { context: 'workWorkspace', group: 'editing', overflow: 43 },
	discardMyChanges: { context: 'workWorkspace', group: 'editing', overflow: 44 },
	retryRecoveryScan: { context: 'workImage', group: 'editing', overflow: 45 },
	continueWithoutRecovery: { context: 'workImage', group: 'editing', overflow: 46 },
	// Offered only inside the discard confirmation, for exactly the entries it lists.
	confirmDiscard: { context: 'workWorkspace', group: 'editing', overflow: 47 },
	previous: {
		shortcuts: ['ArrowLeft'],
		binding: 'previous_image',
		context: 'workWorkspace',
		group: 'navigation',
		overflow: 1
	},
	skip: {
		shortcuts: ['X'],
		binding: 'skip_assignment',
		context: 'workWorkspace',
		group: 'navigation',
		overflow: 2
	},
	previousWorkflow: {
		shortcuts: ['['],
		binding: 'select_previous_workflow',
		context: 'annotateWorkspace',
		group: 'navigation',
		overflow: 30
	},
	nextWorkflow: {
		shortcuts: [']'],
		binding: 'select_next_workflow',
		context: 'annotateWorkspace',
		group: 'navigation',
		overflow: 31
	},
	toggleWorkflowPanel: {
		shortcuts: ['W'],
		binding: 'toggle_workflow_panel',
		context: 'workWorkspace',
		group: 'panels',
		overflow: 'pinned'
	},
	toggleInspectorPanel: {
		shortcuts: ['I'],
		binding: 'toggle_inspector_panel',
		context: 'workWorkspace',
		group: 'panels',
		overflow: 'pinned'
	},
	openTutorial: {
		shortcuts: ['?'],
		binding: 'open_tutorial',
		context: 'workWorkspace',
		group: 'panels',
		overflow: 20
	},
	openSettings: {
		shortcuts: ['Primary+,'],
		binding: 'open_settings',
		context: 'workWorkspace',
		group: 'app',
		overflow: 40
	},
	undo: {
		shortcuts: ['Primary+Z'],
		binding: 'undo_edit',
		context: 'annotateImage',
		group: 'editing',
		overflow: 5
	},
	redo: {
		shortcuts: ['Primary+Shift+Z'],
		binding: 'redo_edit',
		context: 'annotateImage',
		group: 'editing',
		overflow: 6
	},
	save: {
		shortcuts: ['Primary+S'],
		binding: 'save_annotations',
		context: 'annotateImage',
		group: 'editing',
		overflow: 7
	},
	deleteObject: {
		shortcuts: ['Delete'],
		binding: 'delete_annotation',
		context: 'workImage',
		group: 'editing',
		overflow: 10,
		destructive: true
	},
	deletePose: { context: 'workImage', group: 'editing', overflow: 16, destructive: true },
	previousObject: {
		shortcuts: ['ArrowUp'],
		binding: 'select_previous_object',
		context: 'annotateImage',
		group: 'editing',
		overflow: 12
	},
	nextObject: {
		shortcuts: ['ArrowDown'],
		binding: 'select_next_object',
		context: 'annotateImage',
		group: 'editing',
		overflow: 13
	},
	addMissingObject: {
		shortcuts: ['M'],
		binding: 'add_missing_object',
		context: 'annotateImage',
		group: 'editing',
		overflow: 14
	},
	previousSuggestion: {
		shortcuts: ['Shift+ArrowUp'],
		binding: 'select_previous_prelabel',
		context: 'annotateImage',
		group: 'suggestions',
		overflow: 16
	},
	nextSuggestion: {
		shortcuts: ['Shift+ArrowDown'],
		binding: 'select_next_prelabel',
		context: 'annotateImage',
		group: 'suggestions',
		overflow: 17
	},
	acceptSuggestion: {
		shortcuts: ['A'],
		binding: 'accept_prelabel',
		context: 'annotateImage',
		group: 'suggestions',
		overflow: 8
	},
	discardSuggestion: {
		shortcuts: ['D'],
		binding: 'discard_prelabel',
		context: 'annotateImage',
		group: 'suggestions',
		overflow: 9
	},
	toggleOccluded: {
		shortcuts: ['H'],
		binding: 'toggle_keypoint_hidden',
		context: 'workImage',
		group: 'keypoints',
		overflow: 11
	},
	markNotPresent: {
		shortcuts: ['N'],
		binding: 'mark_keypoint_absent',
		context: 'annotateImage',
		group: 'keypoints',
		overflow: 15
	},
	togglePan: {
		shortcuts: ['P'],
		binding: 'toggle_pan_mode',
		context: 'workImage',
		group: 'view',
		overflow: 3
	},
	zoomIn: {
		shortcuts: ['+'],
		binding: 'zoom_in',
		context: 'workImage',
		group: 'view',
		overflow: 21
	},
	zoomOut: {
		shortcuts: ['-'],
		binding: 'zoom_out',
		context: 'workImage',
		group: 'view',
		overflow: 22
	},
	fit: {
		shortcuts: ['0'],
		binding: 'fit_image',
		context: 'workImage',
		group: 'view',
		overflow: 'pinned'
	},
	refocus: {
		shortcuts: ['R'],
		binding: 'refocus_object',
		context: 'workImage',
		group: 'view',
		overflow: 'pinned'
	},
	retryImage: {
		shortcuts: ['R'],
		binding: 'retry_image_load',
		context: 'annotateNoImage',
		group: 'navigation',
		overflow: 'pinned'
	},
	// Decision 04: an explicit, bounded original-detail load with a button and a shortcut.
	loadOriginalDetail: { shortcuts: ['L'], context: 'workImage', group: 'view', overflow: 24 },
	showSuppressed: { context: 'workImage', group: 'view', overflow: 25 },
	acceptReviewObject: {
		shortcuts: ['Y'],
		binding: 'accept_review_object',
		context: 'review',
		group: 'review',
		overflow: 4
	},
	rejectReviewObject: {
		shortcuts: ['N'],
		binding: 'reject_review_object',
		context: 'review',
		group: 'review',
		overflow: 5
	},
	// A5: the Proposed / Original comparison toggle uses O.
	toggleOriginal: { shortcuts: ['O'], context: 'review', group: 'review', overflow: 6 },
	reset: { context: 'workImage', group: 'editing', overflow: 26, destructive: true },
	// Conversion panel (package 34).
	startConversion: { context: 'data', group: 'data', overflow: 'pinned' },
	repeatConversion: { context: 'data', group: 'data', overflow: 2 },
	cancelConversion: { context: 'data', group: 'data', overflow: 3 },
	// Administration and settings (package 40).
	saveConfiguration: { context: 'data', group: 'data', overflow: 'pinned' },
	discardConfiguration: { context: 'data', group: 'data', overflow: 1 },
	uploadImages: { context: 'data', group: 'data', overflow: 'pinned' },
	scanImages: { context: 'data', group: 'data', overflow: 1 },
	savePreferences: { context: 'data', group: 'data', overflow: 'pinned' },
	// Inspect (package 35). Image navigation follows the gallery convention.
	nextImage: { shortcuts: ['J'], context: 'inspect', group: 'inspect', overflow: 1 },
	previousImage: { shortcuts: ['K'], context: 'inspect', group: 'inspect', overflow: 2 },
	returnToReview: { context: 'inspect', group: 'inspect', overflow: 3 },
	openServerFolder: { context: 'data', group: 'data', overflow: 'pinned' },
	createDataset: { context: 'data', group: 'data', overflow: 'pinned' },
	importDataset: { context: 'data', group: 'data', overflow: 'pinned' },
	cancelImport: { context: 'data', group: 'data', overflow: 1 },
	exportDataset: { context: 'data', group: 'data', overflow: 'pinned' },
	cancelExport: { context: 'data', group: 'data', overflow: 2 },
	createSnapshot: { context: 'data', group: 'data', overflow: 'pinned' },
	applyPredictionScope: { context: 'data', group: 'data', overflow: 2 },
	generatePredictions: { context: 'data', group: 'data', overflow: 'pinned' },
	searchActions: {
		shortcuts: ['Primary+K'],
		context: 'global',
		group: 'app',
		overflow: 41,
		allowInText: true
	}
} as const satisfies Record<string, ActionSpec>;

export type ActionId = keyof typeof specs;

export interface ActionDefinition extends ActionSpec {
	id: ActionId;
	/** The glossary name: the button label, menu item and command search row. */
	label: string;
	/** What the action does, for command search and the shortcut editor. */
	description: string;
	shortcuts: readonly string[];
}

export const actionIds = Object.keys(specs) as ActionId[];

export const catalog: Readonly<Record<ActionId, ActionDefinition>> = Object.fromEntries(
	actionIds.map((id) => {
		const spec: ActionSpec = specs[id];
		return [id, { id, ...spec, shortcuts: spec.shortcuts ?? [], ...actionCopy[id] }];
	})
) as Record<ActionId, ActionDefinition>;

/** Personal overrides keyed by the persisted binding ID, in catalogue chord notation. */
export type BindingOverrides = Partial<Record<BindingId, string>>;

export function shortcutsFor(id: ActionId, overrides: BindingOverrides = {}): Chord[] {
	const action = catalog[id];
	const override = action.binding ? overrides[action.binding] : undefined;
	return (override ? [override] : action.shortcuts).map(parseChord);
}

/**
 * Whether two contexts can be active together, so the same chord in both would
 * be ambiguous. A port of `UserAction::can_conflict_with`, with `global`
 * overlapping everything.
 */
export function contextsOverlap(a: ActionContext, b: ActionContext): boolean {
	if (a === 'global' || b === 'global') return true;
	const overlapping: Record<Exclude<ActionContext, 'global'>, readonly ActionContext[]> = {
		workWorkspace: [
			'workWorkspace',
			'workImage',
			'annotateWorkspace',
			'annotateImage',
			'annotateNoImage',
			'review'
		],
		workImage: [
			'workWorkspace',
			'workImage',
			'annotateWorkspace',
			'annotateImage',
			'review',
			'inspect'
		],
		annotateWorkspace: [
			'workWorkspace',
			'workImage',
			'annotateWorkspace',
			'annotateImage',
			'annotateNoImage'
		],
		annotateImage: ['workWorkspace', 'workImage', 'annotateWorkspace', 'annotateImage'],
		annotateNoImage: ['workWorkspace', 'annotateWorkspace', 'annotateNoImage'],
		review: ['workWorkspace', 'workImage', 'review'],
		// Inspect shares the image view tools (Fit, original detail) with work.
		inspect: ['workImage', 'inspect'],
		// Data panels (new dataset, import, export, snapshots, predictions) stand alone.
		data: ['data']
	};
	return overlapping[a].includes(b);
}

export interface ShortcutConflict {
	chord: string;
	actions: [ActionId, ActionId];
}

/** Pairs of actions that would answer the same chord in overlapping contexts. */
export function shortcutConflicts(overrides: BindingOverrides = {}): ShortcutConflict[] {
	const conflicts: ShortcutConflict[] = [];
	for (const [index, a] of actionIds.entries()) {
		for (const b of actionIds.slice(index + 1)) {
			const left = catalog[a];
			const right = catalog[b];
			if (left.binding && left.binding === right.binding) continue;
			if (!contextsOverlap(left.context, right.context)) continue;
			for (const chord of shortcutsFor(a, overrides)) {
				if (shortcutsFor(b, overrides).some((other) => chordsEqual(chord, other))) {
					conflicts.push({ chord: chordToString(chord), actions: [a, b] });
				}
			}
		}
	}
	return conflicts;
}

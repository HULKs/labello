import type { ClaimBlockReason, ErrorCode, ObjectSource } from '#lib/api/contract.js';

/**
 * English product strings (F1). Components read copy from here so a later
 * catalog can replace it without touching markup. Use the user's vocabulary:
 * images, workflows, objects, review. Never stage or transport names (U1).
 */

function unknownSource(source: never): never {
	throw new Error(`Unknown object source ${JSON.stringify(source)}`);
}

export interface Notice {
	title: string;
	body: string;
}

interface ActionCopy {
	label: string;
	description: string;
}

/**
 * Glossary names and plain descriptions for the action catalogue
 * (`#lib/actions/catalog.ts`). A button and its result share the verb.
 */
export const actionCopy = {
	confirmAndNext: {
		label: 'Confirm & next',
		description: 'Confirm the current object and open the next one.'
	},
	submitAndNext: {
		label: 'Submit & next',
		description: 'Submit this image for review and open the next one.'
	},
	confirmNoObjects: {
		label: 'Confirm no objects',
		description: 'Record that this image has no objects of this class, then open the next one.'
	},
	approve: { label: 'Approve', description: 'Approve this submission and open the next one.' },
	submitCorrection: {
		label: 'Submit correction',
		description: 'Save your corrections to this submission and open the next one.'
	},
	startWork: {
		label: 'Start labeling',
		description: 'Reserve the next object in this workflow and open it.'
	},
	checkForWork: {
		label: 'Check again',
		description: 'Ask again whether this workflow has an object for you.'
	},
	reloadObject: {
		label: 'Reload object',
		description: 'Load the current version of an object that changed elsewhere.'
	},
	retryConfirmation: {
		label: 'Retry confirmation',
		description: 'Send the confirmation that did not reach the server again.'
	},
	previous: { label: 'Previous', description: 'Go back to the image you worked on before.' },
	skip: {
		label: 'Skip',
		description: 'Keep your changes, hand this image back and continue with another.'
	},
	previousWorkflow: {
		label: 'Previous workflow',
		description: 'Switch to the previous workflow in the list.'
	},
	nextWorkflow: { label: 'Next workflow', description: 'Switch to the next workflow in the list.' },
	toggleWorkflowPanel: {
		label: 'Workflow panel',
		description: 'Show or hide the list of classes and workflows.'
	},
	toggleInspectorPanel: {
		label: 'Inspector panel',
		description: 'Show or hide the object list and object fields.'
	},
	openTutorial: {
		label: 'Instructions',
		description: 'Show or hide this workflow’s instructions.'
	},
	openSettings: { label: 'Settings', description: 'Open your keyboard shortcuts and preferences.' },
	undo: { label: 'Undo', description: 'Undo your last edit on this image.' },
	redo: { label: 'Redo', description: 'Redo the edit you just undid.' },
	save: { label: 'Save', description: 'Save your work on this image without leaving it.' },
	deleteObject: { label: 'Delete', description: 'Delete the selected object.' },
	previousObject: { label: 'Previous object', description: 'Select the previous object.' },
	nextObject: { label: 'Next object', description: 'Select the next object.' },
	addMissingObject: {
		label: 'Add missing object',
		description: 'Start a new object for something the list is missing.'
	},
	previousSuggestion: {
		label: 'Previous suggestion',
		description: 'Select the previous predicted object.'
	},
	nextSuggestion: { label: 'Next suggestion', description: 'Select the next predicted object.' },
	acceptSuggestion: {
		label: 'Accept suggestion',
		description: 'Keep the selected predicted object with your edits.'
	},
	discardSuggestion: {
		label: 'Discard suggestion',
		description: 'Remove the selected predicted object.'
	},
	toggleOccluded: {
		label: 'Occluded',
		description: 'Mark the current point as hidden behind something, or visible again.'
	},
	markNotPresent: {
		label: 'Not present',
		description: 'Record that an optional point is not in the image.'
	},
	togglePan: { label: 'Pan', description: 'Drag to move around a zoomed image.' },
	zoomIn: { label: 'Zoom in', description: 'Enlarge the image.' },
	zoomOut: { label: 'Zoom out', description: 'Shrink the image.' },
	fit: { label: 'Fit', description: 'Fit the whole image in view.' },
	refocus: { label: 'Refocus', description: 'Center and zoom to the current object.' },
	retryImage: { label: 'Retry', description: 'Try to open the next image again.' },
	loadOriginalDetail: {
		label: 'Load original detail',
		description: 'Load the image at full resolution for this view.'
	},
	showSuppressed: {
		label: 'Show suppressed',
		description: 'Show predicted objects that a nearby object replaced.'
	},
	acceptReviewObject: { label: 'Accept object', description: 'Accept the selected object.' },
	rejectReviewObject: { label: 'Reject object', description: 'Reject the selected object.' },
	toggleOriginal: {
		label: 'Show original',
		description: 'Switch between the proposed objects and the submission before correction.'
	},
	reset: { label: 'Reset', description: 'Discard your changes to this image.' },
	searchActions: {
		label: 'Search actions',
		description: 'Find any action you can take here and its shortcut.'
	}
} as const satisfies Record<string, ActionCopy>;

/** Copy for the shared design-system components. */
export const ui = {
	shortcut: (keys: string) => `Shortcut: ${keys}`,
	more: 'More',
	moreActions: 'More actions',
	close: 'Close',
	cancel: 'Cancel',
	dismiss: 'Dismiss',
	notifications: 'Notifications',
	searchPlaceholder: 'Search actions',
	searchEmpty: 'No action matches. Try a shorter word.',
	searchUnavailable: 'Not available here',
	required: 'Required',
	pixels: 'px',
	sortBy: 'Sort by',
	unsorted: 'Not sorted',
	/** A compact sort choice: numbers read lowest/highest first, text A to Z. */
	sortOption: (column: string, direction: 'ascending' | 'descending', numeric: boolean) =>
		`${column}, ${
			numeric
				? direction === 'ascending'
					? 'lowest first'
					: 'highest first'
				: direction === 'ascending'
					? 'A to Z'
					: 'Z to A'
		}`,
	fieldError: (label: string, error: string) => `${label}: ${error}`,
	progress: {
		label: (done: number, total: number) =>
			`Dataset progress: ${formatCount(done)} of ${formatCount(total)} images fully labeled. Open details`,
		heading: 'Dataset progress',
		summary: (done: number, total: number) =>
			`${formatCount(done)} of ${formatCount(total)} images fully labeled`,
		updating: 'Updating image counts',
		open: 'Open progress',
		segments: {
			done0: 'Fully labeled',
			done1: 'One workflow left',
			done2: 'Two workflows left',
			done3: 'Three or more left',
			out: 'Outside full coverage',
			unknown: 'Needs repair'
		}
	},
	grid: {
		label: 'Images by workflows left',
		legend: 'Legend',
		review: 'All remaining work is review',
		reviewClause: 'all remaining work is review',
		image: (label: string) => `Image ${label}`,
		bucket: (first: string, last: string) => `Images ${first} to ${last}`,
		left: {
			0: 'fully labeled',
			1: 'one workflow left',
			2: 'two workflows left',
			3: 'three or more workflows left',
			out: 'outside full coverage',
			unknown: 'needs repair'
		}
	},
	states: {
		complete: 'Completed',
		review: 'Awaiting review',
		progress: 'In progress',
		pending: 'Pending',
		correction: 'Needs correction',
		warning: 'Warning',
		danger: 'Error',
		excluded: 'Excluded',
		saved: 'Saved'
	}
};

const countFormat = new Intl.NumberFormat('en');

/** Counts with thousands separators and no decimals. */
export function formatCount(value: number): string {
	return countFormat.format(Math.round(value));
}

/** Pixel sizes as `56 × 56`, never with decimals. */
export function formatSize(width: number, height: number): string {
	return `${formatCount(width)} × ${formatCount(height)}`;
}

export const shell = {
	product: 'Labello',
	skipToWork: 'Skip to work area',
	searchActions: (keys: string) => `Search actions (${keys})`,
	workArea: 'Work area',
	datasetNav: 'Dataset',
	annotate: 'Annotate',
	signedInAs: (name: string) => `Signed in as ${name}`
};

export const signIn = {
	title: 'Sign in to Labello',
	body: 'Labello keeps your labeling progress with your account.',
	localAdmin: 'Sign in as local administrator',
	localAdminHint: 'Available on this computer only, for development.',
	github: 'Sign in with GitHub',
	noMethod:
		'No sign-in method is configured on this server. Ask the server operator to enable GitHub sign-in.',
	failed: 'Couldn’t sign in. Check that the Labello server is running, then try again.'
};

export const start = {
	title: 'Open a workflow',
	body: 'Enter the dataset and the workflow you want to label.',
	dataset: 'Dataset ID',
	workflow: 'Workflow ID',
	open: actionCopy.startWork.label,
	choose: 'Choose a workflow'
};

export const work = {
	pass: 'Objects',
	workflowLabel: (taskId: string) => `Workflow ${taskId}`,
	confirm: actionCopy.confirmAndNext.label,
	confirmShortcut: 'Space',
	confirmShortcutHint: 'Shortcut: Space',
	confirming: 'Confirming',
	acquiring: 'Finding the next object',
	opening: 'Opening this object',
	checkAgain: actionCopy.checkForWork.label,
	checkNow: 'Check now',
	retry: 'Retry',
	reload: actionCopy.reloadObject.label,
	confirmed: 'Confirmed.',
	confirmedNext: 'Confirmed. Finding the next object.',
	imageLabel: 'Image',
	objectLabel: 'Object',
	unavailableReason: 'Nothing to confirm yet',
	notStartedReason: 'Start labeling to get an object',
	notStarted: {
		title: 'Nothing reserved for you yet',
		body: 'Start labeling to reserve the next object in this workflow. Opening this page alone reserves nothing.'
	} satisfies Notice,
	source: (source: ObjectSource): string => {
		switch (source.kind) {
			case 'annotation':
				return 'Box drawn by an annotator';
			case 'prelabel':
				return 'Predicted box';
			case 'migration':
				return 'Box from a converted object';
			default:
				return unknownSource(source);
		}
	},
	sourceId: (source: ObjectSource): string => {
		switch (source.kind) {
			case 'annotation':
				return source.annotationId;
			case 'prelabel':
				return source.suggestionId;
			case 'migration':
				return source.objectGroupId;
			default:
				return unknownSource(source);
		}
	},
	empty: {
		title: 'No objects need confirming',
		body: 'Every object in this workflow is confirmed or reserved by someone else. New objects appear here when they are added.'
	} satisfies Notice,
	retryLater: {
		title: 'Objects are almost ready',
		body: 'Predictions are still loading or another annotator is finishing nearby work. Labello checks again automatically.'
	} satisfies Notice,
	blocked: {
		imbalanceLimit: {
			title: 'This workflow is ahead of the others',
			body: 'The dataset keeps its workflows balanced. Work on another workflow until the others catch up.'
		},
		reservationLimit: {
			title: 'Your queue is full',
			body: 'You already have images reserved in this workflow. Finish them before taking more.'
		},
		overviewLimit: {
			title: 'Overviews are waiting',
			body: 'Enough images in this workflow are waiting for their Overview. Objects work continues once those are done.'
		},
		preparationFailed: {
			title: 'Predictions couldn’t load',
			body: 'The prediction model for this workflow failed on the remaining images. Ask a dataset administrator to check it.'
		},
		legacyPassRequiresMigration: {
			title: 'This review pass needs migration',
			body: 'An older review pass is open for this image. Choose another item until the pass is migrated or completed.'
		},
		workflowDisabled: {
			title: 'This workflow is turned off',
			body: 'A dataset administrator has turned off annotation for this workflow. Ask them to turn it on.'
		}
	} satisfies Record<ClaimBlockReason, Notice>,
	conflict:
		'This object changed after you opened it. Reload it to see the current version, then confirm again.',
	confirmUnreachable:
		'Couldn’t reach the server. Your confirmation isn’t recorded yet. Retry sends the same confirmation.',
	unexpected:
		'Labello received a response it doesn’t understand. Reload the page to get the current version.',
	rejected: {
		validation: {
			title: 'The server rejected this request',
			body: 'Reload the page. If it happens again, report it with the reference below.'
		},
		sessionExpired: {
			title: 'Your session expired',
			body: 'Labello no longer recognizes your sign-in. Sign in again to continue where you left off.'
		},
		csrfFailure: {
			title: 'Labello couldn’t verify this request',
			body: 'Reload the page to refresh your sign-in, then try again.'
		},
		methodNotAllowed: {
			title: 'This page is out of date',
			body: 'The server no longer accepts this request. Reload the page to get the current version.'
		},
		payloadTooLarge: {
			title: 'This request is too large',
			body: 'The server accepts less data at once. Reload the page. If it happens again, report it with the reference below.'
		},
		staleInspectionSequence: {
			title: 'The image changed',
			body: 'Refresh the image and confirm which workflows to return.'
		},
		staleInspectionCursor: {
			title: 'The image list changed',
			body: 'Reload the first page to continue browsing.'
		},
		unsupportedFocusRule: {
			title: 'This server cannot read the stored focus rule',
			body: 'Ask a server administrator to check the dataset’s scoring history.'
		},
		archiveTooLarge: {
			title: 'This export is too large to download',
			body: 'The export is bigger than the server allows. Ask a server administrator to raise the export size limit.'
		},
		busy: {
			title: 'The server is busy',
			body: 'Wait a moment, then try again.'
		},
		unauthenticated: {
			title: 'You’re signed out',
			body: 'Your session ended. Sign in again to continue where you left off.'
		},
		forbidden: {
			title: 'You can’t annotate this dataset',
			body: 'Your account has no annotator role here. Ask a dataset administrator for access.'
		},
		notFound: {
			title: 'This dataset or workflow doesn’t exist',
			body: 'Check the address, or open the workflow from the dataset list.'
		},
		conflict: {
			title: 'This object changed',
			body: 'Someone else changed it while you were working. Check again to get the current version.'
		},
		internalError: {
			title: 'The server failed to answer',
			body: 'Try again in a moment. If it keeps failing, report it with the reference below.'
		}
	} satisfies Record<ErrorCode, Notice>,
	unreachable: {
		title: 'Couldn’t reach the server',
		body: 'Check your connection, then try again.'
	} satisfies Notice,
	reference: (requestId: string) => `Reference ${requestId}`
};

export const queueChoices = {
	dwell: 'Items before suggesting a switch',
	continue: 'Continue with other workflows',
	reviewNext: 'Needs review next',
	stay: 'Stay here',
	switchTo: (workflow: string) => `Switch to ${workflow}`,
	lastWorkflow: (images: number) =>
		images === 1
			? 'On one available image, this is the last workflow.'
			: `On ${formatCount(images)} available images, this is the last workflow.`,
	downstream: 'These images will need review after labeling.'
};

/** The annotation canvas, its object list and geometry fields (decision 04). */
export const canvas = {
	label: 'Annotation canvas',
	roleDescription: 'annotation canvas',
	viewTools: 'Image view',
	loading: 'Opening image',
	unavailable: 'Image preview unavailable',
	unavailableBody: 'The image did not load. Your objects are unchanged.',
	retry: 'Try again',
	objectName: (className: string, ordinal: number) => `${className} ${ordinal}`,
	/** The live size in original pixels on the active tag and in the list. */
	size: (width: number, height: number) => `${width} × ${height}`,
	spokenSize: (width: number, height: number) => `${width} by ${height} pixels`,
	suggested: (className: string) => `${className}, suggested`,
	roles: {
		editable: 'Saved',
		locked: 'Read only',
		suggested: 'Suggested, not confirmed',
		context: 'Other workflow',
		guide: 'Guide',
		suppressed: 'Suppressed'
	},
	editingState: 'Editing',
	suppressedBy: (name: string) => `Hidden behind ${name}`,
	objectCount: (count: number) =>
		count === 0 ? 'No objects' : count === 1 ? '1 object' : `${count} objects`,
	selected: (name: string, ordinal: number, total: number, size: string) =>
		`${name} selected, ${ordinal} of ${total}, ${size}.`,
	nothingSelected: 'Nothing selected.',
	keysEditable:
		'Arrow keys move the selected box, Shift with an arrow moves it 10 pixels, Alt with an arrow resizes it.',
	keysCreate: 'Enter adds a box in the middle of the view.',
	readOnly: 'View only.',
	/** The selected box's resize handles, named for screen readers and voice control. */
	handles: (name: string) =>
		`Resize handles for ${name}. Drag a handle, or press Alt with an arrow key.`,
	handleNames: {
		nw: 'Top left corner',
		n: 'Top edge',
		ne: 'Top right corner',
		e: 'Right edge',
		se: 'Bottom right corner',
		s: 'Bottom edge',
		sw: 'Bottom left corner',
		w: 'Left edge'
	},
	unknownClass: 'Unknown class',
	objectList: 'Objects',
	noObjects: 'No objects on this image yet.',
	fields: {
		legend: (name: string) => `Position and size of ${name}`,
		x: 'Left',
		y: 'Top',
		width: 'Width',
		height: 'Height',
		none: 'Select an object to see its position and size.'
	},
	quality: {
		preview: 'Data Saver preview',
		original: 'Original pixels'
	},
	detail: {
		loading: 'Loading original detail',
		loaded: 'Showing original pixels',
		tooLarge: 'The original is too large to load here. The preview stays on screen.',
		failed: 'Original detail did not load. The preview stays on screen.',
		unavailable: 'Original detail is not available for this image.'
	}
} as const;

/** Kinds the server lists that this client cannot edit (F9: unknown kinds are read-only). */
export const editors = {
	unknownKind: (name: string) => `${name} can be viewed but not edited in this version of Labello.`,
	unsupportedRevision: (name: string) =>
		`${name} uses a newer format than this version of Labello can edit.`,
	schemaMismatch: (name: string) =>
		`${name} changed format on the server. Reload Labello to edit it.`
} as const;

import type {
	AnnotationBlockReason,
	AnnotationIntent,
	ClaimBlockReason,
	DatasetRole,
	EditorChange,
	EditorGeometry,
	ReviewChange,
	EffectiveDecision,
	ErrorCode,
	ObjectSource,
	PassUnavailableReason,
	ReviewBlock,
	SuggestionReason,
	WorkPass
} from '#lib/api/contract.js';
import type { WorkContent } from '#lib/work/content.js';

/**
 * English product strings (F1). Components read copy from here so a later
 * catalog can replace it without touching markup. Use the user's vocabulary:
 * images, workflows, objects, review. Never stage or transport names (U1).
 */

function unknownSource(source: never): never {
	throw new Error(`Unknown object source ${JSON.stringify(source)}`);
}

/** The decision a command carries: a conversion's exclusion and pose share one intent. */
export type DecidedAs = AnnotationIntent['kind'] | 'exclude';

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
	saveObject: {
		label: 'Save object',
		description: 'Save this box’s pose and open the next object.'
	},
	nextCompanionGuide: {
		label: 'Next guide',
		description: 'Focus the next linked pose that needs a box on this image.'
	},
	deleteCompanionBox: {
		label: 'Delete box and continue',
		description: 'Remove this displayed companion box and finish its Objects item.'
	},
	saveDiscovery: {
		label: 'Save discovery',
		description: 'Save this added pose and stay in Overview.'
	},
	editDiscovery: {
		label: 'Save discovery changes',
		description: 'Update the selected discovery and stay in Overview.'
	},
	removeDiscovery: {
		label: 'Remove discovery',
		description: 'Remove the selected discovery and its derived box.'
	},
	revisitGuide: {
		label: 'Revisit source box',
		description: 'Open the selected resolved guide on this image.'
	},
	reconcileCompanion: {
		label: 'Reconcile companion box',
		description: 'Derive the linked box from the chosen pose version.'
	},
	refreshDiscovery: {
		label: 'Refresh Overview',
		description: 'Read the image after the discovery was saved.'
	},
	restoreDiscovery: {
		label: 'Use placement as a draft',
		description: 'Open the selected remembered placement for editing.'
	},
	submitImage: {
		label: 'Submit image',
		description: 'Submit the whole image once every box is converted or excluded.'
	},
	excludeObject: {
		label: 'Exclude object',
		description: 'Record why this box gets no pose.'
	},
	confirmExclusion: {
		label: 'Confirm exclusion',
		description: 'Record the chosen reason and leave this box without a pose.'
	},
	startConversion: {
		label: 'Start conversion',
		description: 'Make the boxes of the chosen workflow available for posing.'
	},
	repeatConversion: {
		label: 'Send again',
		description: 'Find out whether a conversion whose start got no answer is running.'
	},
	cancelConversion: {
		label: 'Cancel conversion',
		description: 'Stop the running conversion. Finished poses are kept.'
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
	takeOver: {
		label: 'Take over',
		description: 'Edit here the object open in another tab; that tab becomes read-only.'
	},
	retrySave: {
		label: 'Retry saving',
		description: 'Send your unsaved changes to the server again.'
	},
	retryDraftRead: {
		label: 'Read saved changes again',
		description: 'Read this device’s saved changes for this object again.'
	},
	continueUnprotected: {
		label: 'Continue without local protection',
		description:
			'Edit without saving changes on this device. Unsaved changes are lost if the page closes.'
	},
	retryDeviceSave: {
		label: 'Save on this device',
		description: 'Try again to save your changes on this device.'
	},
	discardRestored: {
		label: 'Discard',
		description: 'Discard the unsaved changes restored from this device.'
	},
	keepMyChanges: {
		label: 'Keep my changes',
		description: 'Use the changes saved on this device instead of the current version.'
	},
	useCurrentVersion: {
		label: 'Use current version',
		description: 'Discard the changes saved on this device and use the current version.'
	},
	copyMyChanges: {
		label: 'Copy my changes',
		description: 'Copy the changes waiting here so you can enter them again.'
	},
	discardMyChanges: {
		label: 'Discard my changes',
		description: 'Discard the listed changes and delete their earlier copies from this device.'
	},
	confirmDiscard: {
		label: 'Discard them',
		description: 'Discard exactly the changes the confirmation lists.'
	},
	retryRecoveryScan: {
		label: 'Check this device again',
		description: 'Look again for changes this device saved for this object in earlier sessions.'
	},
	continueWithoutRecovery: {
		label: 'Continue without them',
		description:
			'Continue without changes this device may hold from earlier sessions. They stay on this device.'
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
	deleteObject: {
		label: 'Delete',
		description: 'Clear the active point answer or delete the selected object.'
	},
	deletePose: {
		label: 'Delete pose',
		description: 'Delete the entire selected pose and all its answers.'
	},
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
	saveConfiguration: {
		label: 'Save changes',
		description: 'Save every staged change to this dataset’s settings.'
	},
	discardConfiguration: {
		label: 'Discard changes',
		description: 'Go back to this dataset’s saved settings.'
	},
	uploadImages: {
		label: 'Upload a folder',
		description: 'Choose a folder of images and add them to this dataset.'
	},
	scanImages: {
		label: 'Scan folders',
		description: 'Look for new and changed images in this dataset’s folders.'
	},
	savePreferences: {
		label: 'Save settings',
		description: 'Save your shortcuts and preferences to your account.'
	},
	nextImage: {
		label: 'Next image',
		description: 'Open the next image in this list.'
	},
	previousImage: {
		label: 'Previous image',
		description: 'Open the previous image in this list.'
	},
	openServerFolder: {
		label: 'Open folder',
		description: 'Open import settings for a server folder.'
	},
	createDataset: {
		label: 'Create dataset',
		description: 'Create the new dataset from the chosen source.'
	},
	importDataset: {
		label: 'Import dataset',
		description: 'Create a new dataset from the uploaded folder and its labels.'
	},
	cancelImport: {
		label: 'Cancel import',
		description: 'Stop this import and discard its uploaded files.'
	},
	exportDataset: {
		label: 'Export',
		description: 'Build a download of the finished images with these options.'
	},
	cancelExport: {
		label: 'Cancel export',
		description: 'Stop the running export of this dataset.'
	},
	applyPredictionScope: {
		label: 'Apply prediction scope',
		description: 'Apply the selected reset or resume action to this prediction scope.'
	},
	generatePredictions: {
		label: 'Generate predictions',
		description: 'Run the prediction model on the chosen workflows’ images.'
	},
	createSnapshot: {
		label: 'Create snapshot',
		description: 'Copy this dataset’s labels, configuration and history as they are now.'
	},
	returnToReview: {
		label: 'Return to review',
		description: 'Reopen completed workflows on this image for a new review, with a reason.'
	},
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
		label: (done: number, total: number, notice?: string) =>
			`Dataset progress: ${fullyLabeled(done, total)}. ${notice ? `${notice}. ` : ''}Open details`,
		heading: 'Dataset progress',
		summary: fullyLabeled,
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
	datasets: 'Datasets',
	destination: {
		annotate: 'Annotate',
		review: 'Review',
		inspect: 'Inspect',
		admin: 'Admin'
	},
	annotate: 'Annotate',
	signedInAs: (name: string) => `Signed in as ${name}`,
	openMenu: 'Open navigation',
	navigation: 'Navigation',
	statistics: 'Statistics',
	settings: 'Settings',
	about: 'About Labello',
	account: (name: string) => `Account: ${name}`,
	signOut: 'Sign out',
	signingOut: 'Signing out',
	signOutFailed: 'Couldn’t sign out, so you’re still signed in. Try again.',
	/** Another tab switched this browser to a different account while sign-out waited. */
	signOutChanged: {
		title: (name: string) => `Sign out ${name}?`,
		body: (name: string) =>
			`While Labello was getting ready to sign out, this browser switched to ${name} in another tab. Nothing was signed out.`,
		stay: 'Stay signed in',
		proceed: (name: string) => `Sign out ${name}`
	},
	/** Sign-out is held by work that is not known to be saved; the user decides. */
	signOutHold: {
		title: 'Sign out before your work is saved?',
		anyway: 'Sign out anyway',
		stalled: {
			body: 'Still saving… Your work hasn’t reached the server yet. Signing out now may lose changes that aren’t saved.',
			stay: 'Keep waiting'
		},
		unsaved: {
			body: 'Some changes in this tab aren’t saved yet. Signing out now may lose them.',
			stay: 'Stay signed in'
		},
		failed: {
			body: 'Labello couldn’t confirm that your work is saved. Signing out now may lose changes that aren’t saved yet.',
			stay: 'Stay signed in'
		}
	},
	signIn: 'Sign in',
	sessionCheck: {
		title: 'Checking your session…',
		body: 'The account in this browser changed in another tab. Labello is asking the server who is signed in.',
		failedTitle: 'Couldn’t check your session',
		failedBody:
			'The account in this browser changed in another tab, and the server didn’t answer. Check your connection, then try again.',
		retry: 'Check again'
	}
};

export const connection = {
	label: (status: string) => `Connection: ${status}`,
	status: {
		connecting: {
			title: 'Connecting',
			body: 'Labello is opening its live connection to the server.'
		},
		connected: {
			title: 'Connected',
			body: 'Changes from other people and other tabs appear here as they happen.'
		},
		reconnecting: {
			title: 'Reconnecting',
			body: 'The live connection dropped. Until it is back, Labello checks the server for changes every 20 seconds.'
		},
		offline: {
			title: 'Not connected',
			body: 'Labello can’t reach the server’s live connection. It checks for changes every 20 seconds and reconnects by itself.'
		}
	} satisfies Record<string, Notice>
};

const signInForDrafts =
	'Sign in with the same account to access drafts saved on this device. Unsaved changes may be lost.';

export const account = {
	expired: {
		title: 'Your session ended',
		body: signInForDrafts
	} satisfies Notice,
	signedOutElsewhere: {
		title: 'You signed out in another tab',
		body: signInForDrafts
	} satisfies Notice,
	switched: (next: string): Notice => ({
		title: `You’re now signed in as ${next}`,
		body: 'Another tab signed in with a different account. Drafts saved on this device stay with their owner.'
	})
};

export const update = {
	waiting: 'Labello was updated. This tab reloads as soon as your work is saved.',
	waitingUnsaved:
		'Labello was updated. This tab reloads once your changes are saved on this device.',
	blocked: 'This tab still runs the previous version of Labello.',
	reloadNow: 'Reload now',
	/** The reload is held by work that is not known to be saved; the user decides. */
	held: {
		stalled: 'Still saving… Reloading now may lose changes that aren’t saved yet.',
		unsaved: 'Some changes in this tab aren’t saved yet, so Labello didn’t reload.',
		failed: 'Labello couldn’t confirm that your work is saved, so it didn’t reload.'
	},
	keepWaiting: 'Keep waiting',
	keepWorking: 'Keep working',
	reloadAnyway: 'Reload anyway',
	reloadAnywayHint: 'Unsaved changes may be lost.',
	details: 'About this update'
};

export const about = {
	title: 'About Labello',
	body: 'The version of this app and of the server it talks to. Include both when you report a problem.',
	web: 'This app',
	server: 'Server',
	release: 'Release',
	commit: 'Commit',
	development: 'Development build',
	unknown: 'Not recorded',
	loading: 'Checking the server',
	unavailable: 'Couldn’t reach the server to read its version.',
	retry: 'Check again',
	mismatch: {
		title: 'This app and the server are different versions',
		body: 'Reload to get the version that matches the server. Labello waits for your work to be saved first.'
	} satisfies Notice,
	copy: 'Copy build details',
	copied: 'Build details copied.',
	copyFailed: 'Your browser blocked copying. Select the details below and copy them yourself.',
	manualCopy: 'Build details',
	backToWork: 'Back to Labello'
};

export const catalog = {
	title: 'Datasets',
	body: 'Choose a dataset to work on. You see the datasets where you have a role.',
	images: (count: number) => `${formatCount(count)} ${count === 1 ? 'image' : 'images'}`,
	roles: {
		annotator: 'Annotator',
		reviewer: 'Reviewer',
		adjudicator: 'Adjudicator (retired)',
		data_admin: 'Data admin'
	} satisfies Record<DatasetRole, string>,
	rolesLabel: 'Your roles',
	noRoles: 'No role yet',
	lastOpened: 'Last opened',
	newDataset: 'New dataset',
	actionsFor: (name: string) => `Open ${name}`,
	statisticsFor: (name: string) => `Statistics for ${name}`,
	empty: {
		title: 'No datasets yet',
		body: 'Ask a dataset administrator to add you to a dataset. It appears here once you have a role.'
	} satisfies Notice,
	emptyCreator: {
		title: 'No datasets yet',
		body: 'Create the first dataset from images on the server, or import one with existing labels.'
	} satisfies Notice,
	failed: {
		title: 'Couldn’t load your datasets',
		body: 'Check your connection, then try again.'
	} satisfies Notice,
	stale: 'Couldn’t refresh the list. It may be out of date.',
	retry: 'Try again',
	loading: 'Loading…'
};

export const access = {
	noDataset: (datasetId: string): Notice => ({
		title: 'This dataset isn’t available to you',
		body: `You have no role in a dataset called “${datasetId}”, or it doesn’t exist. Check the address, or choose a dataset from the list.`
	}),
	noRole: (destination: string, dataset: string, role: string): Notice => ({
		title: `${destination} isn’t open to you in ${dataset}`,
		body: `${destination} needs the ${role} role in this dataset. Ask a dataset administrator for it.`
	}),
	noRoleAtAll: (dataset: string): Notice => ({
		title: `You have no role in ${dataset} yet`,
		body: 'Ask a dataset administrator to give you a role in this dataset.'
	}),
	notCreator: {
		title: 'Only server administrators can create datasets',
		body: 'Ask the server operator to create the dataset, or to make you a server administrator.'
	} satisfies Notice,
	toDatasets: 'Go to datasets',
	roleFor: {
		annotate: 'annotator',
		review: 'reviewer',
		inspect: 'any',
		admin: 'data admin'
	}
};

export const overlays = {
	statistics: 'Statistics',
	statisticsDescription:
		'Image completeness, the leaderboard and daily activity, sampled by the server.',
	settings: 'Settings',
	settingsDescription: 'Keyboard shortcuts and work preferences follow your account.'
};

export const pending = {
	body: (screen: string) =>
		`${screen} isn’t built yet in this client. Use the current Labello app for it until then.`,
	review: 'Review',
	inspect: 'Inspect',
	adminSections: {
		overview: 'Overview',
		people: 'People',
		schema: 'Schema',
		automation: 'Automation',
		images: 'Images',
		snapshots: 'Snapshots',
		exports: 'Exports'
	},
	newDataset: 'New dataset',
	importJob: 'Import'
};

export const signIn = {
	title: 'Sign in to Labello',
	body: 'Labello keeps your labeling progress with your account.',
	localAdmin: 'Sign in as local administrator',
	localAdminHint: 'Available on this computer only, for development.',
	github: 'Sign in with GitHub',
	noMethod:
		'No sign-in method is configured on this server. Ask the server operator to enable GitHub sign-in.',
	failed: 'Couldn’t sign in. Check that the Labello server is running, then try again.',
	optionsFailed: 'Couldn’t reach the server to see how to sign in.',
	retry: 'Try again',
	continuesTo: 'After signing in, you continue where you were.'
};

export const start = {
	title: 'Open a workflow',
	body: 'Enter the workflow you want to label in this dataset.',
	dataset: 'Dataset ID',
	workflow: 'Workflow ID',
	open: actionCopy.startWork.label,
	choose: 'Choose a workflow'
};

function geometryValues(content: EditorGeometry): string {
	const percent = (value: number) => `${(Math.round(value * 1000) / 10).toFixed(1)}%`;
	if (content.kind === 'box') {
		return `Left ${percent(content.x)}, Top ${percent(content.y)}, Width ${percent(content.width)}, Height ${percent(content.height)}`;
	}
	return content.slots
		.map((slot, index) => {
			const point = `Point ${index + 1}`;
			if (slot.state === 'absent') return `${point} not present`;
			if (slot.state === 'unanswered') return `${point} unanswered`;
			return `${point} ${slot.state === 'occluded' ? 'occluded ' : ''}at ${percent(slot.x)}, ${percent(slot.y)}`;
		})
		.join('; ');
}

function changeValues(entry: EditorChange | ReviewChange): string {
	if (entry.kind === 'disposition') {
		const { replacement, objectGroupId, expectedVersion } = entry;
		const value =
			replacement.kind === 'skeleton'
				? geometryValues(replacement.geometry)
				: [
						comparison.disposition.exclude(comparison.disposition.reasons[replacement.reason]),
						replacement.note
					]
						.filter(Boolean)
						.join(' · ');
		return `Source box ${objectGroupId} version ${expectedVersion} · ${value}`;
	}
	const change = entry.kind === 'annotation' ? entry.change : entry;
	switch (change.kind) {
		case 'remove':
			return work.discovery.deleted(change.annotationId, change.expectedVersion);
		case 'edit':
			return `Edit ${change.annotationId} version ${change.expectedVersion} · ${geometryValues(change.geometry)}`;
		case 'add':
			return `Add ${change.annotationId} (${change.classId}) · ${geometryValues(change.geometry)}`;
	}
}

/** The recovery panel, clipboard and discard confirmation must include the same edits. */
function recoveryValues(content: WorkContent): string {
	if (content.kind === 'box' || content.kind === 'pose') return geometryValues(content);
	const values = content.changes.map(changeValues);
	if (content.kind === 'review' && content.comment) values.push(`Comment · ${content.comment}`);
	return values.join('\n') || 'No changes.';
}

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
	laterEditKept:
		'Confirmed as sent. A later change to that object is kept on this device and offered if it opens again.',
	imageLabel: 'Image',
	objectLabel: 'Object',
	unavailableReason: 'Nothing to confirm yet',
	readOnlyReason: 'Take over to confirm in this tab',
	discard: 'Discard',
	commandBlocked: {
		independentReviewerRequired:
			'Another reviewer is available for this image. Labello opens independent work first.',
		noSubstantiveChanges: 'Nothing changed. Approve the submission instead.',
		requiresUpgradedDataset:
			'This change needs an upgraded dataset. Ask a dataset administrator to upgrade it.',
		historyBoundary: 'There is no earlier image to go back to.'
	} satisfies Record<AnnotationBlockReason, string>,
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
	/** A decision by the name on its button, for the retry of exactly that one. */
	decided: {
		confirm: actionCopy.confirmAndNext.label,
		confirmSuggestion: actionCopy.confirmAndNext.label,
		confirmSuggestionDeletion: actionCopy.discardSuggestion.label,
		resolveGuide: actionCopy.saveObject.label,
		revisitGuide: 'Revisit source box',
		reconcileCompanion: 'Reconcile companion box',
		createDiscovery: 'Save discovery',
		editDiscovery: 'Save discovery changes',
		removeDiscovery: 'Remove discovery',
		exclude: actionCopy.excludeObject.label,
		approveUnchanged: actionCopy.approve.label,
		submitCorrection: actionCopy.submitCorrection.label,
		skip: actionCopy.skip.label,
		previous: actionCopy.previous.label,
		forward: 'Next image'
	} as Record<DecidedAs, string>,
	unknownOutcome: (decision: string) =>
		`The answer to “${decision}” didn’t arrive, so it may already be recorded. Retry it to find out. It is never recorded twice.`,
	retryNamed: (decision: string) => `Retry “${decision}”`,
	stayed:
		'Your changes couldn’t be saved to the server, so this item stays open. They are saved on this device. Try again when the server answers.',
	stayedUnprotected:
		'Your changes couldn’t be saved to the server, so this item stays open. They are only in this tab. Try again when the server answers.',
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
	reference: (requestId: string) => `Reference ${requestId}`,
	box: {
		legend: 'Box position',
		help: 'Percent of the image width and height, from the top left corner.',
		left: 'Left',
		top: 'Top',
		width: 'Width',
		height: 'Height',
		unit: '%',
		readOnly: 'Read-only here'
	},
	/** Save state, from the strongest true statement (CST-10/20). */
	save: {
		clean: '',
		deviceSaving: 'Saving on this device',
		device: 'Saved on this device',
		server: 'Saved to server',
		deviceFailed: 'Couldn’t save on this device',
		unprotected: 'Not saved on this device',
		serverSaving: 'Saving to server',
		serverUnreachable:
			'Couldn’t reach the server. Your changes are saved on this device. Labello retries automatically.',
		serverUnreachableUnprotected:
			'Couldn’t reach the server. Keep this page open until your changes are saved.',
		serverFailed: 'Couldn’t save to the server. Your changes are saved on this device.',
		serverFailedUnprotected: 'Couldn’t save to the server. Your changes exist only on this page.',
		upgradeRequired:
			'The server can’t store this change until the dataset is upgraded. Your changes are saved on this device.',
		upgradeRequiredUnprotected:
			'The server can’t store this change until the dataset is upgraded. Your changes exist only on this page.'
	},
	device: {
		failed:
			'Couldn’t save your changes on this device. They are still on this page; Labello retries automatically.',
		failedStatus: 'Couldn’t save on this device.'
	},
	protection: {
		reading: 'Checking this device for unsaved changes',
		title: 'Cannot protect this draft',
		body: 'Labello couldn’t read this device’s saved changes for this object, so it can’t keep your new edits safe here. Retry reading them, or continue and rely on the server alone.',
		consequence:
			'If you continue, changes not yet saved to the server are lost when this page closes.',
		declinedStatus: 'Continuing without saving on this device.'
	},
	recoveryFailed: {
		title: 'Couldn’t check this device for earlier changes',
		body: 'This device may hold changes to this object from an earlier session. Confirming waits until Labello can check, or until you continue without them.'
	},
	restored: 'Restored unsaved changes',
	conflictDraft: {
		title: 'Keep your unsaved changes?',
		body: 'This object changed on the server after you last edited it on this device. Keep your changes to replace the current version, or use the current version and discard yours.'
	},
	/** Input another tab's takeover left saved nowhere (F6). */
	discovery: {
		recovered: 'Placement restored for editing. Save it when ready.',
		notSent:
			'Labello couldn’t record the placement on this device, so it didn’t send the change. Keep this page open and try saving the placement again.',
		refresh: 'Your discovery change was recorded. Refresh to see the updated image and continue.',
		pendingNext:
			'The previous discovery was saved. Restore the next placement to continue editing it.',
		unresolved:
			'The previous save may already be recorded. Compare the saved discoveries on this image before restoring a placement.',
		retainedTitle: 'Input from an earlier edit',
		retainedBody:
			'Review the saved image and the input this device kept. You can copy or discard the listed changes.',
		name: (next: boolean) => (next ? 'Intended next placement' : 'Previous discovery'),
		select: (next: boolean) => (next ? 'Select next placement' : 'Select previous placement'),
		restore: (next: boolean) =>
			next ? 'Use next placement as a draft' : 'Use previous placement as a new draft',
		entry: (imageId: string) => `Discovery on image ${imageId}`,
		deleted: (id: string, version: number) => `Requested removal of ${id} version ${version}`,
		copied: 'Copied the discovery input',
		discard:
			'Discarding deletes the listed input from this device. Saved discoveries on the server keep their current versions.',
		saving: (count: number) =>
			count > 1 ? `Saving discoveries · ${count - 1} waiting` : 'Saving discovery…',
		saved: 'Discovery saved.',
		next: 'Discovery saved. Your next placement is ready to edit.',
		removed: 'Discovery removed.',
		revisited: 'Source box reopened.',
		resolved: 'Source box resolved. Back in Overview.',
		reconciled: 'Companion box reconciled.'
	},
	stranded: {
		title: (count: number, origins: { takeover: boolean; earlier: boolean }) =>
			origins.takeover && origins.earlier
				? `${count} changes to copy or discard`
				: origins.earlier
					? count === 1
						? 'Changes from an earlier session'
						: `${count} changes from earlier sessions`
					: count === 1
						? 'A change wasn’t saved'
						: `${count} changes weren’t saved`,
		body: (origins: { takeover: boolean; earlier: boolean }) =>
			origins.takeover && origins.earlier
				? 'Some changes weren’t saved, and this device kept others from an earlier session. None of them are applied here. Copy the values to enter them again, or discard them.'
				: origins.earlier
					? 'This device kept earlier changes to this object. They aren’t applied here. Copy the values to enter them again, or discard them.'
					: 'These changes weren’t saved on this device or on the server. Copy the values to enter them again, or discard them.',
		/** Names one entry; the image ID is what the annotator can find again. */
		entry: (imageId: string, origin: 'takeover' | 'earlierSession') =>
			origin === 'takeover'
				? `Changes on image ${imageId}, not saved`
				: `Changes on image ${imageId}, from an earlier session`,
		status: 'Another tab took this object over. Your last change wasn’t saved.',
		cleanupPending:
			'An old device copy couldn’t be removed. Keep the saving tab open while it retries. The copy may reappear after a reload.',
		/** Discarding asks first and names exactly what goes. */
		discard: {
			title: (count: number) =>
				count === 1 ? 'Discard this change?' : `Discard these ${count} changes?`,
			body: 'This removes the listed changes from this page and deletes their earlier copies from this device. You can’t undo this.',
			pending: 'Removing the selected changes from this device…',
			failed:
				'Couldn’t remove the remaining changes from this device. Choose Discard them to try again.',
			cancel: 'Keep them',
			arrived: (count: number) =>
				count === 1
					? '1 more change arrived since you opened this. It isn’t discarded and stays in the list.'
					: `${count} more changes arrived since you opened this. They aren’t discarded and stay in the list.`
		},
		copied: 'Copied your changes',
		copyFailed: 'Couldn’t copy. Select the values and copy them yourself.',
		values: recoveryValues
	},
	takeover: {
		title: 'Open in another tab',
		body: 'You’re working on this object in another tab or window. Take over to edit it here; the other tab becomes read-only.',
		lost: 'Another tab took this object first. Check again to see where it is now.',
		movedAway: 'This object is now open in another tab.',
		done: 'You can edit this object here now.'
	},
	/** Decisions on the displayed item and what the live region says after them. */
	decisions: {
		approved: 'Approved.',
		corrected: 'Correction submitted.',
		next: (done: string) => `${done} Finding the next item.`,
		skipped: 'Skipped. Your work on it is saved.',
		skipping: 'Skipping. Finding the next item.',
		opening: 'Opening the image',
		previous: 'Opened the previous image.',
		forward: 'Opened the next image you worked on.'
	},
	leaving: {
		waiting: 'Finishing your last change before leaving',
		title: 'Leave with unsaved changes?',
		body: 'Your latest changes aren’t saved on this device or on the server. Leaving discards them.',
		pending:
			'Some changes haven’t reached the server or are waiting for you to keep, copy or discard them. If you leave, they stay on this device and come back only if this object is handed to you again.',
		stay: 'Stay',
		leave: 'Leave anyway'
	}
};

/** The annotation canvas and its object list (decision 04). */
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

type PoseSlotState = 'positioned' | 'occluded' | 'absent' | 'unanswered';

function joinNames(names: readonly string[]): string {
	if (names.length <= 1) return names.join('');
	return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

const poseStateNames = {
	positioned: 'Visible',
	occluded: 'Occluded',
	absent: 'Not present',
	unanswered: 'Unanswered'
} as const satisfies Record<PoseSlotState, string>;

/** The pose editor, its point list and its canvas description (decision 05). */
export const pose = {
	stateNames: poseStateNames,
	placingNext: 'Placing next',
	placingOccluded: 'Placing next, occluded',
	optional: 'optional',
	poses: 'Poses',
	points: 'Points',
	anyOrder: 'Any order',
	noPoses: 'No poses on this image yet.',
	discoveryDraft: 'Discovery draft',
	contextSummary: (context: number, listed: number) =>
		listed
			? `${context + listed} poses. ${context} for reference, ${listed} in the list.`
			: `${context} ${context === 1 ? 'pose' : 'poses'} shown for reference.`,
	newPose: 'New pose',
	saveBeforeNext: 'Choose Save discovery before adding another pose.',
	newPoseHint: 'Answer any point to start a new pose.',
	queuedPlacement: 'Saving. Click blank image space to queue another discovery.',
	poseCount: (count: number) =>
		count === 0 ? 'No poses.' : count === 1 ? '1 pose.' : `${count} poses.`,
	selected: (name: string, ordinal: number, total: number) =>
		`${name} selected, ${ordinal} of ${total}.`,
	answered: (answered: number, total: number) => `${answered} of ${total} points answered`,
	pointsOf: (name: string) => `Points of ${name}`,
	answerGroup: (label: string) => `${label} answer`,
	clear: 'Clear answer',
	clearPoint: 'Clear point',
	placeHelp:
		'Click the image to place the point. Choosing a position here or pressing Enter on the canvas places it in the center of the view.',
	armed: 'Next placement is occluded.',
	help: 'On the canvas, comma and period select a point. H toggles occlusion. Delete clears the active answer.',
	absenceHelp: 'N marks an optional point Not present.',
	absenceUpgrade: 'Upgrade this dataset to v4 to use Not present.',
	absenceUnavailable: 'Not present is unavailable until the dataset version is known.',
	requiredReason: 'Required points need a position.',
	templateUnavailable: 'This pose uses a template revision that is not available here.',
	unreadable: (count: number) =>
		count === 1
			? 'One pose could not be read against its template and is not shown.'
			: `${count} poses could not be read against their templates and are not shown.`,
	links: {
		companion: (label: string) => `Linked to ${label}`,
		imported: (label: string) => `Imported from ${label}`,
		generated: (label: string) => `Generated from ${label}`,
		migration: (label: string) => `Converted from ${label}`
	},
	activePoint: (label: string, state: string, occluded: boolean) =>
		state === poseStateNames.unanswered
			? occluded
				? `${label} is next, to be placed as occluded.`
				: `${label} is next.`
			: `${label} is active, ${state.toLowerCase()}.`,
	/**
	 * "9 points visible, Left knee occluded, Right hand not present, Left hand
	 * unanswered." Up to three names per state, counts beyond that.
	 */
	summary: (slots: readonly { label: string; state: PoseSlotState }[]) => {
		const parts: string[] = [];
		const named = (state: PoseSlotState, word: string) => {
			const names = slots.filter((slot) => slot.state === state).map((slot) => slot.label);
			if (!names.length) return;
			parts.push(
				names.length > 3 || state === 'positioned'
					? `${names.length} ${names.length === 1 ? 'point' : 'points'} ${word}`
					: `${joinNames(names)} ${word}`
			);
		};
		named('positioned', 'visible');
		named('occluded', 'occluded');
		named('absent', 'not present');
		named('unanswered', 'unanswered');
		return parts.length ? `${parts.join(', ')}.` : '';
	},
	keys: 'Click or press Enter to place the next point. Comma and period choose another point. Arrow keys move a placed point, Shift with an arrow moves it 10 pixels.'
} as const;

export type ComparisonMode = 'proposed' | 'original' | 'overlay';

/** Review comparison of original and proposed geometry (decision 06 REV-11, A5). */
export const comparison = {
	label: 'Compare',
	modes: {
		proposed: 'Proposed',
		original: 'Original',
		overlay: 'Overlay'
	} satisfies Record<ComparisonMode, string>,
	showing: {
		proposed: 'Showing proposed geometry.',
		original: 'Showing the submission before correction.',
		overlay: 'Showing proposed geometry, with the original dotted behind changed objects.'
	} satisfies Record<ComparisonMode, string>,
	changes: 'Changes',
	noChanges: 'No changes. The proposal matches the submission.',
	count: (count: number) => (count === 1 ? '1 change' : `${count} changes`),
	kinds: {
		added: 'Added',
		edited: 'Edited',
		removed: 'Removed',
		disposition: 'Disposition'
	},
	show: 'Show',
	showName: (name: string) => `Show ${name}`,
	box: {
		at: (width: number, height: number, x: number, y: number) =>
			`${width} × ${height} at ${x}, ${y}`,
		spokenAt: (width: number, height: number, x: number, y: number) =>
			`${width} by ${height} pixels at ${x}, ${y}`,
		field: (field: 'left' | 'top' | 'width' | 'height', from: number, to: number) =>
			`${{ left: 'Left', top: 'Top', width: 'Width', height: 'Height' }[field]} ${from} → ${to} px`,
		spokenField: (field: 'left' | 'top' | 'width' | 'height', from: number, to: number) =>
			`${field} from ${from} to ${to} pixels`,
		unchanged: 'No visible change'
	},
	pose: {
		points: (answered: number, total: number) => `${answered} of ${total} points answered`,
		moved: (label: string, distance: number) => `${label} moved ${distance} px`,
		spokenMoved: (label: string, distance: number) => `${label} moved ${distance} pixels`,
		state: (label: string, from: string, to: string) => `${label} ${from} → ${to}`,
		spokenState: (label: string, from: string, to: string) =>
			`${label} from ${from.toLowerCase()} to ${to.toLowerCase()}`,
		more: (count: number) => `and ${count} more`,
		template: 'Template revision changed'
	},
	disposition: {
		pending: 'Pending',
		annotated: 'Annotated',
		excluded: 'Excluded',
		skeleton: 'Skeleton proposed',
		exclude: (reason: string) => `Excluded: ${reason}`,
		guide: (ordinal: number) => `Source box ${formatCount(ordinal)}`,
		reasons: {
			noValidSkeleton: 'No valid skeleton',
			insufficientVisibleFeatures: 'Too few visible features',
			invalidSourceBox: 'Invalid source box',
			duplicateSourceObject: 'Duplicate source object',
			objectNotPresent: 'Object not present',
			other: 'Other'
		}
	},
	canvasLabel: 'Review comparison',
	unknownObject: 'Unknown object'
} as const;

export const notFound = {
	title: 'This page doesn’t exist',
	failedTitle: 'This page couldn’t open',
	body: 'Check the address, or start again from your datasets.',
	home: 'Go to datasets'
};

/** The annotation and review workspaces (packages 32 and 33). */
export const workspace = {
	workflowPanel: 'Workflow',
	inspector: 'Inspector',
	destination: { annotation: 'Annotate', review: 'Review' },
	objects: 'Objects',
	overview: 'Overview',
	passes: 'Pass',
	/** The context bar title: the pass, and the workflow under it. */
	title: (pass: 'objects' | 'overview') => (pass === 'overview' ? 'Overview' : 'Objects'),
	images: (count: number) => (count === 1 ? '1 image' : `${formatCount(count)} images`),
	boost: (percent: number, pass?: 'objects' | 'overview') =>
		pass === 'overview'
			? `+${formatCount(percent)}% labeling score on the first Overview, or 2.5 points if it adds no labels`
			: `+${formatCount(percent)}% labeling score`,
	kinds: {
		bounding_box: 'Bounding box',
		skeleton: 'Pose'
	} as Record<string, string>,
	kindName: (kindId: string) => workspace.kinds[kindId] ?? kindId,
	noWorkflows: {
		title: 'No workflows to open here',
		body: 'This dataset has no workflow you can work on with your roles. Ask a dataset administrator for access.'
	},
	schemaUnavailable: 'Couldn’t load this dataset’s workflows. Reload the page to try again.',
	/** Why a pass in the Workflow panel has nothing to open now. */
	passClosed: {
		balanceLimit: 'Waiting for other workflows to catch up',
		reviewDisabled: 'Review is turned off',
		emptyDataset: 'No images yet',
		annotationFinished: 'Nothing left to annotate',
		nothingAwaitingReview: 'Nothing awaits review',
		claimedByOthers: 'Others are working on every open image',
		reviewRevision: 'Waiting for a revision',
		importExcluded: 'Excluded by its import',
		reviewFinalized: 'Review is finished',
		workflowDisabled: 'This workflow is turned off',
		objectsPending: 'Objects are confirmed first',
		preparationPending: 'Predictions are still being prepared',
		preparationFailed: 'Predictions couldn’t be prepared',
		overviewLimit: 'Finish the open Overviews first',
		noObjects: 'No objects to confirm',
		unavailable: 'Nothing to open now'
	} satisfies Record<PassUnavailableReason, string>,
	passHistory: (pass: 'objects' | 'overview') =>
		`${pass === 'overview' ? 'Overview' : 'Objects'}: nothing awaits review. Open it to go back with Previous.`,
	availabilityFailed: 'Couldn’t check which passes have work. Every pass stays open.',
	checkAvailability: 'Check again',
	choose: {
		annotate: {
			title: 'Choose a workflow',
			body: 'Pick a workflow and a pass to start labeling. Opening a workflow reserves nothing until you start.'
		},
		review: {
			title: 'Choose a workflow to review',
			body: 'Only workflows configured for approval are shown here. Opening a workflow reserves nothing until you start.'
		}
	},
	startReview: 'Start reviewing',
	contextLine: (kind: string, workflow: string) => `${kind}, ${workflow}.`,
	/** The Objects pass: what the object on screen came from. */
	source: {
		annotation: 'Drawn by an annotator.',
		prelabel: 'From a prediction.',
		prelabelMoved: 'From a prediction. You moved it.',
		migration: 'Converted from a box.'
	},
	newClass: 'Class for new objects',
	deleteBox: 'Delete box',
	redraw: 'Drag from blank image space to redraw this box around its source points.',
	showSuppressed: 'Show suppressed',
	readOnlyKind: 'This workflow’s objects can be viewed but not edited in this version of Labello.',
	unreadable: (count: number) =>
		count === 1
			? 'One object uses a format this version of Labello can’t draw. It stays unchanged.'
			: `${count} objects use a format this version of Labello can’t draw. They stay unchanged.`,
	nextHint: {
		objects: 'Next: the next object in this workflow.',
		overview: 'Next: the next image in this workflow.'
	},
	moreActions: 'More actions',
	decisions: 'Decisions',
	viewTools: 'Image view',
	pointTools: 'Points',
	editTools: 'Editing',
	unavailable: {
		notStarted: 'Start to get an image',
		readOnly: 'Take over to decide in this tab',
		waiting: 'Nothing to decide yet',
		opening: 'Opening the image'
	},
	switchSuggestion: {
		region: 'Workflow suggestion',
		open: 'Workflow panel, suggested switch',
		prompt: 'Switch?',
		kind: (kind?: string) =>
			kind === 'skeleton' ? 'Keypoints' : kind === 'bounding_box' ? 'Bounding boxes' : undefined,
		reasons: {
			higherYield: 'Switching now could help finish images sooner.',
			lastWorkflow: 'This is the last workflow needed to finish an image.',
			completionPriority: 'Labello prioritizes images closest to completion.',
			available: 'Work is available here.'
		} satisfies Record<SuggestionReason, string>,
		switch: 'Switch',
		switchTo: (name: string, pass: WorkPass): string =>
			`Switch to ${name}, ${workspace.title(pass)}`,
		stay: 'Stay here'
	},
	exhausted: {
		title: 'This workflow is done for now',
		overview: 'No images need Overview for now',
		body: 'Pick a pass, or turn on Continue with other workflows in Settings to move on automatically.',
		switching: (name: string, pass: WorkPass): string =>
			`Opening ${name}, ${workspace.title(pass)}.`
	},
	progressLink: 'Progress',
	resetLabel: 'Reset',
	/** What reviewers said about the work on screen, for its annotator. */
	feedback: { heading: 'From review', failed: 'Review feedback didn’t load.' },
	/** The review workspace (package 33). */
	review: {
		empty: {
			title: 'Nothing needs review here',
			body: 'Every submission in this pass is reviewed or reserved by someone else. New submissions appear here when they are ready.'
		},
		compare: 'Compare with the submission',
		comparingReadOnly: 'Comparing. Choose Proposed to edit.',
		selfReview: {
			title: 'You’re reviewing your own work',
			body: 'No other reviewer is available for this image, so your decision counts as its review.'
		},
		effective: {
			approved:
				'The last review approved this submission. That stays in force until you approve or submit a correction.',
			rejected:
				'The last review rejected this submission. That stays in force until you approve or submit a correction.'
		} satisfies Record<EffectiveDecision, string>,
		returned: {
			heading: 'Returned from Inspect',
			by: (actor: string, at: string) => `${actor}, ${at}`,
			/** An RFC 3339 timestamp as `2026-01-01 12:00 UTC`; unparsable input is shown as sent. */
			at: (timestamp: string) => {
				const date = new Date(timestamp);
				if (Number.isNaN(date.getTime())) return timestamp;
				const iso = date.toISOString();
				return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
			}
		},
		comment: {
			label: 'Comment for the annotator',
			help: 'Sent with your correction.',
			idle: 'Change something to add a comment. Approving sends no comment.',
			bytes: (used: number, limit: number) => `${formatCount(used)} of ${formatCount(limit)} bytes`,
			tooLong: (limit: number) => `Shorten the comment to ${formatCount(limit)} bytes or fewer.`
		},
		conversion: {
			heading: 'Converted boxes',
			counts: (annotated: number, excluded: number, pending: number) =>
				[
					`${formatCount(annotated)} posed`,
					`${formatCount(excluded)} excluded`,
					...(pending ? [`${formatCount(pending)} left`] : [])
				].join(', '),
			changeReason: 'Change reason',
			keep: 'Keep as submitted',
			proposed: 'Your correction'
		},
		submitObjects: 'Submit this object’s correction and open the next object.',
		submitOverview: 'Submit your corrections to this image and open the next image.',
		blocked: {
			ownedByAnotherWorkspace: 'Another tab holds this image. Take over to decide here.',
			displayRequired: 'Wait for the image to open.',
			overviewRequired: 'Decide this image in Overview.',
			historyBoundary: 'There is no earlier image to go back to.',
			pendingChanges: 'Your corrections are still saving.',
			noSubstantiveChanges: 'Nothing changed. Approve the submission instead.',
			independentReviewerRequired:
				'Another reviewer is available for this image. Labello opens independent work first.'
		} satisfies Record<ReviewBlock, string>
	}
};

/** Why a pose can't be submitted yet: the server needs an answer for every point. */
export const unfinishedPose = {
	noPoint: 'Place at least one point.',
	unanswered: (count: number) =>
		count === 1 ? 'Answer 1 more point.' : `Answer ${formatCount(count)} more points.`,
	guideLabel: 'a box'
};

/** Converting boxes to poses in the annotation workspace (package 34). */
export const guide = {
	singlePoint: 'Place the point. If you can’t locate it, use Exclude object.',
	heading: 'Source box',
	from: (workflow: string, version: number) => `From ${workflow}, box version ${version}.`,
	changed: (version: number) =>
		`The box changed after the conversion started (now version ${version}). The canvas shows it as it is now and, dotted, as it was. Saving or excluding accepts it as it is now.`,
	moved: (version: number) =>
		`The box has been edited since (now version ${version}). The canvas shows it as it is now and, dotted, as it was.`,
	currentTag: (version: number) => `Box now (version ${version})`,
	frozenTag: (version: number) => `Box before (version ${version})`,
	deleted: 'The box was deleted after the conversion started. This object can only be excluded.',
	saved: 'A pose is saved for this box. Saving again replaces it.',
	excluded: (reason: string) => `Excluded: ${reason}.`,
	skipLabel: 'Skip for now',
	exclude: {
		title: 'Exclude this object?',
		body: 'The box gets no pose. The reason stays in the image’s history, and a reviewer can change it.',
		correctionBody:
			'The box gets no pose. This is part of your correction and is sent when you submit it.',
		category: 'Reason',
		choose: 'Choose a reason',
		note: 'Note',
		noteHelp: (used: number, limit: number) =>
			`Optional. ${formatCount(used)} of ${formatCount(limit)} bytes.`,
		noteRequiredHelp: 'Say what the reason is.',
		noteTooLong: (limit: number) => `Shorten the note to ${formatCount(limit)} bytes or fewer.`,
		confirm: 'Exclude object'
	}
};

/** Admin, Automation: converting a box workflow into poses (package 34). */
export const conversion = {
	title: 'Convert boxes to poses',
	intro:
		'Annotators pose each box one by one. The boxes stay as they are, and labeling them can continue.',
	source: 'Boxes from',
	destination: 'Poses go to',
	newWorkflow: 'A new workflow',
	copyFrom: 'Copy points and instructions from',
	newId: 'New workflow ID',
	newIdHelp: 'Also its name until you rename it in Schema.',
	idErrors: {
		invalid: 'Enter an ID of up to 128 bytes without slashes.',
		taken: 'A workflow with this ID exists. Choose another ID.'
	},
	noSources: {
		title: 'No boxes to convert',
		body: 'Converting needs an enabled box workflow with exactly one class. Add one in Schema.'
	},
	noDestinations: {
		title: 'No matching pose workflow',
		body: (className: string) =>
			`Add a pose workflow for ${className} in Schema. It defines the points to place.`
	},
	loadFailed: 'Couldn’t load this dataset’s workflows.',
	retry: 'Try again',
	preview: 'What will be converted',
	rows: {
		images: 'Images',
		boxes: 'Boxes',
		annotated: 'Already posed',
		excluded: 'Excluded',
		outstanding: 'Left to pose',
		conflicts: 'Boxes changed since'
	},
	conflictsHelp:
		'Annotators see the changed box and confirm it with the pose. Nothing is overwritten.',
	counting: 'Counting boxes…',
	counted: 'Up to date.',
	countFailed: 'Couldn’t count the boxes. Check your connection and try again.',
	cannotStart: 'This conversion can’t start yet:',
	blocked: {
		noSource: 'Choose the boxes to convert.',
		noDestination: 'Choose where the poses go.',
		id: 'Fix the new workflow’s ID.',
		counting: 'Wait for the count.',
		failed: 'The boxes couldn’t be counted.',
		blockers: 'Resolve what’s listed above.'
	},
	configurationChanged:
		'One of these workflows changed since its conversion started. Restore its settings to continue.',
	/** The server's reasons (`conversion_jobs/plan.rs`) in this client's words. */
	ineligible: (reason: string) => ineligibleReasons[reason] ?? `The server says: ${reason}.`,
	changed: {
		title: 'The boxes changed',
		body: 'The count above is new. Check it, then start again.'
	},
	failed: 'The conversion didn’t start. Nothing changed. Try again.',
	unknown: (source: string, destination: string) =>
		`The server’s answer didn’t arrive, so the conversion from ${source} to ${destination} may have started. Send it again to find out. It never starts twice.`,
	started: 'Conversion started.',
	runs: 'Conversions',
	noRuns: 'No conversion has run on this dataset.',
	runsFailed: 'Couldn’t load the conversions.',
	progress: (processed: number, total: number | null | undefined) =>
		total == null
			? `${formatCount(processed)} images prepared`
			: `${formatCount(processed)} of ${formatCount(total)} images prepared`,
	runCounts: (counts: { annotated: number; excluded: number; outstanding: number }) =>
		`${formatCount(counts.annotated)} posed, ${formatCount(counts.excluded)} excluded, ${formatCount(counts.outstanding)} left`,
	resume: 'Canceled. Choose the same workflows and start again to continue; finished poses count.',
	cancelFailed: 'Couldn’t cancel. The conversion may have finished already.',
	states: {
		queued: 'Waiting',
		scanning: 'Preparing',
		publishing: 'Preparing images',
		cancelPending: 'Canceling',
		completed: 'Ready to pose',
		cancelled: 'Canceled',
		failed: 'Failed',
		interrupted: 'Interrupted',
		inputsChanged: 'Stopped: inputs changed',
		expired: 'Expired'
	} as Record<string, string>
};

const ineligibleReasons: Record<string, string> = {
	'Upgrade the dataset to v4 before converting a task':
		'This dataset uses an older storage version. Ask the server operator to upgrade it.',
	'Map the destination template before conversion':
		'The pose workflow was added after this dataset’s upgrade, so poses can’t be recorded in it yet. Choose another one.',
	'Destination already has annotation work':
		'The pose workflow already has work of its own. Choose a new workflow instead.',
	'Destination already uses different guides':
		'The pose workflow is already being filled from other boxes. Choose a new workflow instead.',
	'Source and destination must use the same single class':
		'Both workflows have to use the same single class.',
	'This task already belongs to a conversion': 'This conversion is already running or finished.',
	'Select enabled workflows with compatible guide tasks':
		'Both workflows have to be enabled, and the pose workflow can’t be filled from other boxes.',
	'Too many guides on one image': 'An image has more boxes than one conversion can hold.'
};

const roleNames: Record<string, string> = {
	annotator: 'Annotator',
	reviewer: 'Reviewer',
	data_admin: 'Data admin',
	adjudicator: 'Adjudicator (retired)'
};

/** Administration: the sections of one dataset, saved together (package 40). */
export const admin = {
	sections: 'Admin sections',
	sectionMenu: (section: string) => `Admin section: ${section}`,
	fieldsToFix: (count: number) => `${count} ${count === 1 ? 'field' : 'fields'} to fix`,
	loadFailed: 'Couldn’t load this dataset’s settings.',
	retry: 'Try again',
	remove: 'Remove',
	removeNamed: (name: string) => `Remove ${name}`,
	roles: roleNames,
	bar: {
		label: 'Staged changes',
		changes: (count: number) => `${count} unsaved ${count === 1 ? 'change' : 'changes'}`,
		saving: 'Saving changes',
		saved: 'Changes saved.',
		fix: 'Fix before saving:',
		unprotected: 'This browser can’t keep them if you leave.',
		blocked: 'Fix the marked fields first.',
		clean: 'Nothing has changed.',
		unknown:
			'The server didn’t answer, so your changes may already be saved. Save again to find out.',
		denied: 'Nothing was saved. You may no longer administer this dataset.',
		refused: 'The server couldn’t save these changes. Nothing was saved.'
	},
	discard: {
		title: 'Discard every unsaved change?',
		body: 'This drops the changes of all sections, including people’s roles.',
		confirm: 'Discard changes',
		keep: 'Keep editing'
	},
	leave: {
		title: 'Leave without saving?',
		body: 'Your changes stay on this device. You can restore them when you come back.',
		lost: 'This browser couldn’t keep your changes. Leaving loses them.',
		uploadTitle: 'Leave and stop the upload?',
		uploading: 'Files that arrived are kept. Upload the folder again to continue.',
		confirm: 'Leave',
		keep: 'Keep editing'
	},
	conflict: {
		title: 'Someone else saved settings first',
		body: 'Reapply puts your changes on top of theirs, and you can check them before saving.',
		mine: 'Your changes',
		none: 'Everything you changed is already saved.',
		reapply: 'Reapply my changes',
		discard: 'Discard mine'
	},
	recovery: {
		title: 'Restore unsaved changes?',
		body: 'You left these changes on this device. Nothing is saved until you press Save changes.',
		changes: 'Changes from last time',
		restore: 'Restore changes',
		restoring: 'Checking your access',
		discard: 'Discard them',
		failed: 'Couldn’t check your access to this dataset. Your changes are still here. Try again.'
	},
	change: {
		caption: 'Changed settings',
		field: 'Setting',
		before: 'Saved',
		after: 'Yours',
		empty: 'None',
		added: 'Added',
		removed: 'Removed',
		/** `Ball: Color`, `Kim Lee: Roles`, `Assignments kept ready`. */
		label: (area: string, subject: string, field: string) => {
			const name = changeFields[field] ?? field;
			const group = { class: 'Classes', workflow: 'Workflows', model: 'Models' }[area];
			return subject ? `${subject}: ${name}` : group ? `${group}: ${name}` : name;
		}
	},
	errors: (error: { code: string; params: Record<string, string> }, className?: string): string =>
		configurationErrors[error.code]?.(error.params, className) ??
		'The server refused this value. Change it and save again.',
	useColor: (color: string) => `Use ${color}`,
	overview: {
		name: 'Dataset name',
		facts: { images: 'Images', people: 'People', workflows: 'Enabled workflows' },
		next: 'Next',
		addImages: 'Add images',
		addWorkflows: 'Add classes and workflows',
		invite: 'Give someone a role',
		ready: 'Images, workflows and people are in place.'
	},
	people: {
		search: 'Search people',
		caption: 'People and their roles',
		person: 'Person',
		failed: 'Couldn’t load the list of people.',
		none: 'Nobody else has signed in yet. People appear here after their first sign-in.',
		noMatch: 'Nobody matches. Try part of a name or account ID.',
		role: (role: string, person: string) => `${role} for ${person}`,
		unsaved: 'Unsaved',
		self: 'You',
		help: 'Clearing every role removes someone from this dataset.',
		lock: {
			self: 'You can’t remove your own Data admin role. Ask another data admin.',
			last: 'A dataset needs at least one data admin.',
			saving: 'Wait until the changes are saved.'
		},
		retired: 'The Adjudicator role is retired.'
	},
	schema: {
		classes: 'Classes',
		noClasses: 'No classes yet. Add the first thing people should label.',
		addClass: 'Add a class',
		className: 'Name',
		newClassName: 'New class name',
		color: 'Color',
		pickColor: (name: string) => `Pick a color for ${name || 'this class'}`,
		description: 'Description',
		start: 'Start with',
		boxes: 'Boxes',
		poses: 'Poses',
		add: 'Add',
		boxWorkflow: (name: string) => `${name} boxes`,
		poseWorkflow: (name: string) => `${name} poses`,
		boxInstructions: (name: string) => `Draw a box around every ${name.toLowerCase()}.`,
		poseInstructions: (name: string) => `Place the points of every ${name.toLowerCase()}.`,
		addWorkflow: (kind: string, name: string) => `Add ${kind.toLowerCase()} for ${name}`,
		workflows: 'Workflows',
		noWorkflows:
			'No workflows yet. A workflow is one thing people label, such as boxes for a class.',
		kinds: { bounding_box: 'Boxes', skeleton: 'Poses' } as Record<string, string>,
		disabled: 'Disabled',
		enabled: 'Enabled',
		enabledHelp: 'Disabled workflows keep their work, and nobody gets new work in them.',
		workflowName: 'Workflow name',
		workflowClass: 'Class',
		noClass: 'Choose a class',
		review: 'Review',
		reviews: { none: 'None', approval: 'Approval' },
		model: 'Suggestions',
		noModel: 'None',
		noSuitableModel: 'Add a model that fits this workflow in Automation.',
		instructions: 'Instructions',
		instructionsTitle: 'Title',
		instructionsText: 'Text',
		exampleImages: 'Example images',
		exampleImagesHelp: 'One file path per line, inside the dataset’s folder.',
		points: 'Points',
		pointName: (index: number) => `Point ${index + 1}`,
		requiredPoint: 'Required',
		moveUp: (name: string) => `Move ${name || 'this point'} up`,
		moveDown: (name: string) => `Move ${name || 'this point'} down`,
		addPoint: 'Add a point',
		connections: 'Connections',
		from: 'From',
		to: 'To',
		connect: 'Connect',
		allowHidden: 'Points can be marked Occluded',
		allowAbsent: 'Points can be marked Not present',
		pinned: 'These points can’t change, because recorded poses depend on them.',
		pinUnknown: 'These points stay locked until it’s known whether recorded poses depend on them.',
		pinsFailed: 'Couldn’t check which points can change.',
		pinnedRemoved: (name: string) => `${name} can’t be removed`,
		restorePoints: 'Use the saved points',
		restoreWorkflow: 'Put it back',
		removeClass: {
			title: (name: string) => `Remove ${name}?`,
			/** What the staged removal does to everything else that uses the class. */
			body: (effect: { disabled: string[]; unlinked: string[]; models: string[] }) => {
				const { disabled, unlinked, models } = effect;
				if (!disabled.length && !unlinked.length && !models.length)
					return 'No workflow or model uses this class.';
				return [
					disabled.length && `This disables ${joinNames(disabled)}.`,
					unlinked.length &&
						`${joinNames(unlinked)} ${unlinked.length === 1 ? 'no longer uses' : 'no longer use'} this class.`,
					models.length &&
						`${joinNames(models)} ${models.length === 1 ? 'stops' : 'stop'} suggesting it.`,
					'Saved labels are kept.'
				]
					.filter(Boolean)
					.join(' ');
			}
		},
		removeWorkflow: {
			title: (name: string) => `Remove ${name}?`,
			body: 'Nobody can open this workflow after you save. Saved labels are kept.'
		},
		unsavedOnly: 'Nothing is removed until you save.'
	},
	queue: {
		title: 'Work queue',
		preloadQueueSize: 'Assignments kept ready per person',
		historyDepth: 'Assignments people can go back to',
		switchDwell: 'Confirmed assignments before suggesting a switch',
		help: {
			preloadQueueSize:
				'Reserve this many assignments ahead of the current one. Each assignment covers one object or one image in Overview.',
			historyDepth:
				'Previous can reopen this many earlier assignments in the same pass. Set to 0 to turn it off.',
			switchDwell:
				'Count 1 to 32 confirmations in this pass. Skips and retries don’t count. An empty pass can suggest a switch right away.'
		},
		limit: 'Limit images waiting for a full check',
		maxPendingOverviews: 'Waiting images at most',
		limitHelp: 'Over this number, people get images to check before new objects.',
		iouThreshold: 'Hide overlapping boxes above',
		iouHelp: 'From 0 to 1. At 1, every box is shown. Hidden boxes are kept.'
	},
	queueDiagnostics: {
		title: 'Queue diagnostics',
		updated: (time: string) => `Saved settings · ${formatUtc(time)}`,
		loading: 'Checking the queue…',
		refreshing: 'Updating the queue. Previous counts are shown.',
		failed:
			'Couldn’t update the queue. Any counts shown are from the last check. Retrying automatically.',
		denied: 'Queue diagnostics require data admin access. Check your dataset roles.',
		reviewers: 'Configured reviewers',
		complete: 'Whole images complete',
		reviewOnly: 'Review only',
		remaining: 'One workflow left',
		repair: 'Need repair',
		independence: 'Final reviews lacking independent reviewers',
		reviewCapacity: 'All reviews lacking independent reviewers',
		awaitingOverview: 'Images waiting for Overview',
		oldestEligible: 'Oldest eligible work',
		throughput: 'Images finished per active person-hour',
		postSwitch: 'First assignment after a switch, mean',
		median: 'First assignment to completion, median',
		of: (n: number, total: number) => `${formatCount(n)} of ${formatCount(total)}`,
		noImages: 'Add images to see queue activity.',
		noWorkflows: 'Enable a workflow to track completion.',
		scope: (outside: number, unknown: number) =>
			`Counts can overlap. Final reviews are images awaiting approval on their last workflow. ${formatCount(outside)} outside full coverage · ${formatCount(unknown)} unknown.`,
		unassessed: (n: number) =>
			`Couldn’t assess independent coverage for ${formatCount(n)} final reviews. Check the review targets in Inspect.`,
		noGrants: 'Nobody has the Reviewer role. Grant it in People and save so approval can begin.',
		fallback:
			'Grant Reviewer to someone who hasn’t worked on these images. Keep a separate reviewer for Overview after Objects. A contributor may get a review exception only when they have no independent review work in this dataset.',
		people: 'Manage roles in People',
		timing: 'Observed activity',
		oldestReview: 'Oldest review wait',
		oldestOverview: 'Oldest Overview wait',
		completion: 'First display to completion, mean',
		today: 'Timed completions today (UTC)',
		switches: 'Workflow switches per active hour',
		accepted: 'Suggestions followed',
		displaced: 'Reservations replaced',
		recent: 'Since server start',
		responses:
			'Only explicit Switch and Stay here choices count. Replacements move a final Overview ahead of unseen work.',
		elapsed: (seconds: number | null | undefined) => {
			if (seconds == null) return 'No data';
			if (seconds < 60) return `${seconds} s`;
			if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
			if (seconds < 86400)
				return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`;
			return `${formatCount(Math.floor(seconds / 86400))} d ${Math.floor((seconds % 86400) / 3600)} h`;
		},
		rate: (count: number, millis: number) =>
			millis ? ((count * 3_600_000) / millis).toFixed(1) : 'No data',
		observations: (completions: number, displays: number) =>
			`The mean covers ${formatCount(completions)} images with recorded displays. The median includes time reserved ahead. Eligible work uses the last task update or dataset creation. Rates cover ${formatCount(displays)} recent displays and estimate active time from gaps up to five minutes for the same person and role. After a workflow change, timing runs from display to confirmation.`
	},
	models: {
		title: 'Suggestion models',
		none: 'No models yet. The server operator puts model files in the server’s models folder.',
		add: 'Add a model',
		fresh: 'New model',
		name: 'Name',
		file: 'Model file',
		fileHelp: 'The name of an .onnx file in the server’s models folder.',
		version: 'Version',
		available: 'Show suggestions to annotators',
		confidence: 'Lowest confidence',
		overlap: 'Merge overlaps above',
		thresholdHelp: 'From 0 to 1.',
		checking: 'Checking the model',
		checkFailed:
			'The model couldn’t be checked. It may be missing, or models are off on this server.',
		unsupported: 'This file has no detection or pose output Labello can use.',
		output: 'Output',
		chooseOutput: 'Choose an output',
		ready: (classes: number, points: number, size: number) =>
			`${points ? `Poses with ${points} points` : 'Boxes'}, ${classes} ${classes === 1 ? 'class' : 'classes'}, ${size} px input`,
		mapping: 'Model classes',
		mapTo: (name: string) => `Class for ${name}`,
		unmapped: 'Not used',
		chooseClass: 'Choose a class',
		leaveOut: (count: number) =>
			count === 1 ? 'Don’t use the class left' : `Don’t use the ${formatCount(count)} classes left`,
		outputClass: (index: number) => `Model class ${index}`,
		points: 'Points in model order',
		pointsHelp: 'Separate the names with commas. They have to match the pose workflow.',
		removeTitle: (name: string) => `Remove ${name}?`,
		removeBody: 'Workflows that use this model lose their suggestions when you save.'
	},
	images: {
		folders: 'Folders',
		foldersHelp: 'Paths inside the dataset’s folder that are scanned for images.',
		folder: (index: number) => `Folder ${index + 1}`,
		addFolder: 'Add a folder',
		upload: 'Add images',
		uploadHelp: 'Images Labello already knows are recognized, also under another name.',
		explore: 'Explore images in Inspect',
		uploading: (done: number, total: number) =>
			`${formatCount(done)} of ${formatCount(total)} files uploaded`,
		noImages: 'This folder has no PNG, JPEG or WebP images.',
		uploadFailed: (done: number, total: number) =>
			`The upload stopped after ${formatCount(done)} of ${formatCount(total)} files. Upload the folder again to continue.`,
		scanFailed: 'The scan didn’t start. Try again.',
		scanUnknown:
			'The server didn’t answer, so the scan may have started. If it isn’t listed below, try again.',
		lock: {
			members: 'Save or discard the changed roles in People first.',
			configuration: 'Save or discard the changed settings first.',
			busy: 'Wait until the current upload finishes.',
			scanning: 'Wait until the current scan finishes.'
		},
		scans: 'Scans',
		noScans: 'No scan has run yet.',
		states: {
			queued: 'Waiting',
			scanning: 'Scanning',
			publishing: 'Adding images',
			cancelPending: 'Canceling',
			completed: 'Finished',
			cancelled: 'Canceled',
			failed: 'Failed',
			interrupted: 'Interrupted',
			inputsChanged: 'Stopped: folders changed'
		} as Record<string, string>,
		counts: (counts: {
			newImages: number;
			duplicateFiles: number;
			detachedImages: number;
			unreadable: number;
		}) =>
			[
				`${formatCount(counts.newImages)} new`,
				counts.duplicateFiles && `${formatCount(counts.duplicateFiles)} duplicates`,
				counts.detachedImages && `${formatCount(counts.detachedImages)} missing`,
				counts.unreadable && `${formatCount(counts.unreadable)} unreadable`
			]
				.filter(Boolean)
				.join(', ')
	}
};

const changeFields: Record<string, string> = {
	name: 'Name',
	imageRoots: 'Folders',
	preloadQueueSize: admin.queue.preloadQueueSize,
	historyDepth: admin.queue.historyDepth,
	maxPendingOverviews: 'Waiting images at most',
	switchDwell: admin.queue.switchDwell,
	boundingBoxVisibility: 'Hide overlapping boxes above',
	roles: 'Roles',
	color: 'Color',
	description: 'Description',
	classIds: 'Class',
	annotationType: 'Type',
	instructions: 'Instructions',
	reviewWorkflow: 'Review',
	prelabelConfigIds: 'Suggestions',
	skeleton: 'Points',
	manualBoxGuideMigration: 'Conversion',
	enabled: 'Enabled',
	order: 'Order',
	added: 'Added',
	removed: 'Removed',
	model: 'Model file',
	outputProcessing: 'Thresholds',
	availableToAnnotators: 'Shown to annotators',
	yolo: 'Output and classes',
	execution: 'Runs on'
};

/** Configuration errors by the server's code. */
const configurationErrors: Record<
	string,
	(params: Record<string, string>, className?: string) => string
> = {
	required: () => 'Enter a value.',
	outOfRange: ({ min, max }) =>
		min && max ? `Enter a number from ${min} to ${max}.` : 'Enter a number in range.',
	invalidValue: () => 'Enter a valid value.',
	invalidPath: () => 'Enter a path inside the dataset, without “..” or backslashes.',
	invalidClassCount: () => 'Choose a class, or disable this workflow.',
	unknownClass: () => 'This class no longer exists. Choose another one.',
	duplicateName: () => 'Another point has this name.',
	duplicateId: () => 'This ID is already used.',
	invalidId: () => 'Use an ID without slashes.',
	pinned: () => 'Recorded poses depend on this workflow’s points, so they can’t change.',
	pinnedTemplate: () => 'Recorded poses depend on this workflow. Keep its saved point layout.',
	pinUnknown: () => 'It isn’t known yet whether recorded poses depend on these points.',
	unknownKeypoint: () => 'This connection names a point that no longer exists.',
	chooseClasses: () => 'This is another model. Choose a class for each of its classes.',
	unknownModel: () => 'This model no longer exists. Choose another one.',
	prelabelSelection: () => 'Choose one model at most.',
	invalidModel: () => 'Choose an output and map at least one class.',
	invalidReview: () => 'Choose None or Approval.',
	lastAdmin: () => admin.people.lock.last,
	selfDemotion: () => admin.people.lock.self,
	unsupportedRole: () => admin.people.retired,
	'classColor.syntax': () => 'Enter a color such as #ff9a2e.',
	'classColor.haloContrast': () => 'Too dark to see on images.',
	'classColor.lowChroma': () => 'Too gray to tell apart on images.',
	'classColor.tooLight': () => 'Too light: it looks like a field line.',
	'classColor.grassHue': () => 'Too close to the color of grass.',
	'classColor.tooSimilar': (_, className) =>
		`Too close to the color of ${className ?? 'another class'}.`,
	'classColor.paletteCapacity': () => 'No color is left that differs enough. Remove a class first.'
};

/** Account settings: shortcuts and preferences. */
export const settings = {
	theme: 'Color theme',
	themeHelp: 'Type to filter. Choosing a theme applies it immediately in this browser.',
	themeFilter: 'Filter by name, light or dark',
	themeList: 'Show color themes',
	themeEmpty: 'No matching themes. Try another name.',
	loadFailed: 'Couldn’t load your settings.',
	retry: 'Try again',
	work: 'Work',
	continueLabel: 'Continue with other workflows',
	continueHelp:
		'When a pass runs out, Labello opens the other pass of this workflow if available, then looks for another workflow.',
	pan: 'Hold to drag the image',
	modifiers: { control: 'Ctrl', alt: 'Alt', shift: 'Shift', command: 'Command' } as const,
	shortcuts: 'Keyboard shortcuts',
	search: 'Search shortcuts',
	conflictsOnly: (count: number) => `Only conflicts (${count})`,
	noMatch: 'No shortcut matches. Try the action’s name or its key.',
	change: (action: string, chord: string) => `Change the shortcut for ${action}, now ${chord}`,
	recording: 'Press a key',
	recordingHelp: 'Press the new key, right-click, or press a side mouse button. Esc cancels.',
	reset: (action: string) => `Reset the shortcut for ${action}`,
	resetAll: 'Reset all to defaults',
	conflict: (others: string) => `Also used by ${others}. Change one of them.`,
	groups: {
		decision: 'Deciding',
		navigation: 'Moving between images',
		panels: 'Panels',
		editing: 'Editing',
		suggestions: 'Suggestions',
		keypoints: 'Points',
		view: 'View',
		review: 'Review',
		app: 'App'
	} as Record<string, string>,
	/** One key serves every primary decision, so it has one name here. */
	primaryDecision: 'Confirm, submit or approve',
	blocked: 'Resolve the conflicting shortcuts first.',
	clean: 'Nothing has changed.',
	saved: 'Settings saved.',
	failed: 'Couldn’t confirm that your settings are saved. Try again.',
	discard: 'Discard changes',
	unsaved: 'You have unsaved changes.'
};

/** The workflow's instructions, opened over the work. */
export const tutorial = {
	title: (workflow: string) => `How to label ${workflow}`,
	empty: 'This workflow has no instructions yet.',
	example: (index: number, total: number) => `Example ${index} of ${total}`,
	unavailable: 'This example image isn’t available.'
};

const utcFormat = new Intl.DateTimeFormat('en-GB', {
	timeZone: 'UTC',
	year: 'numeric',
	month: 'short',
	day: 'numeric',
	hour: '2-digit',
	minute: '2-digit'
});

/** Instants as `2 Dec 2026, 09:12 UTC`: the server's day boundaries are UTC. */
export function formatUtc(instant: string): string {
	const date = new Date(instant);
	return Number.isNaN(date.getTime()) ? instant : `${utcFormat.format(date)} UTC`;
}

const byteUnits = ['bytes', 'KB', 'MB', 'GB', 'TB'] as const;

/** Byte sizes in decimal units with one decimal: `184.2 KB`. */
export function formatBytes(bytes: number): string {
	let value = bytes;
	let unit = 0;
	while (value >= 1000 && unit < byteUnits.length - 1) {
		value /= 1000;
		unit += 1;
	}
	return unit === 0 ? `${formatCount(value)} bytes` : `${value.toFixed(1)} ${byteUnits[unit]}`;
}

/** An event or action identifier read as words: `task_submitted` → `Task submitted`. */
export function humanize(identifier: string): string {
	const words = identifier
		.replace(/([a-z])([A-Z])/g, '$1 $2')
		.replace(/[_:-]+/g, ' ')
		.trim()
		.toLowerCase();
	return words ? words[0]!.toUpperCase() + words.slice(1) : identifier;
}

export const inspect = {
	title: 'Inspect',
	results: 'Images',
	browseImages: 'Browse images',
	showImages: 'Show images',
	hideImages: 'Hide images',
	showInspector: 'Show inspector',
	hideInspector: 'Hide inspector',
	detailsTab: 'Details',
	resizeImages: 'Image list width',
	resizeImagesHint: 'Left and Right arrows resize, Home and End go to the limits, Enter resets.',
	thumbnailFailed: 'No preview',
	position: 'Image position',
	jump: 'Jump to image',
	noStatus: 'No workflow status',
	details: 'Image details',
	annotated: (count: number) =>
		count === 1 ? '1 annotation' : formatCount(count) + ' annotations',
	positionOf: (index: number, total: number) => formatCount(index) + ' / ' + formatCount(total),
	filters: 'Filters',
	showMarks: 'Show annotations on thumbnails',
	overlays: {
		title: 'Overlays',
		classes: 'Classes',
		geometry: 'Geometry',
		boxes: 'Bounding boxes',
		skeletons: 'Skeletons',
		unsupported: (kind: string) => `${kind} (unsupported)`,
		count: (selected: number, total: number) =>
			`${formatCount(selected)} of ${formatCount(total)} ${total === 1 ? 'annotation' : 'annotations'} selected for display`
	},
	search: 'Search images',
	searchPlaceholder: 'Image ID, hash or path',
	workflow: 'Workflow',
	allWorkflows: 'All workflows',
	status: 'Status',
	anyStatus: 'Any status',
	statuses: {
		pending: 'Pending',
		in_progress: 'In progress',
		submitted: 'Awaiting review',
		needs_correction: 'Needs correction',
		completed: 'Completed'
	} as Record<string, string>,
	statusName: (value: string) => inspect.statuses[value] ?? value,
	sort: 'Sort',
	sorts: { path: 'Path', lastChange: 'Last change', status: 'Status' } as const,
	order: 'Order',
	ascending: 'Ascending',
	descending: 'Descending',
	sortLabel: (sort: string, descending: boolean) =>
		`Sort: ${sort.toLowerCase()}, ${descending ? 'descending' : 'ascending'}`,
	moreFilters: 'More filters',
	moreFiltersCount: (count: number) => (count ? `More filters (${count})` : 'More filters'),
	className: 'Class',
	anyClass: 'Any class',
	classNeedsWorkflow: 'Choose a workflow first. Classes match within it.',
	actor: 'Changed by',
	actorHelp: 'Account ID of the person who recorded the change.',
	action: 'Change',
	actionHelp: 'Event type, such as task_submitted.',
	from: 'Changed from (UTC)',
	until: 'Changed until (UTC)',
	untilBeforeFrom: 'Choose a day on or after the first day.',
	eventHelp: 'Actor, change and dates must all match one recorded event. Days are UTC.',
	clearFilters: 'Clear filters',
	apply: 'Apply',
	view: 'View',
	grid: 'Grid',
	table: 'Table',
	count: (total: number) => `${formatCount(total)} ${total === 1 ? 'image' : 'images'}`,
	counting: 'Counting images…',
	loadingMore: 'Loading images…',
	empty: {
		title: 'No images match',
		body: 'Change or clear the filters to see more images.'
	} satisfies Notice,
	emptyDataset: {
		title: 'This dataset has no images yet',
		body: 'Images appear here after a data admin adds them to the dataset.'
	} satisfies Notice,
	failed: {
		title: 'Images couldn’t be loaded',
		body: 'The server didn’t answer. Check your connection and try again.'
	} satisfies Notice,
	retry: 'Retry',
	restarted: 'The image list changed and has been refreshed.',
	changed: 'Images in this dataset changed since the list loaded.',
	refresh: 'Refresh',
	columns: {
		image: 'Image',
		imageId: 'Image ID',
		size: 'Size',
		bytes: 'File size',
		path: 'Path',
		workflows: 'Workflows'
	},
	tableCaption: 'Images in this dataset',
	tileName: (fileName: string, selected: boolean) =>
		selected ? `${fileName}, selected` : fileName,
	detail: {
		region: 'Image details',
		close: 'Close image',
		imageId: 'Image ID',
		size: 'Size',
		bytes: 'File size',
		path: 'Path',
		knownPaths: (count: number) =>
			`Show all ${formatCount(count)} known ${count === 1 ? 'path' : 'paths'}`,
		duplicatePaths: 'Duplicate files',
		workflowStatus: 'Workflow status',
		noWorkflows: 'No workflows are configured.',
		outsideResults: 'Not in the current results',
		outsideResultsBody:
			'This image doesn’t match the filters. It stays open until you choose another.',
		absent: {
			title: 'This image isn’t in the dataset',
			body: 'It may have been removed, or the link is mistyped. Choose an image from the list.'
		} satisfies Notice,
		forbidden: {
			title: 'You can’t open this image',
			body: 'Your roles in this dataset no longer include it. Ask a dataset administrator.'
		} satisfies Notice,
		failed: {
			title: 'This image couldn’t be loaded',
			body: 'The server didn’t answer. Try again.'
		} satisfies Notice,
		overlaysLoading: 'Loading annotations…',
		overlaysFailed: 'Annotations could not be loaded.',
		overlaysStale: 'Refresh failed. Showing the last loaded annotations.'
	},
	history: {
		title: 'History',
		count: (count: number) => `${formatCount(count)} ${count === 1 ? 'event' : 'events'}`,
		empty: 'Nothing has been recorded for this image yet.',
		earlier: 'Show earlier events',
		loading: 'Loading history…',
		failed: 'History couldn’t be loaded.',
		sequence: (sequence: string) => `#${sequence}`,
		decision: (decision: string) => `Decision: ${decision}`,
		reason: (reason: string) => `“${reason}”`,
		reviews: (count: number) => `${formatCount(count)} ${count === 1 ? 'review' : 'reviews'}`,
		exclusion: (category: string) => `Excluded: ${category}`
	},
	returnDialog: {
		title: 'Return to review',
		body: 'Reopen completed workflows on this image for a new review. Geometry and earlier decisions stay as they are.',
		workflows: 'Workflows to return',
		noCompleted: 'No workflow on this image is completed, so nothing can be returned.',
		reason: 'Reason',
		reasonHelp: 'Reviewers see this reason. At most 2,000 bytes.',
		submit: 'Return to review',
		sending: 'Returning…',
		problems: {
			noWorkflow: 'Choose at least one workflow.',
			tooManyWorkflows: 'Choose at most 100 workflows.',
			noReason: 'Enter a reason.',
			reasonTooLong: 'The reason is longer than 2,000 bytes.'
		},
		stale: {
			title: 'This image changed',
			body: 'Someone changed this image since you opened it. Check the workflows below, then return it again. Your reason is kept.'
		} satisfies Notice,
		changed: (workflow: string, before: string, after: string) =>
			`${workflow}: ${before} → ${after}`,
		unchanged: 'The selected workflows are unchanged.',
		reconfirm: 'Return again',
		unknown: {
			title: 'We couldn’t tell whether the return was saved',
			body: 'The connection dropped before the server answered. Retry sends the same return, so it can’t be applied twice.'
		} satisfies Notice,
		retry: 'Retry',
		rejected:
			'The server refused this return. A workflow may not be completed any more, or someone is working on it.',
		edit: 'Change selection',
		done: 'Returned to review.',
		unavailable: 'Only reviewers and data admins can return workflows.'
	}
};

const plural = (count: number, one: string, many: string) =>
	`${formatCount(count)} ${count === 1 ? one : many}`;

function fullyLabeled(complete: number, total: number) {
	return `${formatCount(complete)} of ${plural(total, 'image', 'images')} fully labeled`;
}

/** Statistics overlay (package 36). Units follow decision 11: never a bare number. */
export const stats = {
	scope: 'Statistics scope',
	allDatasets: 'All accessible datasets',
	views: 'Statistics views',
	tabs: { progress: 'Progress', leaderboard: 'Leaderboard', activity: 'Activity' },
	description: 'Image completeness, the leaderboard and daily activity, sampled by the server.',
	sampled: (instant: string) => `Updated ${formatUtc(instant)}`,
	serverDay: (day: string) => `Server day ${day} (UTC)`,
	failed: {
		title: 'Statistics couldn’t be loaded',
		body: 'Check your connection and try again.'
	} satisfies Notice,
	retry: 'Retry',
	loading: 'Loading statistics…',
	unavailable: 'Statistics unavailable.',
	progress: {
		headline: fullyLabeled,
		headlineRest: (total: number) => `of ${plural(total, 'image', 'images')} fully labeled`,
		headlineLabel: 'Fully labeled images',
		percent: (value: number) => `${value}% of images`,
		oneLeft: (count: number) =>
			count === 1
				? '1 image has one workflow left.'
				: `${formatCount(count)} images have one workflow left.`,
		updating: 'Updating image counts',
		updatingFirst: {
			title: 'Counting images',
			body: 'The server is reading every image’s history. Counts appear in a moment.'
		} satisfies Notice,
		unavailable: {
			title: 'Image counts are out of date',
			body: 'The last count failed. These numbers are from the previous count; the server retries on its own.'
		} satisfies Notice,
		unavailableFirst: {
			title: 'Image counts aren’t available',
			body: 'The server couldn’t count this dataset’s images. It retries on its own.'
		} satisfies Notice,
		denominator: (from: number, to: number) =>
			to > from
				? `The dataset grew from ${formatCount(from)} to ${formatCount(to)} images, so the share of fully labeled images can drop while work continues.`
				: `The dataset shrank from ${formatCount(from)} to ${formatCount(to)} images.`,
		noImages: {
			title: 'This dataset has no images yet',
			body: 'Completeness appears once images are added.'
		} satisfies Notice,
		noWorkflows: {
			title: 'No workflow is enabled',
			body: 'An image is fully labeled when every enabled workflow is done. Enable a workflow to start counting.'
		} satisfies Notice,
		histogram: 'Images by workflows left',
		histogramCaption: 'Images by how many workflows are left',
		buckets: {
			done: 'Fully labeled',
			one: 'One workflow left',
			two: 'Two left',
			more: 'Three or more left',
			outside: 'Outside full coverage',
			unknown: 'History unreadable',
			unconfigured: 'No enabled workflow'
		},
		imagesUnit: (count: number) => plural(count, 'image', 'images'),
		pairs: (completed: number, eligible: number) =>
			`${formatCount(completed)} of ${formatCount(eligible)} eligible image–workflow pairs complete`,
		share: (percent: number) =>
			percent > 0 && percent < 0.005
				? '<0.01%'
				: percent < 100 && percent >= 99.995
					? '>99.99%'
					: percent.toFixed(2) + '%',
		datasetCount: (count: number) => plural(count, 'dataset', 'datasets'),
		pairsFailed: 'Workflow completion is unavailable.',
		pairsNone: 'No image–workflow pair is eligible yet.',
		enabled: (count: number) => plural(count, 'workflow enabled', 'workflows enabled'),
		lastBlockers: 'Last workflow on an image',
		lastBlockersCaption: 'Last workflow left, by workflow and next action',
		noLastBlockers: 'No image is one workflow away from done.',
		columns: {
			workflow: 'Workflow',
			images: 'Images',
			needsLabeling: 'Needs labeling',
			needsReview: 'Needs review',
			preparation: 'Preparing',
			repair: 'Repair'
		},
		allWorkflows: 'All workflows',
		outside: (count: number) => `${plural(count, 'image is', 'images are')} outside full coverage.`,
		outsideBody: 'Excluded workflows keep them in the total but prevent completion.',
		showInInspect: 'Show in Inspect',
		unknown: (count: number) =>
			`${plural(count, 'image has', 'images have')} a history the server couldn’t read.`,
		unknownBody: 'A data admin can repair them. They count toward the total.',
		nextAction: 'Next action by image',
		nextActions: {
			labelingOnly: 'Labeling only',
			reviewOnly: 'Review only',
			mixed: 'Labeling and review',
			waitingForPreparation: 'Waiting for preparation',
			needsRepair: 'Repair'
		} as Record<string, string>,
		imageGrid: 'Image completeness',
		gridFailed: 'Image progress is unavailable.',
		gridLoading: 'Loading image progress…',
		firstImages: 'First images',
		nextImages: 'Next images',
		remaining: (n: number) => formatCount(n) + ' remaining',
		datasetsCaption: 'Workflow assignment completion by dataset',
		datasetColumn: 'Dataset',
		completeColumn: 'Complete',
		eligibleColumn: 'Eligible pairs',
		shareColumn: 'Share',
		openDataset: (name: string) => `Show ${name}`,
		perWorkflowCaption: 'Completion by workflow',
		notEligible: 'Nothing eligible'
	},
	leaderboard: {
		metric: 'Ranked by',
		metrics: {
			score: 'Score',
			labeled: 'Labeled',
			reviewed: 'Reviewed',
			acceptance: 'Acceptance',
			streak: 'Streak'
		} as Record<string, string>,
		points: 'points',
		unitNote: {
			score: 'Rank uses exact points. Score uses a square-root scale.',
			labeled: 'Labeled items that passed review or needed none.',
			reviewed: 'Confirmed review decisions that still stand.',
			acceptance: 'Accepted share of the review decisions each person received.',
			streak:
				'Current streak in UTC days meeting the labeling or review goal. The period filters contributors.'
		} as Record<string, string>,
		period: 'Period',
		periods: {
			today: 'Today',
			week: 'Last 7 days',
			month: 'Last month',
			quarter: 'Last quarter',
			year: 'Last year',
			overall: 'All time'
		} as Record<string, string>,
		podium: 'Podium',
		place: (rank: number) => ['First', 'Second', 'Third'][rank - 1] ?? `Rank ${rank}`,
		tied: (count: number) => `and ${plural(count, 'more', 'more')} tied`,
		tiedLabel: (count: number) =>
			`${plural(count, 'more person shares', 'more people share')} the last podium place`,
		exact: 'Exact points',
		accepted: 'Accepted',
		streakDays: (n: number) => plural(n, 'day', 'days'),
		decisions: (n: number, total: number) => formatCount(n) + ' of ' + formatCount(total),
		caption: 'Ranking',
		columns: { rank: 'Rank', name: 'Name' },
		unranked: '—',
		unrankedNote: 'People with no decisions received have no acceptance rank.',
		empty: {
			title: 'No one is ranked yet',
			body: 'Rankings appear once someone has confirmed work in this period.'
		} satisfies Notice,
		unsupported: {
			title: 'Scores can’t be shown',
			body: 'This dataset’s scores were recorded under a newer scoring version than this server reads. Labeled, reviewed, acceptance and streak still work.'
		} satisfies Notice,
		page: (first: number, last: number, total: number) =>
			`${formatCount(first)}–${formatCount(last)} of ${formatCount(total)}`,
		previous: 'Previous page',
		next: 'Next page',
		you: 'You'
	},
	activity: {
		range: 'Range',
		ranges: {
			'7': '7 days',
			'30': '30 days',
			'90': '90 days',
			'365': 'Year'
		} as Record<string, string>,
		mine: 'My activity',
		team: 'Everyone',
		who: 'Whose activity',
		confirmedItems: (count: number) => plural(count, 'confirmed item', 'confirmed items'),
		chart: 'Daily activity',
		chartLabel: (labeled: number, reviewed: number, days: number) =>
			`Daily confirmed items over ${plural(days, 'day', 'days')}: ${formatCount(labeled)} labeled and ${formatCount(reviewed)} reviewed in total.`,
		view: 'Activity view',
		calendar: 'Calendar',
		history: 'Contributor history',
		contributor: 'Contributor',
		choose: 'Choose a contributor',
		noContributors: 'No contributors yet.',
		unavailableRoster: 'Contributor list unavailable.',
		year: 'UTC year',
		earliest: (date: string) => 'Earliest activity: ' + date + ' UTC.',
		noTotal: 'Total unavailable',
		previousYear: 'Previous year',
		nextYear: 'Next year',
		previousDay: 'Previous day',
		nextDay: 'Next day',
		inspectDay: 'Inspect UTC day',
		historyDay: 'History day (UTC)',
		cumulative: (metric: string) => 'Cumulative ' + metric.toLowerCase(),
		legendLabeled: 'Labeled',
		legendReviewed: 'Reviewed',
		streak: (days: number) =>
			`${plural(days, 'day', 'days')} labeling streak, across accessible datasets`,
		empty: 'Nothing was recorded in this range.',
		focus: (count: number) => plural(count, 'focus window', 'focus windows')
	}
};

/** New dataset and import (package 37). One panel, one action (decision U1). */
export const newDataset = {
	browseFolders: 'Browse server folders',
	title: 'New dataset',
	back: 'Datasets',
	startFrom: 'Start from',
	sources: { empty: 'Empty', copy: 'Copy schema from…', folder: 'Import from folder' },

	name: 'Name',
	id: 'ID',
	idHelp: 'Used in links and on disk. It can’t change later.',
	idFree: 'Available when created',
	problems: {
		nameMissing: 'Enter a name.',
		idMissing: 'Enter an ID.',
		idUnsafe: 'Use one path segment: no slashes, and not “.” or “..”.',
		idTooLong: 'Use at most 255 bytes.',
		idTaken: 'Another dataset or import already uses this ID. Choose another.',
		notGroundTruth: 'Confirm that these labels are ground truth.',
		finalNeedsExhaustive:
			'Final ground truth needs every object labeled. Confirm it, or choose review.',
		noSplit: 'Choose at least one split.',
		mappingInvalid: 'Check the highlighted class and workflow settings.',
		repeatedKeypoint: 'Give each keypoint its own name.',
		noImageFolder: 'Choose the folder that holds the images.',
		provenanceMissing: 'Say where these labels come from.'
	} as Record<string, string>,
	copy: {
		source: 'Copy classes and workflows from',
		chooseSource: 'Choose a dataset',
		noSources: 'You aren’t a data admin of any dataset, so there is nothing to copy from.',
		preview: 'What will be copied',
		classes: (count: number) => `${formatCount(count)} ${count === 1 ? 'class' : 'classes'}`,
		workflows: (count: number) => `${formatCount(count)} ${count === 1 ? 'workflow' : 'workflows'}`,
		images: 'Images, labels and history are not copied.',
		previewFailed: 'The classes and workflows couldn’t be loaded. Try again.',
		changed: {
			title: 'The source dataset changed',
			body: 'Its classes or workflows changed while you were choosing. Check them below, then create the dataset again.'
		} satisfies Notice,
		failed: 'The dataset couldn’t be created. Check your connection and try again.',
		created: (name: string) => `${name} created.`
	},
	folder: {
		location: 'Folder',
		local: 'On this computer',
		server: 'On the server',
		root: 'Import root',
		path: 'Folder within root',
		pathHelp: 'Leave blank to import the root folder.',
		pathError: 'Enter a relative folder path.',
		rootsFailed: 'Server folders could not be loaded.',
		noRoots: 'No server folders are available for this account.',
		choose: 'Choose folder',
		chooseAgain: 'Choose another folder',
		chooseHelp: 'A YOLO or COCO dataset folder with its images and label files.',
		empty: 'That folder has no files this client can upload.',
		starting: 'Starting the import…',
		tooMany:
			'Too many imports are open. Finish or cancel one from Activity, then try again. The folder stays chosen.',
		tryAgain: (folder: string) => `Try “${folder}” again`,
		startFailed: 'The import couldn’t start. Check your connection and try again.',
		notAllowed: 'Only server administrators can import datasets.'
	}
};

export const importPanel = {
	browseDescriptors: 'Browse staged descriptors',
	stagedSource: 'Staged source',
	browseImages: (name: string) => `Browse images for ${name}`,
	selectedImage: (name: string, image: string) => `Selected image for ${name} · ${image}`,
	loadingDraft: 'Loading import settings…',
	restoreFailed: {
		title: 'Couldn’t load the import settings',
		body: 'Try again to recover the settings saved for this import.'
	},
	title: 'Import dataset',
	folderSummary: (images: number, labels: number, descriptors: number) =>
		`${formatCount(images)} ${images === 1 ? 'image' : 'images'}, ${formatCount(labels)} label ${labels === 1 ? 'file' : 'files'}, ${formatCount(descriptors)} ${descriptors === 1 ? 'descriptor' : 'descriptors'}`,
	hidden: (count: number) =>
		`${formatCount(count)} hidden ${count === 1 ? 'file is' : 'files are'} left out.`,
	upload: {
		hashing: (done: string, total: string) => `Reading files, ${done} of ${total}.`,
		registering: 'Registering files…',
		uploading: (done: string, total: string) =>
			`Uploading, ${done} of ${total}. You can keep editing; the import waits for the upload.`,
		done: 'All files uploaded.',
		problems: {
			unreadable: 'A file couldn’t be read. It may have moved or changed. Choose the folder again.',
			rejected: 'The server refused a file. Choose the folder again, or start a new import.',
			unreachable: 'The upload lost its connection.',
			noProgress:
				'The server accepted no bytes for a chunk, so the upload stopped instead of repeating it.',
			changed:
				'This folder isn’t the one this import uploaded. Choose that folder, or start over with this one.',
			unknownSource:
				'This browser can’t tell which folder this import uploaded, so nothing was sent. Start over to import this folder.'
		} as Record<string, string>,
		retry: 'Resume upload',
		reselect: {
			title: 'Choose the folder again',
			body: 'This browser doesn’t keep access to the folder after a reload. Choose the same folder: files already uploaded are matched and skipped.'
		} satisfies Notice,
		startOver: 'Start over with this folder',
		startOverFailed: 'The new import couldn’t start. Try again.'
	},
	dataset: 'Dataset',
	format: 'Format',
	descriptor: 'Dataset descriptor',
	descriptors: 'Annotation files',
	/** A descriptor the browser can't name: another browser uploaded it. */
	descriptorNumber: (number: number, splits: readonly string[]) =>
		`Descriptor ${formatCount(number)} (${splits.join(', ')})`,
	imageFile: (descriptor: string) => `Image file for ${descriptor}`,
	serverImagePathHelp:
		'For a server folder, enter a path from the configured import root. If you selected coco, for example, enter coco/images/ball.png. You can also use a registered image file ID.',
	serverImagePathError:
		'The server could not use this source selection. Check the descriptor and the image path, including the folder you selected within the import root.',
	imageFolder: (descriptor: string) => `Image folder for ${descriptor}`,
	detectFailed: 'The uploaded files couldn’t be inspected.',
	detectAgain: 'Try again',
	profiles: {
		ultralytics_yolo_detect_v1: 'YOLO detection',
		ultralytics_yolo_pose_v1: 'YOLO pose',
		coco_instances_gt_v1: 'COCO instances',
		coco_keypoints_gt_v1: 'COCO keypoints'
	} as Record<string, string>,
	detecting: 'Looking for a dataset descriptor…',
	noDescriptor: {
		title: 'No dataset descriptor found',
		body: 'The folder needs a YOLO data.yaml or a COCO annotations file. Choose another folder.'
	} satisfies Notice,
	found: (profile: string, splits: readonly string[]) =>
		splits.length ? `Found ${profile}. Splits: ${splits.join(', ')}.` : `Found ${profile}.`,
	splits: 'Splits',
	labels: 'Imported labels',
	authority: {
		final: 'Final ground truth',
		finalHelp: 'Images count as complete for these workflows. Nobody reviews them.',
		needsReview: 'Need review',
		needsReviewHelp: 'Every image goes to review first.'
	},
	groundTruth: 'These labels are ground truth, not model predictions.',
	exhaustive:
		'Every object of these classes in these images has a label. An image with no label for a class truly contains none.',
	provenance: 'Where the labels come from',
	provenanceHelp: 'Kept with the dataset’s history.',
	classes: 'Classes and workflows',
	classesHelp: 'Each class in the folder becomes a class here. Rename, recolour or leave one out.',
	classesCaption: 'Class mapping',
	columns: {
		source: 'In the folder',
		include: 'Import',
		name: 'Class',
		color: 'Colour',
		workflow: 'Workflow'
	},
	includeClass: (name: string) => `Import ${name}`,
	className: (source: string) => `Class name for ${source}`,
	classColor: (name: string) => `Colour for ${name}`,
	classOptions: (name: string) => `Labels and workflows for ${name}`,
	classAuthority: 'Imported labels',
	likeImport: 'Same as the import',
	boxes: 'Boxes',
	boxSources: {
		direct: 'From the folder',
		keypoints: 'Drawn around the keypoints',
		omit: 'Leave out'
	} as Record<string, string>,
	keypoints: 'Keypoints',
	keypointSources: {
		direct: 'From the folder',
		guide: 'Annotated later, inside each box',
		template: 'Placed in each box',
		omit: 'Leave out'
	} as Record<string, string>,
	boxesWorkflow: 'Box workflow',
	keypointsWorkflow: 'Keypoint workflow',
	keypointNames: 'Keypoint names',
	keypointNamesHelp: 'In order, separated by commas.',
	repeatedKeypoint: (name: string) => `“${name}” is named twice. Give each keypoint its own name.`,
	pointAt: (name: string, axis: 'x' | 'y') =>
		`${name}: ${axis === 'x' ? 'from the left' : 'from the top'}, 0 to 1`,
	refused: {
		className: 'Enter a class name.',
		classId: 'This class ID can’t be used.',
		color: 'Choose another colour: this one is too close to another class or too dark.'
	} as Record<string, string>,
	refusedOther: 'The server refused this value.',
	refusedMappings:
		'These class settings don’t fit together. Check the keypoint names and workflows.',
	classesPending: 'Classes appear after the first check.',
	findings: 'Findings',
	noFindings: 'Nothing needs a decision.',
	findingCount: (count: number, consequence: string) => `${formatCount(count)} ${consequence}`,
	choice: (field: string) => `What to do: ${humanize(field)}`,
	acknowledge: 'I understand what happens to these.',
	summary: 'What will be created',
	summaryRows: {
		images: 'Images',
		objects: 'Objects',
		annotations: 'Annotations',
		tasks: 'Workflows',
		skipped: 'Skipped objects',
		clipped: 'Clipped to the image'
	},
	checking: 'Checking…',
	checked: 'Checked against the uploaded files.',
	unchecked: 'Not checked yet.',
	checkFailed: 'The import couldn’t be checked. Change a field, or choose Import to try again.',
	checkRefused: 'The server refused a setting.',
	blocked: {
		settings: 'Fix the highlighted fields to import.',
		upload: 'Import waits for the upload.',
		checking: 'Checking the latest settings…',
		unchecked: 'Waiting for the first check.',
		findings: 'Resolve the findings above to import.'
	} as Record<string, string>,
	waiting: 'Import starts when the upload and the check finish.',
	committing: 'Creating the dataset…',
	changed: {
		title: 'The import changed',
		body: 'A newer check gives a different result. Review the summary, then import again.'
	} satisfies Notice,
	commitFailed: 'The dataset couldn’t be created. Try again.',
	published: (name: string) => `${name} created.`,
	cancel: {
		pending: 'Cancelling… The server is stopping the import.',
		done: {
			title: 'Import cancelled',
			body: 'Its uploaded files are discarded. Start again from New dataset.'
		} satisfies Notice,
		failed: 'The import couldn’t be cancelled. Try again.',
		startAgain: 'New dataset'
	},
	finished: {
		title: 'This import is finished',
		body: 'Open the dataset it created, or start a new import.'
	} satisfies Notice,
	failedJob: {
		title: 'This import failed',
		body: 'Cancel it to discard its files, then start again.'
	} satisfies Notice,
	missing: {
		title: 'This import doesn’t exist',
		body: 'It may have finished, expired or belong to someone else.'
	} satisfies Notice,
	openDataset: 'Open dataset'
};

export const delivery = {
	exportIntro:
		'Downloads finished images with their labels in a training format. Unfinished and excluded images are left out and counted.',
	format: 'Format',
	profiles: {
		ultralytics_yolo_detect_v1: 'YOLO detection',
		ultralytics_yolo_pose_v1: 'YOLO pose'
	} as Record<string, string>,
	classes: 'Classes',
	classesFor: (workflow: string) => `Classes from ${workflow}`,
	noClassesForProfile: 'No workflow of this dataset has classes for this format.',
	classesLoading: 'Loading classes…',
	classesUnavailable: 'The dataset’s classes couldn’t be loaded. Try again.',
	splits: 'Splits',
	fallbackSplit: 'Images without a split go to',
	splitNames: { train: 'Train', val: 'Validation', test: 'Test' } as Record<string, string>,
	classOrder: 'Class numbers in the files',
	classNumbers: (names: readonly string[]) =>
		`Numbered ${names.map((name, index) => `${index} ${name}`).join(', ')}`,
	reorder: 'Change numbering',
	classUp: (name: string) => `Move ${name} up`,
	classDown: (name: string) => `Move ${name} down`,
	conflicts: 'Images in several splits',
	conflictsIntro: 'Each image can be exported in one split only.',
	everyConflict: 'Put all of them in',
	conflictFor: (image: string) => `Split for ${image}`,
	conflictIn: (splits: readonly string[]) => `in ${splits.join(' and ')}`,
	chooseSplit: 'Choose a split',
	problems: {
		noClasses: 'Choose at least one class.',
		noSplits: 'Choose at least one split.'
	} as Record<string, string>,
	preview: 'What will be exported',
	previewRows: {
		includedImages: 'Images',
		emptyImages: 'Of these, without objects',
		objects: 'Objects',
		omittedImages: 'Left out',
		blockingImages: 'Blocking',
		sourceBytes: 'Source size'
	},
	omissions: 'Why images are left out',
	omissionReasons: {
		unselected_split: 'In a split you didn’t choose',
		unfinished: 'Not finished',
		excluded_coverage: 'Excluded from a workflow',
		incomplete_coverage: 'Not covered by every chosen workflow',
		unverified_annotations: 'Labels not verified',
		changed_review_policy: 'Review policy changed since labeling',
		unresolved_migration: 'Conversion not resolved'
	} as Record<string, string>,
	blockers: 'What stops the export',
	blockerRow: (reason: string, target: string) => `${reason}: ${target}`,
	quota: (projected: string, limit: string) => `${projected} would exceed the ${limit} limit`,
	moreBlockers: (count: number) => `and ${formatCount(count)} more`,
	previewing: 'Updating the preview…',
	previewed: 'Matches the options above.',
	previewFailed: 'The preview couldn’t be loaded. Change an option to try again.',
	refusals: {
		ambiguousClass: 'A class is chosen from two workflows. Keep it in one of them.',
		incompatibleSkeletons: 'The chosen classes have different keypoints. Export them separately.',
		selectionSize: 'An export can hold up to 256 classes.'
	} as Record<string, string>,
	blocked: {
		noClasses: 'Choose at least one class to export.',
		noSplits: 'Choose at least one split to export.',
		previewing: 'Waiting for the preview.',
		failed: 'The preview couldn’t be loaded.',
		blockers: 'Resolve what stops the export first.',
		empty: 'No finished image matches these options.'
	} as Record<string, string>,
	changed: {
		title: 'The export changed',
		body: 'The dataset changed while you were choosing. Check the new preview, then export again.'
	} satisfies Notice,
	submitFailed: 'The export couldn’t start. Try again.',
	notStarted: 'The export you chose before the last change didn’t start.',
	started: 'Export started. It appears below when it’s ready.',
	jobs: 'Recent exports',
	noJobs: 'No exports yet.',
	jobsFailed: 'Recent exports couldn’t be loaded.',
	jobColumns: {
		state: 'State',
		contents: 'Contents',
		available: 'Available until',
		actions: 'Actions'
	},
	jobState: {
		queued: 'Queued',
		scanning: 'Building',
		cancelPending: 'Cancelling',
		publishing: 'Publishing',
		completed: 'Ready',
		cancelled: 'Cancelled',
		failed: 'Failed',
		interrupted: 'Interrupted',
		inputsChanged: 'Dataset changed',
		expired: 'Expired'
	} as Record<string, string>,
	jobProgress: (processed: number, total: number | null | undefined) =>
		total
			? `${formatCount(processed)} of ${formatCount(total)} images`
			: `${formatCount(processed)} images`,
	jobContents: (images: number, objects: number, omitted: number) =>
		`${formatCount(images)} ${images === 1 ? 'image' : 'images'}, ${formatCount(objects)} ${objects === 1 ? 'object' : 'objects'}, ${formatCount(omitted)} left out`,
	startedBy: (who: string | null) => (who ? `Started by ${who}` : 'Started by you'),
	cancelFailed: 'The export couldn’t be cancelled. Try again.',
	cancelFor: (job: string) => `Cancel export ${job}`,
	cancelWhich: 'Several exports are running. Cancel one in the list.',
	download: 'Download',
	downloadExport: (contents: string) => `Download export: ${contents}`,
	details: 'Details',
	detailsFor: (job: string) => `Details for export ${job}`,
	detailsEmpty: 'Nothing was left out or blocked.',
	detailsMore: 'Show more',
	detailsFailed: 'The details couldn’t be loaded.',
	detailOmitted: (reason: string) => `Left out: ${reason}`,
	detailBlocked: (reason: string) => `Blocked: ${reason}`,
	snapshotIntro:
		'A snapshot keeps this dataset’s labels, configuration and history as they are now. Labello can’t restore one by itself; download it to keep it elsewhere.',
	included: 'Included',
	omitted: 'Not included',
	snapshots: 'Snapshots',
	noSnapshots: 'No snapshots yet.',
	catalogFailed: 'Snapshots couldn’t be loaded.',
	snapshotColumns: { created: 'Created', files: 'Files', size: 'Size', downloads: 'Downloads' },
	archive: 'Archive',
	archiveFor: (when: string) => `Archive of the snapshot from ${when}`,
	manifest: 'Manifest',
	manifestFor: (when: string) => `Manifest of the snapshot from ${when}`,
	files: 'Files',
	filesFor: (when: string) => `Files of the snapshot from ${when}`,
	findFile: 'Find a file',
	fileCount: (shown: number, total: number) =>
		`${formatCount(shown)} of ${formatCount(total)} files`,
	noFiles: 'No file matches.',
	creating: 'Creating the snapshot…',
	created: 'Snapshot created.',
	createFailed: 'The snapshot couldn’t be created. Try again.',
	retry: 'Try again',
	loading: 'Loading…'
};

export const predictionScope = {
	applying: 'Waiting for the server to confirm the change.',
	waitForScope: 'Wait for the current scope check.',
	nonePaused: 'There are no paused pairs in this scope.',
	alreadyPaused:
		'Every pair is already paused and there are no unused predictions or matching runs.',
	confirmFirst: 'Confirm the reset consequences first.',
	title: 'Prediction preparation',
	loadFailed: 'Couldn’t load prediction scopes.',
	retry: 'Retry scopes',
	loading: 'Loading prediction scopes…',
	nothingToReset:
		'There are no unused predictions, matching runs or workflow/model pairs to reset.',
	paused: 'Paused scopes',
	action: 'Action',
	target: 'Applies to',
	dataset: 'Entire dataset',
	intersection: 'Workflow and model',
	scopeWorkflow: 'Scope workflow',
	scopeModel: 'Scope model',
	workflow: 'Workflow',
	model: 'Model',
	checking: 'Checking scope…',
	previewFailed: 'Couldn’t check this scope.',
	retryCheck: 'Retry scope check',
	reset: 'Reset and pause',
	resume: 'Resume preparation',
	confirm: 'I confirm this reset and pause.',
	didReset: 'Predictions reset and paused.',
	didResetUnused: 'Unused predictions reset.',
	didResume: 'Prediction preparation resumed.',
	stale: 'The scope changed. Review the current counts.',
	failed: 'The server could not confirm the change. Check the refreshed scope.',

	resetConsequences: (results: number, runs: number, pairs: number) =>
		`Remove ${formatCount(results)} unused prediction ${results === 1 ? 'result' : 'results'}. Cancel ${formatCount(runs)} whole matching ${runs === 1 ? 'run' : 'runs'}, including work in other scopes within those runs. Pause preparation for ${formatCount(pairs)} workflow/model ${pairs === 1 ? 'pair' : 'pairs'}. Displayed predictions, saved annotations and their provenance stay available.`,
	resumeConsequences: (pairs: number) =>
		`Resume preparation for ${formatCount(pairs)} paused workflow/model ${pairs === 1 ? 'pair' : 'pairs'}. Removed hints are not recovered.`
};

export const sourceBrowser = {
	parent: 'Parent folder',
	refresh: 'Refresh files',
	restarted: 'The source changed. Showing the first page.',
	loading: 'Loading folder…',
	failed: 'Couldn’t open this folder. Refresh or choose another folder.',
	entries: 'Folder entries',
	empty: 'No matching entries.',
	previous: 'Previous page',
	next: 'Next page',
	choose: 'Choose this folder'
};

export const predictions = {
	title: 'Predictions',
	intro:
		'Generate model predictions ahead of labeling, so annotators start from a suggestion. Predictions that are still valid are reused.',
	unavailable: {
		title: 'No prediction service',
		body: 'This server has no prediction service configured, so predictions can’t be generated.'
	} satisfies Notice,
	workflows: 'Workflows with a model',
	noWorkflows: 'No workflow of this dataset is bound to a prediction model.',
	loadFailed: 'The workflows couldn’t be loaded.',
	loading: 'Loading…',
	model: (config: string) => `Model ${config}`,
	preparation: {
		prepared: 'Prepared',
		pending: 'Preparing',
		failed: 'Preparation failed',
		paused: 'Paused'
	} as Record<string, string>,
	pausedScope: (workflow: string, config: string) =>
		`Predictions are paused for ${workflow} with model ${config}`,
	lastRun: (when: string) => `Last run ${when}`,
	estimate: 'What will be generated',
	estimateRows: { total: 'Images', reusable: 'Already predicted', fresh: 'To generate' },
	estimateFor: (name: string, total: number, reusable: number) =>
		`${name}: ${formatCount(total)} ${total === 1 ? 'image' : 'images'}, ${formatCount(reusable)} reused`,
	blockers: {
		disabled: 'The workflow is disabled',
		modelUnavailable: 'The model isn’t available',
		modelIncompatible: 'The model doesn’t fit this workflow',
		resultBytesLimit: 'The results would be too large',
		generationFailed: 'The last generation failed',
		paused: 'Predictions are paused for this workflow',
		jobActive: 'A generation is already running',
		noEligibleImages: 'No image needs predictions',
		capacityReached: 'The server is at capacity; try later',
		imagesUnavailable: 'images can’t be read',
		resultLimit: 'predictions would exceed the result limit'
	} as Record<string, string>,
	blockerWithCount: (count: number, reason: string) => `${formatCount(count)} ${reason}`,
	estimating: 'Updating the estimate…',
	estimated: 'Matches the selection.',
	estimateFailed: 'The estimate couldn’t be loaded. Change the selection to try again.',
	blocked: {
		noSelection: 'Choose at least one workflow.',
		estimating: 'Waiting for the estimate.',
		failed: 'The estimate couldn’t be loaded.',
		blockers: 'Resolve what stops generation first.',
		nothing: 'Every chosen image already has predictions.',
		unavailable: 'This server has no prediction service.'
	} as Record<string, string>,
	changed: {
		title: 'The estimate changed',
		body: 'The dataset changed while you were choosing. Check the new estimate, then generate again.'
	} satisfies Notice,
	submitFailed: 'Generation couldn’t start. Try again.',
	notStarted: 'The generation you chose before the last change didn’t start.',
	started: 'Generating predictions.',
	runs: 'Recent runs',
	noRuns: 'No predictions generated yet.',
	runCounts: (generated: number, empty: number, skipped: number, failed: number) =>
		`${formatCount(generated)} generated, ${formatCount(empty)} empty, ${formatCount(skipped)} skipped, ${formatCount(failed)} failed`
};

export const activity = {
	label: 'Activity',
	running: (count: number) => `Activity: ${formatCount(count)} running`,
	idle: 'Activity: nothing running',
	title: 'Activity',
	empty: 'Nothing has run recently.',
	failed: 'Activity couldn’t be loaded.',
	kinds: {
		import: 'Import',
		export: 'Export',
		ingest: 'Ingest',
		prelabel: 'Predictions',
		snapshot: 'Snapshot',
		conversion: 'Conversion'
	} as Record<string, string>,
	open: (kind: string, where: string) => `${kind} in ${where}`,
	progress: (processed: number, total: number | null | undefined) =>
		total ? `${formatCount(processed)} of ${formatCount(total)}` : formatCount(processed)
};

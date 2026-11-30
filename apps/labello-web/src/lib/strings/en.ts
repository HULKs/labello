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

export const shell = {
	product: 'Labello',
	skipToWork: 'Skip to work area',
	workArea: 'Work area',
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
	open: 'Start labeling',
	choose: 'Choose a workflow'
};

export const work = {
	pass: 'Objects',
	workflowLabel: (taskId: string) => `Workflow ${taskId}`,
	confirm: 'Confirm & next',
	confirmShortcut: 'Space',
	confirmShortcutHint: 'Shortcut: Space',
	confirming: 'Confirming',
	acquiring: 'Finding the next object',
	opening: 'Opening this object',
	checkAgain: 'Check again',
	checkNow: 'Check now',
	retry: 'Retry',
	reload: 'Reload object',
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

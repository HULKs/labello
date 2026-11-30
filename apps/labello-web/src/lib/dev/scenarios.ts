import { http, HttpResponse, type HttpHandler } from 'msw';
import type { BoxObjectItem, ConfirmBoxObject, ErrorEnvelope } from '#lib/api/contract.js';
import { syntheticFetch } from './canvas/synthetic.js';
import { recorded } from './fixtures.js';

/**
 * Named scenarios for development, component tests and the Playwright smoke
 * test. Each one starts from the responses the real server recorded in
 * `crates/labello-contract/fixtures`, so the client is exercised against
 * the wire format the Rust contract test pins.
 */
export const scenarioNames = [
	'claimed',
	'empty',
	'blocked',
	'retryLater',
	'conflict',
	'duplicateReceipt',
	'errorEnvelope',
	'signedOut'
] as const;

export type ScenarioName = (typeof scenarioNames)[number];

export const scenarioDescriptions: Record<ScenarioName, string> = {
	claimed: 'One object to confirm, then nothing left',
	empty: 'No objects need confirming',
	blocked: 'Workflow paused for balance',
	retryLater: 'Objects still being prepared',
	conflict: 'Object changed before confirming',
	duplicateReceipt: 'Confirmation lost, retry gets the same receipt',
	errorEnvelope: 'No annotator role in the dataset',
	signedOut: 'Signed out with local sign-in offered'
};

export function isScenarioName(value: unknown): value is ScenarioName {
	return typeof value === 'string' && (scenarioNames as readonly string[]).includes(value);
}

/** A stand-in CSRF value. Scenarios never see real sessions or credentials. */
export const scenarioCsrfToken = 'scenario-csrf-placeholder';

export const scenarioSelection = {
	datasetId: 'ds',
	taskId: recorded.claimed.taskId
} as const;

const api = (path: string) => `*/api${path}`;

const signedIn = {
	account: { userId: 'scenario-annotator', displayName: 'Scenario annotator' },
	canCreateDatasets: false,
	csrfToken: scenarioCsrfToken
};

function envelope(status: number, body: ErrorEnvelope) {
	return HttpResponse.json(body, { status, headers: { 'x-request-id': body.requestId } });
}

function claimedItem(revision = recorded.claimed.revision): BoxObjectItem {
	const { outcome: _claimed, ...item } = recorded.claimed;
	return { ...item, revision };
}

// Mirrors the server's response to an unsafe request without a valid CSRF token.
const csrfRejected: ErrorEnvelope = {
	code: 'csrfFailure',
	message: 'Request verification failed',
	fieldErrors: [],
	requestId: 'scenario-csrf'
};

function sessionHandlers(signedInAtStart: boolean): HttpHandler[] {
	let session = signedInAtStart;
	return [
		http.get(api('/me'), () =>
			session
				? HttpResponse.json(signedIn, { headers: { 'cache-control': 'no-store' } })
				: HttpResponse.json({ error: 'authentication required' }, { status: 401 })
		),
		http.get(api('/auth/options'), () =>
			HttpResponse.json({ githubOauth: false, localAdminLogin: true })
		),
		http.post(api('/auth/local-admin'), () => {
			session = true;
			return HttpResponse.json(signedIn);
		})
	];
}

type ConfirmPolicy = (
	command: ConfirmBoxObject,
	attempt: number
) => Response | Promise<Response> | 'commit';

interface QueueOptions {
	/** Revision returned by each successive display acknowledgement. */
	displayRevisions?: string[];
	confirm?: ConfirmPolicy;
	/** Commit the first confirmation but drop its response, as a lost connection would. */
	loseFirstResponse?: boolean;
}

/** The claimed object's image: a drawn frame with the server's preview headers. */
function imageHandlers(): HttpHandler[] {
	const serve = syntheticFetch({ width: 1600, height: 1200 });
	const respond = ({ request }: { request: Request }) =>
		serve(request.url, { signal: request.signal });
	return [
		http.get(api('/datasets/:datasetId/images/:imageId/encoded-preview'), respond),
		http.get(api('/datasets/:datasetId/images/:imageId/detail'), respond)
	];
}

/** One claimable object that leaves the queue empty once confirmed. */
function oneObjectQueue(options: QueueOptions = {}): HttpHandler[] {
	const revisions = options.displayRevisions ?? [recorded.claimed.revision];
	let displays = 0;
	let confirmAttempts = 0;
	let committed: string | undefined;
	let currentRevision = revisions[0];
	return [
		...imageHandlers(),
		http.post(api('/work/box-objects/acquire'), () =>
			HttpResponse.json(committed ? recorded.empty : recorded.claimed)
		),
		http.post(api('/work/box-objects/display'), () => {
			currentRevision = revisions[Math.min(displays, revisions.length - 1)];
			displays += 1;
			return HttpResponse.json(claimedItem(currentRevision));
		}),
		http.post(api('/work/box-objects/confirm'), async ({ request }) => {
			if (request.headers.get('x-csrf-token') !== scenarioCsrfToken) {
				return envelope(401, csrfRejected);
			}
			const command = (await request.json()) as ConfirmBoxObject;
			if (committed !== undefined) {
				// Identical retries return the original receipt; anything else conflicts.
				return command.operationId === committed
					? HttpResponse.json({ ...recorded.duplicateReceipt, operationId: committed })
					: envelope(409, recorded.conflict);
			}
			confirmAttempts += 1;
			const policy = options.confirm?.(command, confirmAttempts) ?? 'commit';
			if (policy !== 'commit') return policy;
			if (command.expectedRevision !== currentRevision) return envelope(409, recorded.conflict);
			committed = command.operationId;
			if (options.loseFirstResponse && confirmAttempts === 1) return HttpResponse.error();
			return HttpResponse.json({ ...recorded.duplicateReceipt, operationId: committed });
		})
	];
}

function acquireOnly(response: () => Response): HttpHandler[] {
	return [http.post(api('/work/box-objects/acquire'), response)];
}

const refreshedRevision = 'f'.repeat(64);

export function scenarioHandlers(name: ScenarioName): HttpHandler[] {
	switch (name) {
		case 'claimed':
			return [...sessionHandlers(true), ...oneObjectQueue()];
		case 'empty':
			return [...sessionHandlers(true), ...acquireOnly(() => HttpResponse.json(recorded.empty))];
		case 'blocked':
			return [...sessionHandlers(true), ...acquireOnly(() => HttpResponse.json(recorded.blocked))];
		case 'retryLater':
			return [
				...sessionHandlers(true),
				...acquireOnly(() => HttpResponse.json(recorded.retryLater))
			];
		case 'conflict':
			// Another tab displayed the object again, so the first revision is stale.
			return [
				...sessionHandlers(true),
				...oneObjectQueue({
					displayRevisions: [recorded.claimed.revision, refreshedRevision],
					confirm: (command, attempt) =>
						attempt === 1 && command.expectedRevision === recorded.claimed.revision
							? envelope(409, recorded.conflict)
							: 'commit'
				})
			];
		case 'duplicateReceipt':
			// The first confirmation commits, but its response never arrives.
			return [...sessionHandlers(true), ...oneObjectQueue({ loseFirstResponse: true })];
		case 'errorEnvelope':
			return [
				...sessionHandlers(true),
				...acquireOnly(() => envelope(403, recorded.errorEnvelope))
			];
		case 'signedOut':
			return [...sessionHandlers(false), ...oneObjectQueue()];
	}
}

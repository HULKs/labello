import { delay, http, HttpResponse, sse, type HttpHandler } from 'msw';
import type {
	BoxObjectItem,
	BuildIdentity,
	ConfirmBoxObject,
	DatasetSummary,
	ErrorEnvelope,
	SessionEvent,
	SessionInfo
} from '#lib/api/contract.js';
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
	'signedOut',
	'reviewerOnly',
	'twoAccounts',
	'buildUpdate',
	'buildStuck',
	'logoutRejected',
	'githubSignIn'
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
	signedOut: 'Signed out with local sign-in offered',
	reviewerOnly: 'Reviewer without the annotator role',
	twoAccounts: 'Each local sign-in alternates between two accounts',
	buildUpdate: 'A new server build appears while a confirmation is saving',
	buildStuck: 'The server keeps reporting a newer build after a reload',
	logoutRejected: 'Sign-out is rejected by request verification',
	githubSignIn: 'Signed out; GitHub sign-in returns at once, signed in'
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

interface ScenarioAccount {
	userId: string;
	displayName: string;
	canCreateDatasets: boolean;
	datasets: DatasetSummary[];
}

const annotator: ScenarioAccount = {
	userId: 'scenario-annotator',
	displayName: 'Scenario annotator',
	canCreateDatasets: false,
	datasets: [
		{ datasetId: 'ds', name: 'Pitch frames', roles: ['annotator'], totalImages: 240 },
		{ datasetId: 'archive', name: 'Archive 2025', roles: ['adjudicator'], totalImages: 1_204 }
	]
};

const reviewer: ScenarioAccount = {
	userId: 'scenario-reviewer',
	displayName: 'Scenario reviewer',
	canCreateDatasets: false,
	datasets: [{ datasetId: 'ds', name: 'Pitch frames', roles: ['reviewer'], totalImages: 240 }]
};

const administrator: ScenarioAccount = {
	userId: 'scenario-admin',
	displayName: 'Scenario admin',
	canCreateDatasets: true,
	datasets: [
		{
			datasetId: 'robots',
			name: 'Robot boxes',
			roles: ['annotator', 'reviewer', 'data_admin'],
			totalImages: 96
		}
	]
};

function sessionInfo(account: ScenarioAccount): SessionInfo {
	return {
		account: {
			userId: account.userId,
			displayName: account.displayName,
			githubLogin: null,
			githubUserId: null,
			createdAt: '2026-01-01T00:00:00Z',
			updatedAt: '2026-01-01T00:00:00Z'
		},
		canCreateDatasets: account.canCreateDatasets,
		prelabelAvailable: false,
		csrfToken: scenarioCsrfToken
	};
}

/**
 * Scenario server state that every tab of the browser shares, as a real
 * server's would: signing out in one tab is seen by the others. It lives in
 * localStorage in the browser and in memory elsewhere.
 */
class SharedState<T> {
	#memory: T;
	constructor(
		readonly key: string,
		initial: T
	) {
		this.#memory = initial;
		try {
			const stored = localStorage.getItem(key);
			if (stored === null) localStorage.setItem(key, JSON.stringify(initial));
		} catch {
			// Outside a browser: memory only.
		}
	}
	get(): T {
		try {
			const stored = localStorage.getItem(this.key);
			if (stored !== null) return JSON.parse(stored) as T;
		} catch {
			// Memory only.
		}
		return this.#memory;
	}
	set(value: T): void {
		this.#memory = value;
		try {
			localStorage.setItem(this.key, JSON.stringify(value));
		} catch {
			// Memory only.
		}
	}
}

const unauthenticated: ErrorEnvelope = {
	code: 'unauthenticated',
	message: 'Login required',
	fieldErrors: [],
	requestId: 'scenario-unauthenticated'
};

/** A development build: the scenario server never asks the client to reload. */
const developmentBuild: BuildIdentity = { releaseTag: null, sourceCommit: null };
/** The build the Playwright scenario server is started with (`LABELLO_RELEASE_TAG`). */
export const scenarioClientBuild: BuildIdentity = {
	releaseTag: 'scenario-web',
	sourceCommit: null
};
export const scenarioNextBuild: BuildIdentity = { releaseTag: 'scenario-next', sourceCommit: null };

/** Open event streams in this tab, so a handler can push to them. */
type StreamClient = { send(payload: { id?: string; data: string }): void };

class ScenarioEvents {
	#clients = new Set<StreamClient>();
	#sequence = 0;
	readonly incarnation = 'scenario-incarnation';

	handler(): HttpHandler {
		return sse(api('/events'), ({ client, request }) => {
			const stream = client as unknown as StreamClient;
			this.#clients.add(stream);
			request.signal.addEventListener('abort', () => this.#clients.delete(stream));
			// Every connection starts with a resync (docs/api.md, Session change stream).
			this.#sequence = 0;
			this.#send(stream, { type: 'resync' });
		});
	}

	broadcast(event: SessionEvent): void {
		for (const client of this.#clients) this.#send(client, event);
	}

	#send(client: StreamClient, event: SessionEvent): void {
		this.#sequence += 1;
		try {
			client.send({ id: `${this.incarnation}:${this.#sequence}`, data: JSON.stringify(event) });
		} catch {
			this.#clients.delete(client);
		}
	}
}

/**
 * Set in one tab's session storage to make that tab's `GET /me` fail as an
 * unreachable server would, while other tabs read it normally.
 */
export const unreachableSessionKey = 'labello.dev.unreachableSession';

function sessionUnreachableHere(): boolean {
	try {
		return sessionStorage.getItem(unreachableSessionKey) !== null;
	} catch {
		return false;
	}
}

/**
 * Set `labello.dev.hold.<name>` in one tab's session storage to hold that
 * tab's `me`, `logout`, `login` (local sign-in) or `confirm` requests until
 * it is removed. Each answers as of when the request arrived: a held `/me`
 * with the session it read then, and a held sign-out or sign-in has already
 * changed the session, as a server that committed it but answered late.
 */
export const holdKey = (name: 'me' | 'logout' | 'login' | 'confirm') => `labello.dev.hold.${name}`;

async function heldHere(name: Parameters<typeof holdKey>[0]): Promise<void> {
	const held = () => {
		try {
			return sessionStorage.getItem(holdKey(name)) !== null;
		} catch {
			return false;
		}
	};
	while (held()) await delay(50);
}

interface SessionOptions {
	signedInAtStart?: boolean;
	/** Reject every logout as the server rejects a request with a stale CSRF token. */
	rejectLogout?: boolean;
	/** Advertise GitHub sign-in and complete it at once, as the callback would. */
	githubOauth?: boolean;
	accounts?: ScenarioAccount[];
	build?: () => BuildIdentity;
	scenario: ScenarioName;
}

/**
 * `/me`, sign-in, sign-out, the dataset list, build identity and the event
 * stream. Local sign-in cycles through `accounts`, so a scenario can switch
 * accounts by signing out and in again.
 */
function sessionHandlers(options: SessionOptions, events = new ScenarioEvents()): HttpHandler[] {
	const accounts = options.accounts ?? [annotator];
	const state = new SharedState<{ signedIn: number | null; logins: number }>(
		`labello.dev.scenarioSession.${options.scenario}`,
		{ signedIn: options.signedInAtStart === false ? null : 0, logins: 0 }
	);
	const current = () => {
		const index = state.get().signedIn;
		return index === null ? undefined : accounts[index % accounts.length];
	};
	return [
		http.get(api('/me'), async () => {
			if (sessionUnreachableHere()) return HttpResponse.error();
			const account = current();
			await heldHere('me');
			return account
				? HttpResponse.json(sessionInfo(account), { headers: { 'cache-control': 'no-store' } })
				: envelope(401, unauthenticated);
		}),
		http.get(api('/auth/options'), () =>
			HttpResponse.json({ githubOauth: options.githubOauth ?? false, localAdminLogin: true })
		),
		...(options.githubOauth
			? [
					// The whole OAuth round trip: sign in, then land on `returnTo`.
					http.get(api('/auth/github/login'), ({ request }) => {
						const { logins } = state.get();
						state.set({ signedIn: logins, logins: logins + 1 });
						const returnTo = new URL(request.url).searchParams.get('returnTo') ?? '/';
						return new HttpResponse(null, { status: 302, headers: { location: returnTo } });
					})
				]
			: []),
		http.post(api('/auth/local-admin'), async () => {
			const { logins } = state.get();
			state.set({ signedIn: logins, logins: logins + 1 });
			const signedIn = sessionInfo(current()!);
			await heldHere('login');
			return HttpResponse.json(signedIn, { headers: { 'cache-control': 'no-store' } });
		}),
		http.post(api('/logout'), async ({ request }) => {
			const rejected =
				current() &&
				(options.rejectLogout || request.headers.get('x-csrf-token') !== scenarioCsrfToken);
			if (!rejected) state.set({ ...state.get(), signedIn: null });
			await heldHere('logout');
			return rejected ? envelope(401, csrfRejected) : new HttpResponse(null, { status: 204 });
		}),
		http.get(api('/datasets'), async () => {
			const account = current();
			if (!account) return envelope(401, unauthenticated);
			// Slow enough that a cached list from another account would show first.
			await delay(150);
			return HttpResponse.json(account.datasets);
		}),
		http.get(api('/build-information'), () =>
			HttpResponse.json(options.build?.() ?? developmentBuild, {
				headers: { 'cache-control': 'no-store' }
			})
		),
		// Node has no EventSource; unit tests that need events drive the stream directly.
		...(typeof EventSource === 'undefined' ? [] : [events.handler()])
	];
}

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

type ConfirmPolicy = (
	command: ConfirmBoxObject,
	attempt: number
) => Response | 'commit' | Promise<Response | 'commit'>;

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
			await heldHere('confirm');
			confirmAttempts += 1;
			const policy = (await options.confirm?.(command, confirmAttempts)) ?? 'commit';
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
	const session = (options: Omit<SessionOptions, 'scenario'> = {}, events?: ScenarioEvents) =>
		sessionHandlers({ ...options, scenario: name }, events);
	switch (name) {
		case 'claimed':
			return [...session(), ...oneObjectQueue()];
		case 'empty':
			return [...session(), ...acquireOnly(() => HttpResponse.json(recorded.empty))];
		case 'blocked':
			return [...session(), ...acquireOnly(() => HttpResponse.json(recorded.blocked))];
		case 'retryLater':
			return [...session(), ...acquireOnly(() => HttpResponse.json(recorded.retryLater))];
		case 'conflict':
			// Another tab displayed the object again, so the first revision is stale.
			return [
				...session(),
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
			return [...session(), ...oneObjectQueue({ loseFirstResponse: true })];
		case 'errorEnvelope':
			return [...session(), ...acquireOnly(() => envelope(403, recorded.errorEnvelope))];
		case 'signedOut':
			return [...session({ signedInAtStart: false }), ...oneObjectQueue()];
		case 'reviewerOnly':
			return [...session({ accounts: [reviewer] }), ...oneObjectQueue()];
		case 'twoAccounts':
			return [
				...session({ signedInAtStart: false, accounts: [annotator, administrator] }),
				...oneObjectQueue()
			];
		case 'buildUpdate': {
			// The release lands while a confirmation is still on its way: the
			// stream's resync makes the tab read the new build, and the reload
			// must wait until the confirmation is answered.
			const events = new ScenarioEvents();
			let released = false;
			return [
				...session({ build: () => (released ? scenarioNextBuild : scenarioClientBuild) }, events),
				...oneObjectQueue({
					confirm: async (): Promise<'commit'> => {
						released = true;
						events.broadcast({ type: 'resync' });
						await delay(1_500);
						return 'commit';
					}
				})
			];
		}
		case 'buildStuck':
			return [...session({ build: () => scenarioNextBuild }), ...oneObjectQueue()];
		case 'logoutRejected':
			return [...session({ rejectLogout: true }), ...oneObjectQueue()];
		case 'githubSignIn':
			return [...session({ signedInAtStart: false, githubOauth: true }), ...oneObjectQueue()];
	}
}

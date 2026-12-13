import { delay, http, HttpResponse, sse, type HttpHandler } from 'msw';
import { recordedCapabilities } from '#lib/api/contract.js';
import type {
	AcquireWorkspaceItem,
	AnnotationCommand,
	BoxGeometry,
	BuildIdentity,
	DatasetSummary,
	ErrorEnvelope,
	SessionEvent,
	SessionInfo,
	WorkspaceDeparture,
	WorkspaceItem,
	WorkspaceOutcome,
	WorkspaceTarget
} from '#lib/api/contract.js';
import { syntheticFetch } from './canvas/synthetic.js';
import { DataWorld, type WorldOptions } from './data-world.js';
import { recorded, recordedWork } from './fixtures.js';
import {
	administrationControls,
	administrationHandlers,
	type AdministrationControls
} from './administration.js';
import { workbenchDataset, workbenchHandlers, type WorkbenchControls } from './workbench.js';
import { DeliveryWorld } from './delivery-world.js';
import { ImportWorld } from './import-world.js';
import { statsHandlers } from './stats-world.js';

/**
 * Named scenarios for development, component tests and the Playwright
 * scenario journeys. Each one runs a small model of the tab-scoped work
 * routes (`/workspaces`, `/work/*`) seeded from the responses the real server
 * recorded in `crates/labello-contract/fixtures`: one writing workspace per
 * assignment, lease generations, revisions that change with every display
 * and commit, and operation IDs that return their original answer.
 */
export const scenarioNames = [
	'claimed',
	'empty',
	'blocked',
	'retryLater',
	'conflict',
	'duplicateReceipt',
	'lostSave',
	'otherTab',
	'errorEnvelope',
	'signedOut',
	'reviewerOnly',
	'twoAccounts',
	'buildUpdate',
	'buildStuck',
	'logoutRejected',
	'githubSignIn',
	'workbench',
	'dataAdmin',
	'inspectStale',
	'inspectUnknown',
	'statsBuilding',
	'statsUnsupported',
	'importConflicts',
	'importChanged',
	'importStalled',
	'exportStale',
	'exportChanged',
	'exportQuota',
	'predictionsStale'
] as const;

export type ScenarioName = (typeof scenarioNames)[number];

export const scenarioDescriptions: Record<ScenarioName, string> = {
	claimed: 'One object to confirm, then nothing left',
	empty: 'No objects need confirming',
	blocked: 'Workflow paused for balance',
	retryLater: 'Objects still being prepared',
	conflict: 'Object changed before confirming',
	duplicateReceipt: 'Confirmation lost, retry gets the same receipt',
	lostSave: 'First draft save lost, retry gets the same receipt',
	otherTab: 'Object open in another tab, take over to edit',
	errorEnvelope: 'No annotator role in the dataset',
	signedOut: 'Signed out with local sign-in offered',
	reviewerOnly: 'Reviewer without the annotator role',
	twoAccounts: 'Each local sign-in alternates between two accounts',
	buildUpdate: 'A new server build appears while a confirmation is saving',
	buildStuck: 'The server keeps reporting a newer build after a reload',
	logoutRejected: 'Sign-out is rejected by request verification',
	githubSignIn: 'Signed out; GitHub sign-in returns at once, signed in',
	workbench: 'Box, pose, prediction, review and conversion work on one dataset',
	dataAdmin: 'Data admin of Robot boxes, a server administrator',
	inspectStale: 'Data admin; the first return to review finds the image changed',
	inspectUnknown: 'Data admin; the first return to review is saved but its answer is lost',
	statsBuilding: 'Data admin; image counts are still updating, then the dataset grows',
	statsUnsupported: 'Data admin; scores use a scoring version the server can’t read',
	importConflicts:
		'Server admin; another tab moves each import and schema copy on once, with the same outcome',
	importChanged: 'Server admin; the import changes between its check and Import',
	importStalled: 'Server admin; the server accepts no bytes of an upload',
	exportStale: 'Data admin; the dataset moves on once before Export, with the same outcome',
	exportChanged: 'Data admin; an image is reopened between the preview and Export',
	exportQuota: 'Data admin; the export would exceed the server’s archive size limit',
	predictionsStale: 'Data admin; the dataset moves on once before Generate, with the same estimate'
};

export function isScenarioName(value: unknown): value is ScenarioName {
	return typeof value === 'string' && (scenarioNames as readonly string[]).includes(value);
}

/** A stand-in CSRF value. Scenarios never see real sessions or credentials. */
export const scenarioCsrfToken = 'scenario-csrf-placeholder';

export const scenarioSelection = {
	datasetId: 'ds',
	taskId: recordedWork.claimed.item.taskId
} as const;

/**
 * Network conditions a test can change while a scenario runs. In the
 * browser, scenario mode exposes them as `window.labelloScenario`
 * (development builds only).
 */
export interface ScenarioControls {
	/** Ask connected tabs to recheck their current views. */
	resync(): void;
	/** Every work request fails as a lost connection would. */
	offline: boolean;
	/** Extra latency before each work answer, in milliseconds. */
	delayMs: number;
	/**
	 * Commit draft saves on arrival but hold their answers until
	 * `releaseSaves()`: a late acknowledgement.
	 */
	holdSaves: boolean;
	/**
	 * Every `/work/command` fails as a lost connection would, while the other
	 * work routes (display, leave) still answer.
	 */
	commandsOffline: boolean;
	releaseSaves(): void;
	/** Draft saves the server committed so far. */
	committedSaves(): number;
	/** The workbench scenario's server: its commands and preferences. */
	workbench: WorkbenchControls;
	/** The workbench scenario's admin sections. */
	administration: AdministrationControls;
}

const api = (path: string) => `*/api${path}`;

interface ScenarioAccount {
	userId: string;
	displayName: string;
	canCreateDatasets: boolean;
	/** The server has a prediction service. */
	prelabelAvailable?: boolean;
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
	prelabelAvailable: true,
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
		prelabelAvailable: account.prelabelAvailable ?? false,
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
function sessionHandlers(options: SessionOptions, events: ScenarioEvents): HttpHandler[] {
	const accounts = options.accounts ?? [annotator];
	const state = new SharedState<{ signedIn: number | null; logins: number }>(
		`labello.dev.scenarioSession.${options.scenario}`,
		{ signedIn: options.signedInAtStart === false ? null : 0, logins: 0 }
	);
	const preferences = new SharedState<Record<string, object>>(
		`labello.dev.scenarioPreferences.${options.scenario}`,
		{}
	);
	const current = () => {
		const index = state.get().signedIn;
		return index === null ? undefined : accounts[index % accounts.length];
	};
	return [
		http.get(api('/presence'), () => {
			const account = current();
			if (!account) return envelope(401, unauthenticated);
			return HttpResponse.json({
				users: [
					{
						userId: account.userId,
						datasets: account.datasets.map(({ datasetId, name }) => ({ datasetId, name }))
					}
				]
			});
		}),
		http.get(api('/datasets/:datasetId/stats/me'), ({ params }) => {
			const account = current();
			if (!account) return envelope(401, unauthenticated);
			if (!account.datasets.some((d) => d.datasetId === params.datasetId))
				return new HttpResponse(null, { status: 403 });
			const now = new Date(),
				serverDay = now.toISOString().slice(0, 10);
			const start = serverDay + 'T00:00:00Z';
			return HttpResponse.json({
				datasetId: params.datasetId,
				userId: account.userId,
				serverDay,
				sampledAt: now.toISOString(),
				window: { start, end: new Date(Date.parse(start) + 86400000).toISOString() },
				counts: { annotationTasksSubmitted: 1, finalTaskReviews: 2 },
				streakDays: 3,
				confirmedAnnotationItems: 21,
				confirmedReviewItems: 4,
				annotationGoal: 20,
				reviewGoal: 30,
				scoringStatus: 'supported'
			});
		}),
		http.get(api('/keybindings'), () => {
			const account = current();
			if (!account) return envelope(401, unauthenticated);
			return HttpResponse.json(
				preferences.get()[account.userId] ?? {
					schemaVersion: 1,
					userId: account.userId,
					bindings: {},
					panDragModifier: 'control',
					continueWithOtherWorkflows: false
				}
			);
		}),
		http.put(api('/keybindings'), async ({ request }) => {
			const account = current();
			if (!account) return envelope(401, unauthenticated);
			const saved = (await request.json()) as object;
			preferences.set({ ...preferences.get(), [account.userId]: saved });
			return HttpResponse.json(saved);
		}),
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

// Mirrors the server's response to an unsafe request without a valid CSRF token.
const csrfRejected: ErrorEnvelope = {
	code: 'csrfFailure',
	message: 'Request verification failed',
	fieldErrors: [],
	requestId: 'scenario-csrf'
};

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

/** The recorded claim's dataset as members read it: one box workflow. */
const recordedSchema = {
	datasetId: 'ds',
	name: 'Pitch frames',
	labelClasses: [{ classId: 'pixel', name: 'Pixel', color: '#7ccbff', description: null }],
	tasks: [
		{
			taskId: recordedWork.claimed.item.taskId,
			name: 'Pixel boxes',
			annotationType: 'bounding_box',
			classIds: ['pixel'],
			instructions: { title: 'Pixel boxes', exampleText: '', exampleImages: [] },
			skeleton: null,
			review: { workflow: 'none', allowReviewerCorrections: true },
			prelabelConfigIds: [],
			enabled: true
		}
	]
};

/** Reads every work route makes besides its item: schema, kinds, progress, queue choices. */
function readHandlers(): HttpHandler[] {
	return [
		http.get(api('/datasets/ds'), () => HttpResponse.json(recordedSchema)),
		http.get(api('/capabilities'), () => HttpResponse.json(recordedCapabilities)),
		http.get(api('/datasets/:datasetId/images/:imageId/reasons'), () => HttpResponse.json([])),
		// Every pass is open: scenarios exercise the work route, not the picker's closing.
		http.get(api('/datasets/:datasetId/work-availability'), () =>
			HttpResponse.json({
				passes: recordedSchema.tasks.flatMap((task) =>
					(['objects', 'overview'] as const).map((pass) => ({
						taskId: task.taskId,
						pass,
						available: true,
						history: false
					}))
				)
			})
		),
		http.post(api('/work/queue-choices'), () =>
			HttpResponse.json({
				workflows: [],
				suggestedTaskId: null,
				suggestedPass: null,
				exhausted: false,
				continueWithOtherWorkflows: false
			})
		)
	];
}

interface ServerOptions {
	/** Answer acquisitions with this outcome instead of the object. */
	acquire?: () => Response;
	/** Another workspace holds the object when the scenario starts. */
	heldElsewhere?: boolean;
	/** Another tab displays the object right before the first confirmation. */
	renewBeforeFirstConfirm?: boolean;
	/** Commit the first confirmation but drop its answer. */
	loseFirstConfirm?: boolean;
	/** Commit the first draft save but drop its answer. */
	loseFirstSave?: boolean;
	/** Runs before a confirmation commits, such as a release landing meanwhile. */
	beforeConfirm?: () => Promise<void>;
}

interface Remembered {
	body: string;
	answer: unknown;
}

const hex = (value: number | bigint) => value.toString(16).padStart(32, '0');

/** One claimable object behind the tab-scoped work routes. */
function workServer(options: ServerOptions, controls: ScenarioControls): HttpHandler[] {
	const recordedItem = recordedWork.claimed.item;
	const annotation = recordedItem.editor?.annotations[0];
	if (!annotation || annotation.geometry.kind !== 'box') {
		throw new Error('The recorded claim has no box annotation');
	}
	const item = {
		/** The server replaces a legacy assignment on its first takeover. */
		assignmentId: recordedItem.assignmentId,
		sequence: 0,
		generation: 1n,
		holder: options.heldElsewhere ? 'another-tab' : (undefined as string | undefined),
		draft: null as BoxGeometry | null,
		done: false
	};
	let workspaces = 0;
	let replacements = 0;
	const departed = new Set<string>();
	const operations = new Map<string, Remembered>();
	let confirms = 0;
	let saves = 0;
	let releaseHeld: (() => void)[] = [];
	controls.releaseSaves = () => {
		const waiting = releaseHeld;
		releaseHeld = [];
		for (const release of waiting) release();
	};
	controls.committedSaves = () => saves;

	const revision = () => hex(item.sequence) + hex(item.generation);
	const projection = (writable: boolean): WorkspaceItem => ({
		...recordedItem,
		assignmentId: item.assignmentId,
		generation: item.generation.toString(),
		revision: revision(),
		writable,
		editor: recordedItem.editor && {
			...recordedItem.editor,
			draft: item.draft ? { kind: 'object', geometry: item.draft } : null,
			blocked: writable ? [] : ['ownedByAnotherWorkspace']
		}
	});
	const conflict = () => envelope(409, recorded.conflict);
	const holds = (target: WorkspaceTarget) =>
		!item.done &&
		target.item.assignmentId === item.assignmentId &&
		target.workspaceToken === item.holder &&
		target.generation === item.generation.toString();

	async function network(): Promise<Response | undefined> {
		if (controls.delayMs > 0) await new Promise((done) => setTimeout(done, controls.delayMs));
		return controls.offline ? HttpResponse.error() : undefined;
	}

	return [
		...imageHandlers(),
		...readHandlers(),
		http.post(api('/workspaces'), async () => {
			const lost = await network();
			if (lost) return lost;
			workspaces += 1;
			return HttpResponse.json({ workspaceToken: `scenario-workspace-${workspaces}` });
		}),
		http.post(api('/work/acquire'), async ({ request }) => {
			const { selection, prefetch } = (await request.json()) as AcquireWorkspaceItem;
			// One item: there is never another to reserve ahead.
			if (prefetch) return HttpResponse.json({ outcome: 'empty' } satisfies WorkspaceOutcome);
			const lost = await network();
			if (lost) return lost;
			if (departed.has(selection.workspaceToken)) return conflict();
			if (options.acquire) return options.acquire();
			if (item.done) return HttpResponse.json({ outcome: 'empty' } satisfies WorkspaceOutcome);
			item.holder ??= selection.workspaceToken;
			const writable = item.holder === selection.workspaceToken;
			return HttpResponse.json({
				outcome: 'claimed',
				item: projection(writable)
			} satisfies WorkspaceOutcome);
		}),
		http.post(api('/work/display'), async ({ request }) => {
			const lost = await network();
			if (lost) return lost;
			const target = (await request.json()) as WorkspaceTarget;
			if (!holds(target)) return conflict();
			// Displaying renews the lease, which changes the revision.
			item.sequence += 1;
			return HttpResponse.json(projection(true));
		}),
		http.post(api('/work/takeover'), async ({ request }) => {
			const lost = await network();
			if (lost) return lost;
			const target = (await request.json()) as WorkspaceTarget;
			if (
				item.done ||
				target.item.assignmentId !== item.assignmentId ||
				target.generation !== item.generation.toString()
			) {
				return conflict();
			}
			if (item.assignmentId.startsWith('tab_')) {
				item.generation += 1n;
			} else {
				// Like the server: a legacy assignment moves to a fenced replacement at generation 2.
				replacements += 1;
				item.assignmentId = `tab_scenario-${replacements}`;
				item.generation = 2n;
			}
			item.holder = target.workspaceToken;
			item.sequence += 1;
			return HttpResponse.json({
				assignmentId: item.assignmentId,
				generation: item.generation.toString()
			});
		}),
		http.post(api('/work/command'), async ({ request }) => {
			if (request.headers.get('x-csrf-token') !== scenarioCsrfToken) {
				return envelope(401, csrfRejected);
			}
			const lost = await network();
			if (lost) return lost;
			if (controls.commandsOffline) return HttpResponse.error();
			const text = await request.text();
			const command = JSON.parse(text) as AnnotationCommand;
			const remembered = operations.get(command.operationId);
			if (remembered) {
				// Identical retries return the original answer; anything else conflicts.
				if (remembered.body !== text) return conflict();
				const answer = remembered.answer as { outcome: string };
				return HttpResponse.json(
					answer.outcome === 'confirmed' ? { ...answer, next: { outcome: 'retryLater' } } : answer
				);
			}
			const { intent } = command;
			if (intent.kind === 'confirm' || intent.kind === 'confirmSuggestion') {
				confirms += 1;
				if (options.renewBeforeFirstConfirm && confirms === 1) item.sequence += 1;
			}
			if (!holds(command.target) || command.expectedRevision !== revision()) return conflict();
			const receipt = {
				operationId: command.operationId,
				eventId: `${recordedWork.receipt.eventId}-${operations.size + 1}`
			};
			if (intent.kind === 'saveDraft') {
				if (intent.draft.kind !== 'object' || intent.draft.geometry.kind !== 'box') {
					return conflict();
				}
				item.draft = intent.draft.geometry;
				item.sequence += 1;
				saves += 1;
				const answer = { outcome: 'committed', receipt };
				operations.set(command.operationId, { body: text, answer });
				if (options.loseFirstSave && saves === 1) return HttpResponse.error();
				if (controls.holdSaves) await new Promise<void>((done) => releaseHeld.push(done));
				return HttpResponse.json(answer);
			}
			if (intent.kind === 'confirm' || intent.kind === 'confirmSuggestion') {
				await heldHere('confirm');
				await options.beforeConfirm?.();
				item.done = true;
				item.holder = undefined;
				item.sequence += 1;
				const answer = { outcome: 'confirmed', receipt, next: { outcome: 'empty' } };
				operations.set(command.operationId, { body: text, answer });
				if (options.loseFirstConfirm && confirms === 1) return HttpResponse.error();
				return HttpResponse.json(answer);
			}
			return conflict();
		}),
		http.post(api('/work/leave'), async ({ request }) => {
			const lost = await network();
			if (lost) return lost;
			const departure = (await request.json()) as WorkspaceDeparture;
			if (item.holder === departure.workspaceToken) item.holder = undefined;
			departed.add(departure.workspaceToken);
			return HttpResponse.json(null);
		}),
		http.post(api('/work/release'), async ({ request }) => {
			const lost = await network();
			if (lost) return lost;
			const target = (await request.json()) as WorkspaceTarget;
			if (!holds(target)) return conflict();
			item.holder = undefined;
			return HttpResponse.json(null);
		})
	];
}

export function createScenarioControls(): ScenarioControls {
	return {
		resync: () => {},
		offline: false,
		delayMs: 0,
		holdSaves: false,
		commandsOffline: false,
		releaseSaves: () => {},
		committedSaves: () => 0,
		workbench: { commands: () => [], continueWithOtherWorkflows: false, reset: () => {} },
		administration: administrationControls()
	};
}

const worldDatasets: WorldOptions['datasets'] = [
	{ datasetId: 'ds', name: 'Pitch frames', images: 240 },
	{ datasetId: 'archive', name: 'Archive 2025', images: 1_204 },
	{ datasetId: 'robots', name: 'Robot boxes', images: 96 }
];

/** Dataset content for the feature screens: the same world behind every scenario. */
function dataHandlers(name: ScenarioName, controls: ScenarioControls): HttpHandler[] {
	return new DataWorld({
		datasets: worldDatasets,
		staleFirstReturn: name === 'inspectStale',
		loseFirstReturn: name === 'inspectUnknown'
	})
		.handlers()
		.concat(
			statsHandlers({
				datasets: worldDatasets,
				progressBuilding: name === 'statsBuilding',
				unsupportedScoring: name === 'statsUnsupported'
			})
		)
		.concat(
			new DeliveryWorld({
				otherJobs: () => controls.administration.jobs(),
				datasets: worldDatasets,
				creator: administrator.userId,
				staleOnce: name === 'exportStale',
				changedOnce: name === 'exportChanged',
				overQuota: name === 'exportQuota',
				predictionStaleOnce: name === 'predictionsStale'
			}).handlers()
		)
		.concat(
			new ImportWorld({
				datasets: worldDatasets,
				creator: administrator.userId,
				conflictOnce: name === 'importConflicts',
				staleCommitOnce: name === 'importConflicts',
				staleCopyOnce: name === 'importConflicts',
				changedOnCommit: name === 'importChanged',
				stallUpload: name === 'importStalled',
				chunkDelayMs: 150
			}).handlers()
		);
}

export function scenarioHandlers(
	name: ScenarioName,
	controls: ScenarioControls = createScenarioControls()
): HttpHandler[] {
	const administration = administrationHandlers(workbenchDataset, controls.administration);
	const data = dataHandlers(name, controls);
	// The workbench edits its own configuration; elsewhere the data screens' one answers first.
	return [
		...baseHandlers(name, controls),
		...(name === 'workbench' ? [...administration, ...data] : [...data, ...administration]),
		// In a synthetic session even an unmodelled write must stay off the live proxy.
		http.all(/^https?:\/\/[^/]+\/api(?:\/|$)/, () => new HttpResponse(null, { status: 501 }))
	];
}

function baseHandlers(name: ScenarioName, controls: ScenarioControls): HttpHandler[] {
	const events = new ScenarioEvents();
	controls.resync = () => events.broadcast({ type: 'resync' });
	const session = (options: Omit<SessionOptions, 'scenario'> = {}) =>
		sessionHandlers({ ...options, scenario: name }, events);
	const server = (options: ServerOptions = {}) => workServer(options, controls);
	switch (name) {
		case 'claimed':
			return [...session(), ...server()];
		case 'empty':
			return [...session(), ...server({ acquire: () => HttpResponse.json(recorded.empty) })];
		case 'blocked':
			return [...session(), ...server({ acquire: () => HttpResponse.json(recorded.blocked) })];
		case 'retryLater':
			return [...session(), ...server({ acquire: () => HttpResponse.json(recorded.retryLater) })];
		case 'conflict':
			return [...session(), ...server({ renewBeforeFirstConfirm: true })];
		case 'duplicateReceipt':
			return [...session(), ...server({ loseFirstConfirm: true })];
		case 'lostSave':
			return [...session(), ...server({ loseFirstSave: true })];
		case 'otherTab':
			return [...session(), ...server({ heldElsewhere: true })];
		case 'errorEnvelope':
			return [...session(), ...server({ acquire: () => envelope(403, recorded.errorEnvelope) })];
		case 'signedOut':
			return [...session({ signedInAtStart: false }), ...server()];
		case 'reviewerOnly':
			return [...session({ accounts: [reviewer] }), ...server()];
		case 'twoAccounts':
			return [
				...session({ signedInAtStart: false, accounts: [annotator, administrator] }),
				...server()
			];
		case 'buildUpdate': {
			// The release lands while a confirmation is still on its way: the
			// stream's resync makes the tab read the new build, and the reload
			// must wait until the confirmation is answered.
			let released = false;
			return [
				...session({ build: () => (released ? scenarioNextBuild : scenarioClientBuild) }),
				...server({
					beforeConfirm: async () => {
						released = true;
						events.broadcast({ type: 'resync' });
						await delay(1_500);
					}
				})
			];
		}
		case 'buildStuck':
			return [...session({ build: () => scenarioNextBuild }), ...server()];
		case 'logoutRejected':
			return [...session({ rejectLogout: true }), ...server()];
		case 'githubSignIn':
			return [...session({ signedInAtStart: false, githubOauth: true }), ...server()];
		case 'workbench':
			return [
				...session({ accounts: [administrator] }),
				...imageHandlers(),
				...workbenchHandlers(controls.workbench),
				...readHandlers()
			];
		case 'dataAdmin':
		case 'inspectStale':
		case 'inspectUnknown':
		case 'statsBuilding':
		case 'statsUnsupported':
		case 'importConflicts':
		case 'importChanged':
		case 'importStalled':
		case 'exportStale':
		case 'exportChanged':
		case 'exportQuota':
		case 'predictionsStale':
			return [...session({ accounts: [administrator] }), ...server()];
	}
}

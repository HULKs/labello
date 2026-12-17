import { SvelteMap } from 'svelte/reactivity';
import type { ApiFailure, ApiResult, LabelloApi } from '#lib/api/client.js';
import { outcomeUnknown, refusedAgain } from '#lib/api/errors.js';
import type {
	AnnotationBlockReason,
	AnnotationCommand,
	AnnotationIntent,
	ClaimBlockReason,
	EditorChange,
	ErrorEnvelope,
	ExclusionCategory,
	QueueChoices,
	PreviousReview,
	WorkKind,
	WorkPass,
	WorkspaceDeparture,
	WorkspaceItem,
	WorkspaceOutcome,
	WorkspaceTarget
} from '#lib/api/contract.js';
import {
	compareGenerations,
	draftKey,
	draftSchema,
	objectKeyBounds,
	payloadContent,
	payloadFor,
	type DraftRecord,
	type DiscoveryAttempt,
	type RecoverableDraft
} from '#lib/drafts/record.js';
import {
	interruptedRemoval,
	rememberRemoval,
	type DeviceRevision,
	type Removal
} from '#lib/drafts/removals.js';
import { indexedDbDraftStore, type DraftSlot, type DraftStore } from '#lib/drafts/store.js';
import { work as copy, type DecidedAs } from '#lib/strings/en.js';
import {
	baselineOf,
	baseFingerprint,
	editSource,
	cloneContent,
	isGeometry,
	itemContent,
	objectOf,
	onto,
	sameContent,
	type WorkContent
} from './content.js';
import { offersConversionAction, pendingCompanions } from './display-context.js';
import { discoveryCommand, rapidDiscovery, rememberedPlacement } from './discoveries.js';
import type { ConversionAction } from './display-context.js';
import { guardCleared, type BarrierState, type GuardResult } from './session-guard.js';

export type { WorkContent } from './content.js';

/**
 * The workflow a route shows: one task's pass for one role. `kind` defaults
 * to annotation and `variant` to the Objects pass, the box slice's workflow.
 */
export interface WorkflowSelection {
	datasetId: string;
	taskId: string;
	kind?: WorkKind;
	variant?: WorkPass;
}

export function kindOf(selection: WorkflowSelection): WorkKind {
	return selection.kind ?? 'annotation';
}

export function passOf(selection: WorkflowSelection): WorkPass {
	return selection.variant ?? 'objects';
}

/**
 * A decision on the displayed item. `confirm` is the primary decision of
 * every pass and role (Confirm & next, Submit & next, Confirm no objects,
 * Approve, Submit correction, Save object); the intent follows from the
 * item and the draft. The others are the decision bar's secondary commands.
 */
export type Decision =
	| ConversionAction
	| { kind: 'deleteCompanionBox'; annotationId: string; expectedVersion: number }
	| { kind: 'saveDiscovery'; localId: string; next?: string }
	| { kind: 'confirm' }
	| { kind: 'skip' }
	| { kind: 'previous' }
	| { kind: 'forward' }
	/** Exclude a conversion guide with an audited reason. Terminal. */
	| { kind: 'exclude'; reason: ExclusionCategory; note: string | null }
	/** Agree that a predicted object is not there. */
	| { kind: 'deleteSuggestion' };

/** The object a decision is about, as the user saw it. */
export interface ItemIdentity {
	selection: WorkflowSelection;
	imageId: string;
	assignmentId: string;
}

/** An object as it is drawn on screen, which is what a decision acknowledges. */
export interface DisplayedItem extends ItemIdentity {
	/** `baselineOf` the projection that was drawn. */
	baseline: string;
}

export type Confirmation =
	| { kind: 'idle' }
	| { kind: 'sending'; operationId: string; decision?: Decision['kind'] }
	/** The item is no longer what the user decided about: nothing was recorded. */
	| { kind: 'conflict'; envelope?: ErrorEnvelope }
	/**
	 * The outcome is unknown. Nothing else may be decided until `retryDecision`
	 * has resent exactly this command, with its operation ID, and got an answer.
	 */
	| { kind: 'unreachable'; operationId: string; decided: DecidedAs }
	/** Moving past the item would have lost edits the server does not have: it stays. */
	| { kind: 'unsaved' }
	| { kind: 'discoveryNotSent' }
	| { kind: 'refreshDiscovery' }
	| { kind: 'blocked'; reason: AnnotationBlockReason }
	| { kind: 'failed'; failure: ApiFailure };

export type Takeover =
	| { kind: 'idle' }
	| { kind: 'sending' }
	/** Another tab took the item first, or its lease moved on. */
	| { kind: 'lost' }
	| { kind: 'failed'; failure: ApiFailure };

export type WorkView =
	| { kind: 'idle' }
	| { kind: 'acquiring' }
	| { kind: 'claimed'; item: WorkspaceItem; displayed: boolean; confirmation: Confirmation }
	/** Another tab of this account holds the item. It is shown read-only with Take over. */
	| { kind: 'readOnly'; item: WorkspaceItem; takeover: Takeover }
	| { kind: 'empty' }
	| { kind: 'previousFailed'; message: string; retry?: PreviousReview }
	| { kind: 'blocked'; reason: ClaimBlockReason }
	| { kind: 'retryLater'; attempt: number }
	| { kind: 'failed'; failure: ApiFailure };

/**
 * Local draft protection for the displayed item (D12). Editing waits until
 * the device record has been read: a failed read is never silently ignored.
 */
export type Protection =
	/** Reading this item's device record. */
	| 'reading'
	/** Changes are saved on this device as they are made. */
	| 'ready'
	/** The device record could not be read. The user chooses Retry or to continue unprotected. */
	| 'readFailed'
	/** The user chose to continue without saving on this device. */
	| 'declined';

export interface DraftState {
	assignmentId: string;
	/** The committed content the confirmation's edit is relative to. */
	original: WorkContent;
	/** What the server holds: its draft, or the committed content. */
	server: WorkContent;
	/** What the user sees and edits. */
	local: WorkContent;
	/** Local edit generation; each edit increments it. */
	sequence: number;
	/** The highest generation committed on this device. */
	deviceSequence: number;
	/** The highest generation the server acknowledged. */
	serverSequence: number;
	protection: Protection;
	device: 'idle' | 'writing' | 'failed';
	serverStatus: 'idle' | 'saving' | 'unreachable' | 'failed';
	serverFailure?: ApiFailure | { kind: 'blocked'; reason: AnnotationBlockReason };
	/** The device record last committed, for conditional deletes. */
	deviceRevision?: string;
	/** Increments each time a device record was restored automatically. */
	restored: number;
	/** The content to return to when the user discards restored changes. */
	beforeRestore?: WorkContent;
	/**
	 * This work's device record, not restored automatically because the
	 * server content moved on since it was written. Awaits a choice.
	 */
	conflict?: WorkContent;
	/**
	 * The scan for this object's records under other leases (recovery):
	 * `scanning` and `failed` block confirming and make leaving ask, so an
	 * edit this device holds is never passed over undisclosed. `skipped`: the
	 * user chose to continue without the device's saved changes.
	 */
	recovery: 'scanning' | 'done' | 'failed' | 'skipped';
}

/**
 * Input the user still has to settle, kept on screen read-only until they
 * copy or discard it:
 * - `takeover`: input left without a confirmed save when another tab took
 *   over or a session check interrupted the visit. The page warns before
 *   unloading.
 * - `earlierSession`: a device record of the displayed object written under
 *   another lease (another tab, an earlier visit, a crash, or schema 1). It
 *   is never applied automatically; Discard deletes exactly that record.
 */
export interface StrandedInput {
	discoveryAttempt?: DiscoveryAttempt;
	/**
	 * A device revision keeps its ID across suspension, commit and recovery.
	 * Otherwise the ID includes a sequence number unique to the interruption.
	 */
	id: string;
	origin: 'takeover' | 'earlierSession';
	selection: WorkflowSelection;
	imageId: string;
	/** `objectIdentity` of the edited object. */
	object: string;
	/** The lease the input was made under, when known. */
	assignmentId?: string;
	generation?: string;
	/** The input: geometry in an Objects pass, changes otherwise. */
	geometry: WorkContent;
	/** The exact device revision, including a write still in flight at interruption. */
	device?: { key: string; revision: string };
	discard?: 'pending' | 'failed';
}

function deviceEntryId(record: { key: string; revision: string }): string {
	return `device:${record.key}:${record.revision}`;
}

/** Package 28's `BarrierState`: what a reload or sign-out would cost now. */
export type { BarrierState };

/** The save state the workspace shows, from the strongest true statement down. */
export type SaveState =
	'clean' | 'deviceSaving' | 'device' | 'server' | 'deviceFailed' | 'unprotected';

export function saveState(draft: DraftState | undefined): SaveState {
	if (!draft) return 'clean';
	if (draft.protection === 'declined' && draft.sequence > draft.serverSequence)
		return 'unprotected';
	if (draft.sequence === 0) return 'clean';
	if (draft.serverSequence >= draft.sequence) return 'server';
	if (draft.deviceSequence >= draft.sequence) return 'device';
	if (draft.device === 'failed') return 'deviceFailed';
	return 'deviceSaving';
}

export interface Scheduler {
	after(ms: number, run: () => void): () => void;
}

const realScheduler: Scheduler = {
	after(ms, run) {
		const handle = setTimeout(run, ms);
		return () => clearTimeout(handle);
	}
};

/** Delay before the next automatic check after `retryLater`. */
export function retryDelay(attempt: number): number {
	return Math.min(2_000 * 2 ** attempt, 30_000);
}

/** Pause after the last edit before it is sent to the server (CST-17). */
export const serverSaveDelay = 750;

/** How long a terminal outcome can wait for a workflow suggestion. */
export const boundaryWait = 300;

/** Assignments a prefetch may name as already held (the server's bound is higher). */
const reservedLimit = 200;

export function sameSelection(
	a: WorkflowSelection | undefined,
	b: WorkflowSelection | undefined
): boolean {
	return (
		!!a &&
		!!b &&
		a.datasetId === b.datasetId &&
		a.taskId === b.taskId &&
		kindOf(a) === kindOf(b) &&
		passOf(a) === passOf(b)
	);
}

/** Cross-tab notice that a lease moved. Carries identifiers only. */
interface LeaseNotice {
	type: 'leaseTaken';
	origin: string;
	userId: string;
	/** The assignment the taking tab now holds, which may replace the observed one. */
	assignmentId: string;
	generation: string;
	/** The assignment the other tab held before the takeover. */
	previousAssignmentId: string;
}

/** The device key identifies a lease. Its revision identifies just one write. */
type DraftNotice = DraftSlot['owner'] & {
	type: 'draftStored' | 'draftRemoved' | 'cleanupPending' | 'resumeRemoval';
	key: string;
	revision: string;
};

type WorkNotice = LeaseNotice | DraftNotice;

export interface LeaseChannel {
	post(notice: WorkNotice): void;
	listen(receive: (notice: WorkNotice) => void): void;
}

function browserChannel(): LeaseChannel | undefined {
	if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return undefined;
	const channel = new BroadcastChannel('labello-work-leases');
	return {
		post: (notice) => channel.postMessage(notice),
		listen: (receive) => {
			channel.onmessage = (event: MessageEvent<unknown>) => {
				const notice = event.data as Partial<WorkNotice> | null;
				if (typeof notice?.origin !== 'string' || typeof notice.userId !== 'string') return;
				if (
					notice.type === 'draftRemoved' ||
					notice.type === 'draftStored' ||
					notice.type === 'resumeRemoval' ||
					notice.type === 'cleanupPending'
				) {
					if (typeof notice.key === 'string' && typeof notice.revision === 'string')
						receive(notice as DraftNotice);
					return;
				}
				if (
					notice.type === 'leaseTaken' &&
					typeof notice.assignmentId === 'string' &&
					typeof notice.previousAssignmentId === 'string' &&
					typeof notice.generation === 'string' &&
					/^[0-9]{1,20}$/.test(notice.generation)
				) {
					receive(notice as LeaseNotice);
				}
			};
		}
	};
}

export interface WorkCoordinatorOptions {
	scheduler?: Scheduler;
	operationId?: () => string;
	/** The device draft store. Opened on first use. */
	drafts?: () => DraftStore;
	/** The server origin drafts are namespaced by. */
	origin?: string;
	channel?: () => LeaseChannel | undefined;
	now?: () => number;
}

/** The writable item on screen: its lease target and latest revision. */
interface Current {
	session: number;
	/** Bound when the item opens, even if a different account is active when a receipt arrives. */
	slot?: DraftSlot;
	writing?: { sequence: number; revision: string };
	/** Device changes committed after the cursor took its snapshot. */
	scan?: { removed: Set<string>; changed: boolean };
	/** The last visible revision per other lease. Replacement does not settle older input. */
	observed?: Map<string, string>;
	stranded?: { sequence: number; id: string };
	discoveryAttempt?: DiscoveryAttempt;
	discoveryReceipt?: string;
	token: string;
	selection: WorkflowSelection;
	item: WorkspaceItem;
	revision: string;
	/** A committed command changed the revision; display again before the next one. */
	stale: boolean;
	/** An unanswered draft save, resent unchanged before anything newer. */
	pendingSave?: Pending;
	/** An unanswered confirmation, resent unchanged by Retry. */
	pendingConfirm?: AnnotationCommand;
	/** The decision the unanswered confirmation carries. */
	pendingDecision?: Decision['kind'];
	/** The edit generation the pending confirmation carries. */
	confirmCovers: number;
	saveAttempts: number;
}

/** A command whose answer was lost. It is resent unchanged, with its operation ID. */
interface Pending {
	body: AnnotationCommand;
	sequence: number;
	geometry: WorkContent;
	/** Other tabs may still list this revision after the device slot advances. */
	deviceRevision?: string;
}

type Opening = Pick<WorkspaceItem, 'assignmentId' | 'imageId'>;

// When an Overview expires, its replacement can carry a new assignment ID.
// Objects on one image can still have multiple distinct live leases.
function consumed(entry: WorkspaceItem, opening: Opening): boolean {
	return (
		entry.assignmentId === opening.assignmentId ||
		(entry.variant === 'overview' && entry.imageId === opening.imageId)
	);
}

/**
 * One visit to a workflow, from activation to departure: the document's
 * workspace handle for it, the leases it took over, and its command lane.
 * Commands of one visit run in order; a departed visit's lane finishes on
 * its own, so a hung answer there never blocks the next visit.
 */
interface Visit {
	suggestedDestination?: WorkflowSelection;
	token?: string;
	/** Items reserved ahead and not yet displayed. Leaving releases them. */
	reserved: WorkspaceItem[];
	limit: number;
	/** The running refill. `again`: the queue was emptied since it last asked. */
	refilling?: { again: boolean; opened: Opening[] };
	transferred: Map<string, string>;
	/** Same-account takeovers can arrive before this visit learns of the lease. Null marks a replaced ID. */
	taken: Map<string, string | null>;
	tail: Promise<void>;
}

function newVisit(): Visit {
	return {
		reserved: [],
		limit: reservedLimit,
		transferred: new Map(),
		taken: new Map(),
		tail: Promise.resolve()
	};
}

function takenElsewhere(visit: Visit, item: WorkspaceItem): boolean {
	const generation = visit.taken.get(item.assignmentId);
	return (
		generation === null ||
		(generation !== undefined && compareGenerations(item.generation, generation) < 0)
	);
}

const inactive: WorkView = { kind: 'idle' };

/** Whether a decision is a judgement on the object, rather than moving past it. */
function concludes(decision: Decision): boolean {
	return decision.kind !== 'skip' && decision.kind !== 'previous' && decision.kind !== 'forward';
}

/** Only terminal decisions can consume a reservation and advance in one reply. */
function expectedOutcome(intent: AnnotationIntent, pass: WorkPass) {
	switch (intent.kind) {
		case 'confirm':
		case 'confirmSuggestion':
		case 'confirmSuggestionDeletion':
			return 'confirmed';
		case 'resolveGuide':
			return pass === 'objects' ? 'confirmed' : 'committed';
		case 'submitCorrection':
		case 'approveUnchanged':
			return 'reviewed';
		case 'previous':
		case 'forward':
			return 'navigated';
		default:
			return 'committed';
	}
}

/** The draft-save intent for `content`: an annotation draft, or a reviewer's proposal. */
function saveIntent(content: WorkContent): AnnotationIntent {
	switch (content.kind) {
		case 'review':
			return { kind: 'saveReviewDraft', changes: content.changes, comment: content.comment };
		case 'overview':
			return { kind: 'saveDraft', draft: { kind: 'overview', changes: content.changes } };
		default:
			return { kind: 'saveDraft', draft: { kind: 'object', geometry: content } };
	}
}

function unsaved(draft: DraftState | undefined): boolean {
	return !!draft && draft.sequence > Math.max(draft.deviceSequence, draft.serverSequence);
}

/** An answer that arrived after the epoch it was requested in ended. */
const obsolete: unique symbol = Symbol('obsolete');

/**
 * The one browser command coordinator (decision 13, F6, F8). It owns every
 * command that changes a lease or work item: opening the tab's workspace,
 * acquire, display, take over, draft saves, confirm and leave. Components
 * render `viewFor(selection)` and `draft`, and call intent methods; they
 * never claim on mount or release on unmount.
 *
 * Ordering. Server commands run one at a time in a single queue, so a
 * draft save always reaches the server before the confirmation or departure
 * queued after it. A command whose answer is lost is resent unchanged with
 * the same operation ID before anything newer, so its outcome is learned
 * rather than guessed.
 *
 * Epochs. Each activation, acquisition and departure starts a new view
 * epoch. Answers from an older epoch never reach the view or the live
 * status. Draft-save acknowledgements are matched to the exact lease
 * (assignment and generation) instead: a late acknowledgement records how
 * far the server got and never replaces newer local edits.
 *
 * Device drafts. Every edit is written to IndexedDB at once, independent of
 * the server queue, under this tab's own lease (assignment and generation).
 * "Saved on this device" means that write committed. The server lease is
 * the only fence: a tab that lost its lease may still write its own key, but
 * nothing ever applies that record automatically. Records of the object
 * under any other lease are offered for recovery (`stranded`).
 */
export class WorkCoordinator {
	view = $state<WorkView>(inactive);
	/** Local edits and their protection for the displayed writable item. */
	draft = $state<DraftState | undefined>();
	/** Polite status for the shell's live region. */
	status = $state('');
	/**
	 * Input the user still has to settle, oldest first: takeover leftovers and
	 * device records of earlier sessions. A newer write cannot replace a
	 * listed entry. Only its settlement, an explicit user choice or leaving
	 * after the guard asks can retire it.
	 */
	stranded = $state<StrandedInput[]>([]);
	/**
	 * Item boundaries passed in this tab: confirmations and review decisions
	 * that advanced. The workspace asks for queue choices at each (A1).
	 */
	boundaries = $state(0);
	/**
	 * Images reserved for this visit after the one on screen, nearest first.
	 * Only their pictures may be loaded early: an item is always claimed,
	 * displayed and checked anew before anyone can decide about it.
	 */
	upcoming = $state.raw<readonly string[]>([]);

	#api: LabelloApi;
	#scheduler: Scheduler;
	#newOperationId: () => string;
	#openDrafts: () => DraftStore;
	#drafts: DraftStore | undefined;
	#origin: string;
	#now: () => number;
	#channel: LeaseChannel | undefined;
	#writer = crypto.randomUUID();
	/** Entries the user copied or discarded: never offered again by this document. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never rendered
	#settled = new Set<string>();
	/** An acknowledged revision can outlive a failed cleanup on this device. */
	#cleanup = new SvelteMap<string, string>();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- pending transactions, never rendered
	#removing = new Map<string, { notice: DraftNotice; reason: Removal }>();

	get cleanupPending(): boolean {
		return [...this.#cleanup.values()].some((userId) => userId === this.#owner);
	}

	#strands = 0;
	#writes = 0;
	/** Invalidates an optimistic empty read of a reservation before promotion. */
	#deviceChanges = 0;

	#owner = $state.raw<string | undefined>();
	#session = 0;
	#suspended = false;
	/** Kept off screen until the same owner has access to the interrupted workflow again. */
	#interrupted = $state.raw<StrandedInput[]>([]);
	/** The workflow the tab's route shows, as reported by the shell. */
	#route = $state.raw<WorkflowSelection | undefined>();
	/** Local to recovery on this route. Never sent to the server as a workspace token. */
	#recoveryRead?: string;
	/** The workflow commands act on. Set only by explicit intent. */
	#active = $state.raw<WorkflowSelection | undefined>();
	/** Intent given before the route arrived, such as the start form's submit. */
	#intent: WorkflowSelection | undefined;
	#epoch = 0;
	#previousOffer = $state.raw<
		{ epoch: number; target: PreviousReview['previousReview'] } | undefined
	>();
	#choicesRequest = 0;
	#cancelRetry: (() => void) | undefined;
	/** The queue choices asked for at the latest boundary. */
	#asked: { boundary: number; answer: Promise<ApiResult<QueueChoices>> } | undefined;
	/** Carry an unacknowledged Stay here to the next boundary. */
	#staying: { selection: WorkflowSelection; id: string } | undefined;

	#visit: Visit = newVisit();
	/** Lanes with commands still running, departed visits included. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- promise bookkeeping, never rendered
	#lanes = new Set<Promise<void>>();
	#current: Current | undefined;
	/** The page is closing or in the back/forward cache: nothing is reserved ahead. */
	#away = false;
	/** The releases sent when the page was last hidden. */
	#releases: Promise<unknown> = Promise.resolve();
	#cancelSave: (() => void) | undefined;

	/** Saves and confirmations awaiting their answer. */
	#carrying = 0;
	/**
	 * Lane tasks carrying the user's input, queued or running: saves (with
	 * the revision refresh before them), confirmations and recovery scans.
	 */
	#inputTasks = $state(0);
	#writing = $state(false);
	/** One coalesced write per lease. Give it its recovery identity before waiting for the device. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- the queue is private to the writer
	#queuedWrites = new Map<Current, { draft: DraftState; sequence: number; revision: string }>();
	#cancelDeviceRetry: (() => void) | undefined;
	#deviceAttempts = 0;
	#idleWaiters: (() => void)[] = [];

	constructor(api: LabelloApi, options: WorkCoordinatorOptions = {}) {
		this.#api = api;
		this.#scheduler = options.scheduler ?? realScheduler;
		this.#newOperationId = options.operationId ?? (() => crypto.randomUUID());
		this.#openDrafts = options.drafts ?? (() => indexedDbDraftStore());
		this.#origin = options.origin ?? globalThis.location?.origin ?? 'unknown-origin';
		this.#now = options.now ?? Date.now;
		this.#channel = (options.channel ?? browserChannel)();
		this.#channel?.listen((notice) => this.#receiveNotice(notice));
	}

	get selection(): WorkflowSelection | undefined {
		return this.#active;
	}

	/**
	 * Whether `selection` is the workflow both the route and the coordinator
	 * are on. Only then may its view be shown or decided on.
	 */
	isActive(selection: WorkflowSelection | undefined): boolean {
		return sameSelection(selection, this.#active) && sameSelection(this.#route, this.#active);
	}

	/** A current read can cover the active visit or recovery shown before Start. */
	#getWorkScope(): string | undefined {
		return this.#visit.token ?? (this.stranded.length ? this.#recoveryRead : undefined);
	}

	ownsWorkspace(token: string): boolean {
		return this.#getWorkScope() === token;
	}

	/** Bind a membership or role read to the work exposed when the request starts. */
	workspaceFor(owner: string | undefined, datasetId: string, kind?: WorkKind): string | undefined {
		const route = this.#route;
		if (
			!owner ||
			owner !== this.#owner ||
			!route ||
			route.datasetId !== datasetId ||
			(kind && kindOf(route) !== kind)
		)
			return undefined;
		return this.#getWorkScope();
	}

	/** The view for the workflow a component shows; idle unless it is the active one. */
	viewFor(selection: WorkflowSelection | undefined): WorkView {
		return this.isActive(selection) ? this.view : inactive;
	}

	/** The draft for the workflow a component shows. */
	draftFor(selection: WorkflowSelection | undefined): DraftState | undefined {
		return this.isActive(selection) ? this.draft : undefined;
	}

	/** Whether the displayed item accepts edits now. */
	editable(target: ItemIdentity | undefined): boolean {
		const view = this.view;
		const draft = this.draft;
		if (!target || !draft || view.kind !== 'claimed' || !view.displayed) return false;
		if (!this.#holds(view.item, target)) return false;
		// Once a confirmation is sent, its outcome may be final: editing waits
		// until it is known, so Retry never sends something other than what is shown.
		if (
			view.confirmation.kind === 'sending' ||
			view.confirmation.kind === 'unreachable' ||
			view.confirmation.kind === 'refreshDiscovery'
		) {
			return false;
		}
		return (draft.protection === 'ready' || draft.protection === 'declined') && !draft.conflict;
	}

	/** Input that is neither committed on this device nor acknowledged by the server. */
	get hasUnsavedInput(): boolean {
		return (
			this.#interrupted.some((entry) => entry.origin === 'takeover') ||
			this.stranded.some((entry) => entry.origin === 'takeover') ||
			unsaved(this.draft)
		);
	}

	/**
	 * Input that leaving the work or signing out would leave unresolved: input
	 * saved nowhere, an edit the server lacks, an open conflict choice, or any
	 * entry the user has not copied or discarded. Leaving gives the lease up,
	 * so the device copy comes back only as recovery, and only if this object
	 * comes back to this user. A reload keeps all of it on this device.
	 */
	get leavingLosesInput(): boolean {
		const draft = this.draft;
		return (
			this.hasUnsavedInput ||
			this.stranded.length > 0 ||
			(!!draft &&
				(!!draft.conflict ||
					draft.recovery === 'scanning' ||
					draft.recovery === 'failed' ||
					draft.sequence > draft.serverSequence))
		);
	}

	/** Package 28's `SessionGuard.state()`: reactive. */
	state(): BarrierState {
		return this.barrierState;
	}

	/** For package 28's `SaveBarrier`: what reloading or signing out would cost now. */
	get barrierState(): BarrierState {
		if (this.hasUnsavedInput) return 'unsaved';
		const view = this.view;
		if (this.busy || (view.kind === 'claimed' && view.confirmation.kind === 'sending')) {
			return 'saving';
		}
		return 'clear';
	}

	/**
	 * Work carrying the user's input is under way: a device write, a scheduled
	 * draft save, or a save or confirmation awaiting its answer. Navigation
	 * waits for these; a plain acquisition is released by the departure.
	 */
	get busy(): boolean {
		return this.#inputTasks > 0 || this.#carrying > 0 || this.#writing || !!this.#cancelSave;
	}

	/**
	 * A session check or loss of access invalidates the visit immediately,
	 * including its timers and queued commands. Neither proves the owner changed.
	 */
	suspend(): void {
		if (this.#suspended) return;
		this.#suspended = true;
		if (this.#current) this.#strandUnsaved(this.#current);
		this.#interrupted = [...this.#interrupted, ...this.stranded];
		this.#endSession();
	}

	/**
	 * Report the workflow the tab's route shows and the signed-in user, or
	 * `undefined` for either. Never claims by itself. A different user ends
	 * the previous account's work without touching its device drafts.
	 */
	follow(route: WorkflowSelection | undefined, owner?: string, allowed = true): void {
		if (owner !== this.#owner) {
			this.#interrupted = [];
			this.#endSession();
			this.#owner = owner;
		}
		// A gate closing on the same workflow bypasses WorkGuard. The user
		// never agreed to lose input and we can no longer flush or leave.
		if (!allowed && (this.#suspended || sameSelection(route, this.#route))) return this.suspend();
		this.#suspended = false;
		const next = owner && allowed && route ? { ...route } : undefined;
		if (!sameSelection(next, this.#route)) {
			// The user can also leave after recovery, before starting another visit.
			if (this.#route && !this.#active) this.stranded = [];
			this.#route = next;
			this.#recoveryRead = next ? crypto.randomUUID() : undefined;
		}
		if (this.#active && !sameSelection(this.#active, next)) this.#deactivate(next);
		if (next && this.#interrupted.length) {
			this.stranded = [
				...this.stranded,
				...this.#interrupted.filter((entry) => sameSelection(entry.selection, next))
			];
			this.#interrupted = this.#interrupted.filter(
				(entry) => !sameSelection(entry.selection, next)
			);
		}
		const intent = this.#intent;
		this.#intent = undefined;
		if (intent && sameSelection(intent, next) && !sameSelection(intent, this.#active)) {
			this.#activate(intent);
		}
	}

	/**
	 * The visitor asked to label `selection`. If the route is not there yet,
	 * the intent waits for it and is dropped by any other route.
	 */
	start(selection: WorkflowSelection, followedSuggestion = false): void {
		if (this.#suspended) return;
		this.#visit.suggestedDestination = followedSuggestion ? selection : undefined;
		if (!sameSelection(selection, this.#route)) {
			this.#intent = { ...selection };
			return;
		}
		if (sameSelection(selection, this.#active) && this.view.kind !== 'idle') return;
		this.#activate(selection);
	}

	/** Ask the server again now, for empty, blocked, retry-later, failed or read-only states. */
	checkAgain(selection: WorkflowSelection | undefined): void {
		if (!this.isActive(selection)) return;
		const epoch = this.#beginAcquire();
		void this.#enqueue(() => this.#acquire(epoch, 0));
	}

	/** Fetch the current revision after a conflict, keeping unsaved edits. */
	reload(target: ItemIdentity): void {
		const view = this.view;
		const current = this.#current;
		if (view.kind !== 'claimed' || !current || !this.#holds(view.item, target)) return;
		if (view.confirmation.kind !== 'conflict') return;
		void this.#enqueue(async () => {
			const { item } = await this.#redisplay(current);
			if (!item || this.#current !== current) return;
			this.#rebase(current, item);
			this.#setConfirmation({ kind: 'idle' });
		});
	}

	/** Open the item another tab of this account holds here, for editing. */
	takeOver(target: ItemIdentity): void {
		const view = this.view;
		if (view.kind !== 'readOnly' || !this.#holds(view.item, target)) return;
		if (view.takeover.kind === 'sending') return;
		const selection = this.#active;
		if (!selection) return;
		const epoch = this.#beginAcquire();
		const visit = this.#visit;
		this.view = { ...view, takeover: { kind: 'sending' } };
		void this.#enqueue(() => this.#takeOver(epoch, visit, selection, view.item));
	}

	/** Record a local edit of the displayed item. Not a server command: autosave follows. */
	edit(target: ItemIdentity | undefined, geometry: WorkContent): void {
		if (!this.editable(target)) return;
		const draft = this.draft;
		if (!draft || sameContent(draft.local, geometry)) return;
		draft.local = cloneContent(geometry);
		draft.sequence += 1;
		this.#persist();
		this.#scheduleSave(serverSaveDelay);
	}

	/** A save freezes its command, but the same image can still receive new blank-space hits. */
	canQueuePlacement(target: DisplayedItem | undefined): target is DisplayedItem {
		const view = this.view;
		const draft = this.draft;
		return (
			!!target &&
			view.kind === 'claimed' &&
			view.displayed &&
			this.#holds(view.item, target) &&
			target.baseline === baselineOf(view.item) &&
			view.confirmation.kind === 'sending' &&
			view.confirmation.decision === 'saveDiscovery' &&
			view.item.editor?.template?.keypoints.length === 1 &&
			view.item.editor.capabilities.includes('createDiscovery') &&
			draft?.protection === 'ready' &&
			!draft.conflict &&
			draft.local.kind === 'overview'
		);
	}

	queuePlacement(target: DisplayedItem | undefined, change: EditorChange): void {
		const draft = this.draft;
		const current = this.#current;
		if (
			!this.canQueuePlacement(target) ||
			!current ||
			draft?.local.kind !== 'overview' ||
			!this.#holds(current.item, target) ||
			change.kind !== 'add' ||
			!discoveryCommand(current.item, change) ||
			draft.local.changes.some((entry) => entry.annotationId === change.annotationId)
		)
			return;
		// The receipt may already have retired the last change while its
		// device record is being removed. Protect this as the next draft.
		if (!draft.local.changes.length) current.discoveryAttempt = { next: change.annotationId };
		draft.local = { kind: 'overview', changes: [...draft.local.changes, change] };
		draft.sequence += 1;
		this.#persist();
	}

	/** Read the device record again after a failed read. */
	retryProtection(target: ItemIdentity | undefined): void {
		const current = this.#current;
		const draft = this.draft;
		if (!target || !current || !draft || draft.protection !== 'readFailed') return;
		if (!this.#holds(current.item, target)) return;
		// In the visit's lane: the read may display again, which must not overtake a save.
		draft.protection = 'reading';
		void this.#enqueue(() => this.#protect(current, draft));
	}

	/** Continue editing without saving on this device, after a failed read. */
	continueWithoutProtection(target: ItemIdentity | undefined): void {
		const current = this.#current;
		const draft = this.draft;
		if (!target || !current || !draft || draft.protection !== 'readFailed') return;
		if (!this.#holds(current.item, target)) return;
		draft.protection = 'declined';
		this.status = copy.protection.declinedStatus;
	}

	/** Scan this device again for the object's other records after a failed scan. */
	retryRecovery(target: ItemIdentity | undefined): void {
		const current = this.#current;
		const draft = this.draft;
		if (!target || !current || !draft || draft.recovery !== 'failed') return;
		if (!this.#holds(current.item, target)) return;
		draft.recovery = 'scanning';
		void this.#enqueueInput(() => this.#recover(current));
	}

	/**
	 * Continue after a failed scan without the changes this device may hold
	 * from earlier sessions. They stay on the device, offered again later.
	 */
	continueWithoutRecovery(target: ItemIdentity | undefined): void {
		const current = this.#current;
		const draft = this.draft;
		if (!target || !current || !draft || draft.recovery !== 'failed') return;
		if (!this.#holds(current.item, target)) return;
		draft.recovery = 'skipped';
	}

	/** Write the latest edits to this device again after a failed write. */
	retryDeviceSave(target: ItemIdentity | undefined): void {
		const current = this.#current;
		if (!target || !current || !this.#holds(current.item, target)) return;
		if (this.draft?.device !== 'failed') return;
		this.#cancelDeviceRetry?.();
		this.#cancelDeviceRetry = undefined;
		this.#deviceAttempts = 0;
		this.#persist();
	}

	/** Send unsaved edits to the server now, after a failed save. */
	retrySave(target: ItemIdentity | undefined): void {
		const current = this.#current;
		if (!target || !current || !this.#holds(current.item, target)) return;
		const draft = this.draft;
		if (current.pendingConfirm) return;
		if (!draft || (draft.serverStatus !== 'failed' && draft.serverStatus !== 'unreachable')) return;
		current.saveAttempts = 0;
		this.#scheduleSave(0);
	}

	/** Return to the version before the automatic restore, as a new edit. */
	discardRestored(target: ItemIdentity | undefined): void {
		const draft = this.draft;
		if (!this.editable(target) || !draft?.beforeRestore) return;
		const geometry = draft.beforeRestore;
		draft.beforeRestore = undefined;
		this.edit(target, geometry);
	}

	/** Settle a device record that no longer matches the server content. */
	resolveConflict(target: ItemIdentity | undefined, choice: 'keepMine' | 'useCurrent'): void {
		const current = this.#current;
		const draft = this.draft;
		if (!target || !current || !draft?.conflict || !this.#holds(current.item, target)) return;
		const mine = draft.conflict;
		draft.conflict = undefined;
		if (choice === 'keepMine') {
			this.edit(target, mine);
		} else {
			void this.#discardDeviceRecord(current, draft);
		}
	}

	/**
	 * Confirm the object the user sees. Ignored unless `target` is the
	 * displayed object of the active workflow on the current route.
	 */
	confirm(target: DisplayedItem | undefined): void {
		this.decide(target, { kind: 'confirm' });
	}

	/**
	 * Decide on the item the user sees: the primary decision, Skip, Previous,
	 * forward, or a terminal exclusion. One at a time: while an answer is
	 * lost, only `retryDecision` may send anything.
	 * A decision that concludes the item is sent with the versions `target`
	 * shows, or not at all.
	 */
	decide(target: DisplayedItem | undefined, decision: Decision): void {
		const view = this.view;
		const current = this.#current;
		if (!target || view.kind !== 'claimed' || !view.displayed || !current) return;
		if (!this.#holds(view.item, target)) return;
		const draft = this.draft;
		if (draft && (draft.protection === 'reading' || draft.protection === 'readFailed')) return;
		if (draft?.conflict) return;
		if (draft && (draft.recovery === 'scanning' || draft.recovery === 'failed')) return;
		if (concludes(decision) && target.baseline !== baselineOf(current.item)) return;
		const { confirmation } = view;
		if (confirmation.kind === 'sending' || confirmation.kind === 'conflict') return;
		if (current.pendingConfirm) return;
		if (
			decision.kind === 'confirm' &&
			kindOf(current.selection) === 'annotation' &&
			current.item.editor?.conversion &&
			draft?.local.kind === 'overview' &&
			draft.local.changes.length
		)
			return;
		if (
			kindOf(current.selection) === 'annotation' &&
			(decision.kind === 'confirm' || decision.kind === 'deleteCompanionBox')
		) {
			const pending = pendingCompanions(current.item, draft?.local);
			if (decision.kind === 'confirm' && pending.length) return;
			if (
				decision.kind === 'deleteCompanionBox' &&
				(!this.editable(target) ||
					current.item.variant !== 'objects' ||
					!pending.some(
						({ box }) =>
							box.annotationId === decision.annotationId && box.version === decision.expectedVersion
					))
			)
				return;
		}
		if (decision.kind === 'saveDiscovery') {
			if (
				!this.editable(target) ||
				kindOf(current.selection) !== 'annotation' ||
				draft?.local.kind !== 'overview'
			)
				return;
			const change = draft.local.changes.find((entry) => entry.annotationId === decision.localId);
			if (!change || !discoveryCommand(current.item, change)) return;
			if (decision.next && !rememberedPlacement(current.item, draft.local, decision.next)) return;
		}
		if (decision.kind === 'revisitGuide' || decision.kind === 'reconcileCompanion') {
			if (
				!this.editable(target) ||
				current.item.variant !== 'overview' ||
				kindOf(current.selection) !== 'annotation' ||
				current.item.editor?.guide ||
				!current.item.editor ||
				!offersConversionAction(current.item.editor, decision) ||
				draft?.local.kind !== 'overview' ||
				draft.local.changes.length
			)
				return;
		}
		this.#cancelSave?.();
		this.#cancelSave = undefined;
		const operationId = this.#newOperationId();
		this.#setConfirmation({ kind: 'sending', operationId, decision: decision.kind });
		const local = draft && cloneContent(draft.local);
		const { baseline } = target;
		void this.#enqueueInput(() =>
			this.#confirm(this.#epoch, current, operationId, decision, { baseline, local })
		);
	}

	/** The discovery already committed. Updating the view only redisplays its lease. */
	refreshDiscovery(target: ItemIdentity | undefined): void {
		const current = this.#current;
		if (
			!target ||
			!current ||
			this.view.kind !== 'claimed' ||
			this.view.confirmation.kind !== 'refreshDiscovery' ||
			!this.#holds(current.item, target) ||
			!current.pendingConfirm ||
			!current.discoveryReceipt
		)
			return;
		const body = current.pendingConfirm;
		this.#setConfirmation({
			kind: 'sending',
			operationId: body.operationId,
			decision: 'saveDiscovery'
		});
		void this.#enqueueInput(() => this.#finishDiscovery(this.#epoch, current, body));
	}

	/** A remembered placement is offered only on its displayed image, against the new lease's pin. */
	recoverablePlacement(target: DisplayedItem | undefined, entry: StrandedInput, localId: string) {
		const current = this.#current;
		const draft = this.draft;
		if (
			!target ||
			!current ||
			!this.editable(target) ||
			target.baseline !== baselineOf(current.item) ||
			draft?.local.kind !== 'overview' ||
			draft.local.changes.length ||
			draft.recovery !== 'done' ||
			!entry.discoveryAttempt ||
			!sameSelection(entry.selection, current.selection) ||
			entry.imageId !== current.item.imageId ||
			entry.geometry.kind !== 'overview'
		)
			return;
		return rememberedPlacement(current.item, entry.geometry, localId);
	}

	/** Recovery edits a fresh draft. Only an explicit save can create another discovery. */
	restoreDiscovery(target: DisplayedItem | undefined, entryId: string, localId: string): void {
		const entry = this.stranded.find((entry) => entry.id === entryId);
		const placement = entry && this.recoverablePlacement(target, entry, localId);
		if (!placement) return;
		this.edit(target, {
			kind: 'overview',
			changes: [{ ...placement, annotationId: this.#newOperationId() }]
		});
		this.status = copy.discovery.recovered;
	}

	/** Resend the decision whose answer was lost, unchanged, to learn its outcome. */
	retryDecision(target: ItemIdentity | undefined): void {
		const view = this.view;
		const current = this.#current;
		if (!target || view.kind !== 'claimed' || !current) return;
		if (!this.#holds(view.item, target) || view.confirmation.kind !== 'unreachable') return;
		const body = current.pendingConfirm;
		if (!body) return;
		this.#setConfirmation({
			kind: 'sending',
			operationId: body.operationId,
			decision: current.pendingDecision
		});
		void this.#enqueueInput(() => this.#send(this.#epoch, current, body));
	}

	get canReopenReview() {
		return (
			(this.view.kind === 'empty' && this.#previousOffer?.epoch === this.#epoch) ||
			(this.view.kind === 'previousFailed' && !!this.view.retry)
		);
	}

	previous(selection: WorkflowSelection | undefined, displayed?: DisplayedItem): void {
		if (this.view.kind === 'claimed') {
			this.decide(displayed, { kind: 'previous' });
			return;
		}
		const token = this.#visit.token;
		if (!selection || !this.isActive(selection) || kindOf(selection) !== 'review' || !token) return;
		const offer = this.#previousOffer;
		const retrying = this.view.kind === 'previousFailed' && !!this.view.retry;
		const body: PreviousReview | undefined =
			this.view.kind === 'previousFailed'
				? this.view.retry
				: this.canReopenReview && offer
					? {
							selection: {
								datasetId: selection.datasetId,
								taskId: selection.taskId,
								kind: 'review',
								variant: passOf(selection),
								workspaceToken: token
							},
							previousReview: offer.target,
							operationId: this.#newOperationId()
						}
					: undefined;
		if (!body) return;
		const epoch = this.#beginAcquire();
		this.view = { kind: 'acquiring' };
		void this.#enqueue(async () => {
			if (epoch !== this.#epoch) return;
			const result = await this.#resume(epoch, this.#api.previousReview(body));
			if (result === obsolete) return;
			if (!result.ok) {
				this.view = (retrying ? !refusedAgain(result.failure) : outcomeUnknown(result.failure))
					? {
							kind: 'previousFailed',
							message: 'The reopen request may have succeeded. Retry to recover its receipt.',
							retry: body
						}
					: {
							kind: 'previousFailed',
							message:
								'The previous review is unavailable. Choose Check again to refresh this pass.'
						};
				return;
			}
			const outcome = result.value;
			if (outcome.outcome === 'blocked') {
				this.view = { kind: 'previousFailed', message: copy.commandBlocked[outcome.reason] };
				return;
			}
			const { target, receipt } = outcome;
			if (
				receipt.operationId !== body.operationId ||
				target.workspaceToken !== token ||
				target.kind !== 'review' ||
				target.item.datasetId !== selection.datasetId ||
				target.item.taskId !== selection.taskId ||
				target.item.imageId !== body.previousReview.imageId
			) {
				this.view = {
					kind: 'previousFailed',
					message:
						'The server returned a different review. Choose Check again to refresh this pass.'
				};
				return;
			}
			await this.#display(
				epoch,
				selection,
				token,
				{ ...target.item, generation: target.generation },
				copy.decisions.previous
			);
		});
	}

	/**
	 * The account's queue choices for the active workflow at an item boundary
	 * (A1): ranked workflows, an optional switch and exhaustion. `stayHere`
	 * dismisses a suggestion and starts a new dwell. Reads only; never claims.
	 */
	async queueChoices(
		selection: WorkflowSelection | undefined,
		stayHere?: { suggestionId?: string | null }
	): Promise<ApiResult<QueueChoices> | undefined> {
		if (!selection || !this.isActive(selection)) return undefined;
		const token = this.#visit.token;
		if (!token) return undefined;
		const asked = this.#asked;
		const atBoundary = asked?.boundary === this.boundaries && this.view.kind !== 'empty';
		if (stayHere?.suggestionId && this.view.kind === 'claimed')
			this.#staying = { selection, id: stayHere.suggestionId };
		const epoch = this.#epoch;
		const request = ++this.#choicesRequest;
		this.#previousOffer = undefined;
		const result = await (!stayHere && asked && atBoundary
			? asked.answer
			: this.#askChoices(selection, token, !!stayHere));
		if (epoch !== this.#epoch) return undefined;
		if (
			request === this.#choicesRequest &&
			this.view.kind === 'empty' &&
			kindOf(selection) === 'review' &&
			result.ok &&
			result.value.previousReview
		) {
			this.#previousOffer = { epoch, target: result.value.previousReview };
		}
		return result;
	}

	/**
	 * Start ranking after the receipt. An available item never waits for it.
	 */
	async #boundary(
		selection: WorkflowSelection,
		token: string,
		waitForSuggestion = false
	): Promise<void> {
		this.boundaries += 1;
		const answer = this.#askChoices(selection, token, false);
		this.#asked = { boundary: this.boundaries, answer };
		if (!waitForSuggestion) return;
		let timer: (() => void) | undefined;
		const bound = new Promise<void>((done) => {
			timer = this.#scheduler.after(boundaryWait, done);
		});
		await Promise.race([answer, bound]);
		timer?.();
	}

	async #askChoices(
		selection: WorkflowSelection,
		token: string,
		stayHere: boolean
	): Promise<ApiResult<QueueChoices>> {
		// Retry the original dismissal without suppressing a later boundary.
		const pending = sameSelection(this.#staying?.selection, selection) ? this.#staying : undefined;
		const result = await this.#api.queueChoices({
			selection: {
				datasetId: selection.datasetId,
				taskId: selection.taskId,
				kind: kindOf(selection),
				variant: passOf(selection),
				workspaceToken: token
			},
			stayHere,
			...(pending && { dismissedSuggestionId: pending.id })
		});
		if (result.ok && this.#staying === pending) this.#staying = undefined;
		return result;
	}

	/**
	 * Resolve once in-flight commands and device writes finish, or after
	 * `timeoutMs` when one hangs. Navigation waits for this so it never
	 * leaves a command half-sent (pending navigation). Resolves to whether
	 * nothing would be lost: for a `reload`, every edit is saved on this
	 * device or on the server; for `leave`, nothing is left unresolved
	 * (`leavingLosesInput`).
	 */
	async settle(timeoutMs = 8_000, scope: 'reload' | 'leave' = 'reload'): Promise<boolean> {
		await this.#drain(timeoutMs);
		return scope === 'leave' ? !this.leavingLosesInput : !this.hasUnsavedInput;
	}

	/**
	 * Package 28's save barrier for a reload: `{ ok: true }` once nothing is in
	 * flight and every edit is on this device or the server. A write still in
	 * flight after `timeoutMs` is `failed`, never clear. Changes nothing.
	 */
	async saveBarrier(timeoutMs = 8_000): Promise<GuardResult> {
		if (!(await this.#drain(timeoutMs))) return { ok: false, reason: 'failed' };
		return this.hasUnsavedInput ? { ok: false, reason: 'unsaved' } : guardCleared;
	}

	/**
	 * Before signing out or switching account (package 28 calls this before
	 * the logout request): wait for saves, then leave this tab's work while
	 * the session still exists. Device records stay with their owner.
	 *
	 * Answers `unsaved` and changes nothing while anything is unresolved
	 * (`leavingLosesInput`), and `failed` while a write is still in flight
	 * after `timeoutMs`: the shell asks or stays, never signs out on its own.
	 */
	async prepareSessionChange(timeoutMs = 8_000): Promise<GuardResult> {
		const visit = this.#visit;
		if (!(await this.#drain(timeoutMs)) || this.#visit !== visit)
			return { ok: false, reason: 'failed' };
		if (this.leavingLosesInput) return { ok: false, reason: 'unsaved' };
		if (this.#active) this.#deactivate();
		const departed = this.#visit;
		await this.#queueIdle();
		// A late leave can settle after a new visit has started on the same route.
		if (this.#visit !== departed || this.#active || this.#intent)
			return { ok: false, reason: 'failed' };
		return this.leavingLosesInput ? { ok: false, reason: 'unsaved' } : guardCleared;
	}

	/** Every entry as text the user can paste elsewhere, one per line. */
	strandedText(ids?: readonly string[]): string | undefined {
		const entries = this.stranded.filter((entry) => !ids || ids.includes(entry.id));
		if (entries.length === 0) return undefined;
		return entries
			.flatMap((entry) => {
				const attempt = entry.discoveryAttempt;
				if (!attempt || entry.geometry.kind !== 'overview')
					return [copy.stranded.values(entry.geometry)];
				return entry.geometry.changes.map((change) =>
					change.kind === 'remove'
						? copy.discovery.deleted(change.annotationId, change.expectedVersion)
						: [
								copy.discovery.name(change.annotationId !== attempt.saving),
								copy.stranded.values(change.geometry)
							].join(' · ')
				);
			})
			.join('\n');
	}

	/**
	 * Copy the entries the user sees with `write` (the clipboard), then let
	 * them go from the page; their device records stay. `done` reports
	 * whether the copy succeeded; on failure every entry stays.
	 */
	copyStranded(
		ids: readonly string[],
		write: (text: string) => Promise<void>,
		done?: (copied: boolean) => void
	): void {
		const text = this.strandedText(ids);
		if (text === undefined) return;
		const session = this.#session;
		void write(text).then(
			() => {
				if (session !== this.#session) return;
				for (const id of ids) this.#settled.add(id);
				this.stranded = this.stranded.filter((entry) => !ids.includes(entry.id));
				done?.(true);
			},
			() => {
				if (session === this.#session) done?.(false);
			}
		);
	}

	/**
	 * Discard the entries the user sees, by entry. An earlier session's entry
	 * deletes exactly the device record revision it showed. Every other entry
	 * stays.
	 */
	discardStranded(ids: readonly string[]): void {
		const owner = this.#owner;
		if (!owner) return;
		for (const entry of this.stranded) {
			if (!ids.includes(entry.id) || entry.discard === 'pending') continue;
			if (!entry.device) {
				this.#settled.add(entry.id);
				this.#settleRecovery(entry.id, 'removed');
				continue;
			}
			const { key, revision } = entry.device;
			for (const [current, queued] of this.#queuedWrites) {
				if (queued.revision === revision) this.#queuedWrites.delete(current);
			}
			this.#settleRecovery(entry.id, 'pending');
			const account = { origin: this.#origin, userId: owner };
			this.#beginRemoval(account, key, revision, 'discarded');
			// A discard can race the write that stranded this entry.
			void this.#deviceIdle().then(async () => {
				const done = await this.#removeRecord(account, key, revision);
				if (done) this.#settled.add(entry.id);
				else this.#finishRemoval({ key, revision });
				this.#settleRecovery(entry.id, done ? 'removed' : 'failed');
			});
		}
	}

	#holds(item: WorkspaceItem, target: ItemIdentity): boolean {
		return (
			this.isActive(target.selection) &&
			item.imageId === target.imageId &&
			item.assignmentId === target.assignmentId
		);
	}

	/**
	 * Await `pending` on behalf of `epoch`. Resolves to `obsolete` when a newer
	 * epoch began meanwhile, such as the user leaving the workflow. Callers
	 * return on `obsolete` before writing anything to the view.
	 */
	async #resume<T>(epoch: number, pending: Promise<T>): Promise<T | typeof obsolete> {
		const value = await pending;
		return epoch === this.#epoch ? value : obsolete;
	}

	/** Run `task` after every command queued before it in `visit`. */
	#enqueue(task: () => Promise<void>, visit: Visit = this.#visit): Promise<void> {
		const session = this.#session;
		const run = async () => {
			try {
				if (session === this.#session) await task();
			} catch {
				// Tasks report failures through state; an unexpected throw must not stall the lane.
			} finally {
				this.#wakeIdle();
			}
		};
		const next = visit.tail.then(run, run);
		visit.tail = next;
		this.#lanes.add(next);
		void next.then(() => this.#lanes.delete(next));
		return next;
	}

	/** `#enqueue`, counted until it finishes: the guards wait for every such task. */
	#enqueueInput(task: () => Promise<void>): Promise<void> {
		this.#inputTasks += 1;
		return this.#enqueue(task).finally(() => {
			this.#inputTasks -= 1;
		});
	}

	/**
	 * Fully drained: no input task queued or running (its revision refresh
	 * included), no device write, and no edit waiting to be sent. A save the
	 * server did not take, waiting for its retry delay, is not queued: the
	 * device holds it, and the answers say whether the server lacks it.
	 */
	#drained(sent: number): boolean {
		const draft = this.draft;
		const waiting =
			!!this.#cancelSave &&
			!!draft &&
			draft.sequence > draft.serverSequence &&
			draft.sequence > sent;
		return this.#inputTasks === 0 && !this.#writing && !waiting;
	}

	async #queueIdle(): Promise<void> {
		await Promise.all([...this.#lanes]);
	}

	#deviceIdle(): Promise<void> {
		if (!this.#writing) return Promise.resolve();
		return new Promise((done) => this.#idleWaiters.push(done));
	}

	#wakeIdle(): void {
		if (this.#writing) return;
		const waiters = this.#idleWaiters;
		this.#idleWaiters = [];
		for (const wake of waiters) wake();
	}

	#store(): DraftStore {
		this.#drafts ??= this.#openDrafts();
		return this.#drafts;
	}

	/**
	 * Send a waiting draft save now, then wait until fully drained
	 * (`#drained`), sending saves queued meanwhile. Resolves to whether it
	 * drained within `timeoutMs`.
	 */
	async #drain(timeoutMs: number): Promise<boolean> {
		// A cancelled sign-out can still be waiting for an old acknowledgement.
		// Never flush a replacement visit, even for the same owner and workflow.
		const visit = this.#visit;
		let timer: (() => void) | undefined;
		let timedOut = false;
		// An unbounded wait (Infinity) leaves the bound to the caller.
		const timeout = new Promise<void>((done) => {
			if (!Number.isFinite(timeoutMs)) return;
			timer = this.#scheduler.after(timeoutMs, () => {
				timedOut = true;
				done();
			});
		});
		// Commands queued while waiting (a save scheduled by a late edit, a
		// retry) are waited for too: idle means a pass that found nothing to send
		// and nothing running.
		let sent = -1;
		while (!timedOut && this.#visit === visit) {
			sent = this.#sendWaitingSave(sent);
			if (this.#drained(sent)) break;
			await Promise.race([Promise.all([this.#queueIdle(), this.#deviceIdle()]), timeout]);
		}
		timer?.();
		// The deadline passing before the queue drained is a failure, whatever is running.
		return this.#visit === visit && this.#drained(sent);
	}

	/**
	 * Send a waiting draft save now, in the lane a wait covers, so its answer
	 * decides what is lost. Each edit generation is sent once per wait: a
	 * save the server did not take keeps its backoff instead of being resent
	 * in a loop. Returns the generation sent so far.
	 */
	#sendWaitingSave(sent: number): number {
		const current = this.#current;
		const draft = this.draft;
		if (!this.#cancelSave || !current || !draft) return sent;
		if (draft.sequence <= draft.serverSequence || draft.sequence <= sent) return sent;
		this.#cancelSave();
		this.#cancelSave = undefined;
		void this.#enqueueInput(() => this.#saveOnce(current, draft));
		return draft.sequence;
	}

	/** Show the settled outcome of an epoch, announcing `announce` with it. */
	#settle(view: WorkView, announce: string | undefined): void {
		this.view = view;
		if (announce !== undefined) this.status = announce;
	}

	#beginAcquire(): number {
		this.#cancelRetry?.();
		this.#cancelRetry = undefined;
		// A pass change, Skip or Previous starts a new acquisition without a confirmation.
		this.#asked = undefined;
		this.#epoch += 1;
		return this.#epoch;
	}

	#activate(selection: WorkflowSelection): void {
		this.#active = { ...selection };
		const epoch = this.#beginAcquire();
		this.view = { kind: 'acquiring' };
		void this.#enqueue(() => this.#acquire(epoch, 0));
	}

	/** Drop the item from the screen; edits already saved on the device stay there. */
	#dropItem(): void {
		this.#cancelSave?.();
		this.#cancelSave = undefined;
		this.#cancelDeviceRetry?.();
		this.#cancelDeviceRetry = undefined;
		this.#current = undefined;
		this.draft = undefined;
	}

	/**
	 * Leave the active workflow: stop timers, drop the view and retire the
	 * workspace. The departure is queued behind every in-flight command, so
	 * a claim still being answered is released too, and unsaved edits are
	 * sent first.
	 */
	#deactivate(destination?: WorkflowSelection): void {
		const selection = this.#active;
		const visit = this.#visit;
		const session = this.#session;
		const current = this.#current;
		const draft = this.draft;
		this.#epoch += 1;
		this.#cancelRetry?.();
		this.#cancelRetry = undefined;
		this.#dropItem();
		// Leaving was confirmed by the user (WorkGuard asks first).
		this.stranded = [];
		this.#active = undefined;
		this.#visit = newVisit();
		this.upcoming = [];
		this.#staying = undefined;
		this.view = inactive;
		this.status = '';
		if (!selection) return;
		void this.#enqueue(async () => {
			// Read at run time: a claim or takeover still being answered counts too.
			const token = visit.token;
			if (!token || session !== this.#session) return;
			if (current && draft && draft.sequence > draft.serverSequence && !draft.conflict) {
				await this.#flush(current, draft);
			}
			if (session !== this.#session) return;
			await this.#leave({
				datasetId: selection.datasetId,
				taskId: selection.taskId,
				kind: kindOf(selection),
				variant: passOf(selection),
				workspaceToken: token,
				...(destination && sameSelection(visit.suggestedDestination, destination)
					? { followedSuggestion: true }
					: {}),
				transferred: Object.fromEntries(visit.transferred)
			});
		}, visit);
	}

	/** Retire this visit without sending anything on behalf of an unconfirmed account. */
	#endSession(): void {
		this.#session += 1;
		this.#queuedWrites.clear();
		this.#deviceAttempts = 0;
		this.#route = undefined;
		this.#asked = undefined;
		this.#previousOffer = undefined;
		this.#epoch += 1;
		this.#cancelRetry?.();
		this.#cancelRetry = undefined;
		this.#dropItem();
		this.stranded = [];
		this.#active = undefined;
		this.#intent = undefined;
		this.#visit = newVisit();
		this.upcoming = [];
		this.#staying = undefined;
		this.view = inactive;
		this.status = '';
	}

	async #leave(departure: WorkspaceDeparture): Promise<void> {
		const session = this.#session;
		// Leaving is idempotent; a lost answer is resent with the same body.
		for (let attempt = 0; attempt < 3; attempt += 1) {
			const result = await this.#api.leaveWork(departure);
			if (result.ok || result.failure.kind !== 'unreachable' || session !== this.#session) return;
		}
	}

	async #ensureWorkspace(visit: Visit): Promise<ApiResult<string>> {
		if (visit.token) return { ok: true, value: visit.token };
		const opened = await this.#api.openWorkspace();
		if (!opened.ok) return opened;
		visit.token = opened.value.workspaceToken;
		return { ok: true, value: visit.token };
	}

	#targetOf(current: Current): WorkspaceTarget {
		return {
			workspaceToken: current.token,
			generation: current.item.generation,
			kind: kindOf(current.selection),
			item: {
				datasetId: current.selection.datasetId,
				taskId: current.item.taskId,
				imageId: current.item.imageId,
				assignmentId: current.item.assignmentId
			}
		};
	}

	/**
	 * The device slot of `item`: this account, the object and the exact lease
	 * (assignment and generation). None for an item without an object to edit.
	 */
	#slotFor(selection: WorkflowSelection, item: WorkspaceItem): DraftSlot | undefined {
		const owner = this.#owner;
		const object = objectOf(editSource(item));
		if (!owner || !object) return undefined;
		return {
			owner: { origin: this.#origin, userId: owner },
			target: {
				datasetId: selection.datasetId,
				taskId: item.taskId,
				imageId: item.imageId,
				object,
				assignmentId: item.assignmentId,
				generation: item.generation,
				kind: kindOf(selection),
				variant: item.variant
			}
		};
	}

	/**
	 * Offer every other device record of the displayed object for recovery:
	 * records of other leases (another tab, an earlier visit, a crash
	 * mid-takeover) and schema 1. Resume only exact, interrupted removals.
	 * A record matching server content has nothing to recover.
	 */
	async #recover(current: Current): Promise<void> {
		const slot = current.slot;
		const draft = this.draft;
		if (!slot || !draft || this.#current !== current) return;
		let found: RecoverableDraft[];
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- scoped to this read, never rendered
		const scan = { removed: new Set<string>(), occupied: new Set<string>(), changed: false };
		current.scan = scan;
		try {
			do {
				scan.changed = false;
				scan.occupied.clear();
				found = await this.#store().others(slot, scan.occupied);
				if (this.#current !== current) return;
				for (const record of found) {
					if (await this.#resumeRemoval(slot.owner, record)) scan.changed = true;
				}
			} while (scan.changed && this.#current === current);
		} catch {
			// Fail closed: confirming waits for a scan or the user's explicit choice.
			if (this.#current === current && draft.recovery !== 'skipped') draft.recovery = 'failed';
			return;
		} finally {
			current.scan = undefined;
		}
		if (this.#current !== current) return;
		// BroadcastChannel is optional. Reconcile only the last revision known
		// to occupy a key. Other distinct edits shown earlier must survive.
		for (const [key, id] of current.observed ?? []) {
			if (!scan.occupied.has(key)) this.#settleRecovery(id, 'removed');
		}
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- snapshot of one successful scan
		current.observed = new Map(found.map((record) => [record.key, deviceEntryId(record)]));
		if (draft.recovery !== 'skipped') draft.recovery = 'done';
		const server = this.draft?.server;
		const fresh = found.filter((record) => {
			const id = deviceEntryId(record);
			if (
				scan.removed.has(id) ||
				this.#settled.has(id) ||
				this.#cleanup.has(id) ||
				this.stranded.some((entry) => entry.id === id)
			)
				return false;
			return !server || !sameContent(record.geometry, server);
		});
		if (fresh.length === 0) return;
		this.stranded = [
			...this.stranded,
			...fresh.map((record): StrandedInput => ({
				id: deviceEntryId(record),
				origin: 'earlierSession',
				selection: { ...current.selection },
				imageId: slot.target.imageId,
				object: slot.target.object,
				assignmentId: record.assignmentId,
				generation: record.generation,
				geometry: cloneContent(record.geometry),
				discoveryAttempt: record.discoveryAttempt,
				device: { key: record.key, revision: record.revision }
			}))
		];
	}

	/**
	 * Ask for the next object. `announce` is spoken once this acquisition
	 * settles in the same epoch, and never if the user has moved on.
	 */
	async #acquire(epoch: number, attempt: number, announce?: string): Promise<void> {
		const selection = this.#active;
		if (!selection || epoch !== this.#epoch) return;
		this.view = { kind: 'acquiring' };
		const token = await this.#resume(epoch, this.#ensureWorkspace(this.#visit));
		if (token === obsolete) return;
		if (!token.ok) {
			this.#settle({ kind: 'failed', failure: token.failure }, announce);
			return;
		}
		const result = await this.#resume(
			epoch,
			this.#api.acquireWork({
				selection: {
					datasetId: selection.datasetId,
					taskId: selection.taskId,
					kind: kindOf(selection),
					variant: passOf(selection),
					workspaceToken: token.value
				}
			})
		);
		if (result === obsolete) return;
		if (!result.ok) {
			this.#settle({ kind: 'failed', failure: result.failure }, announce);
			return;
		}
		await this.#show(epoch, selection, token.value, result.value, attempt, announce);
	}

	/** Present an acquisition outcome: display a writable claim, or show it read-only. */
	async #show(
		epoch: number,
		selection: WorkflowSelection,
		token: string,
		outcome: WorkspaceOutcome,
		attempt: number,
		announce?: string
	): Promise<void> {
		switch (outcome.outcome) {
			case 'claimed': {
				const { item } = outcome;
				if (!item.writable) {
					this.#settle({ kind: 'readOnly', item, takeover: { kind: 'idle' } }, announce);
					return;
				}
				if (takenElsewhere(this.#visit, item)) {
					await this.#show(epoch, selection, token, { outcome: 'retryLater' }, attempt, announce);
					return;
				}
				this.view = { kind: 'claimed', item, displayed: false, confirmation: { kind: 'idle' } };
				await this.#display(epoch, selection, token, item, announce);
				return;
			}
			case 'empty':
				this.#settle({ kind: 'empty' }, announce);
				return;
			case 'blocked':
				this.#settle({ kind: 'blocked', reason: outcome.reason }, announce);
				return;
			case 'retryLater':
				this.#settle({ kind: 'retryLater', attempt }, announce);
				this.#cancelRetry = this.#scheduler.after(retryDelay(attempt), () => {
					if (epoch === this.#epoch) void this.#enqueue(() => this.#acquire(epoch, attempt + 1));
				});
				return;
		}
	}

	async #display(
		epoch: number,
		selection: WorkflowSelection,
		token: string,
		claimed: Pick<WorkspaceItem, 'taskId' | 'imageId' | 'assignmentId' | 'generation'>,
		announce?: string
	): Promise<void> {
		const target: WorkspaceTarget = {
			workspaceToken: token,
			generation: claimed.generation,
			kind: kindOf(selection),
			item: {
				datasetId: selection.datasetId,
				taskId: claimed.taskId,
				imageId: claimed.imageId,
				assignmentId: claimed.assignmentId
			}
		};
		// Being opened, it is no longer an item ahead that closing the page gives up.
		this.#consumeReservation(claimed);
		const result = await this.#resume(epoch, this.#api.displayWork(target));
		if (result === obsolete) return;
		if (!result.ok) {
			if (result.failure.kind === 'rejected' && result.failure.envelope.code === 'conflict') {
				// The lease moved between acquisition and display: show where it is now.
				await this.#acquire(epoch, 0, announce);
				return;
			}
			this.#settle({ kind: 'failed', failure: result.failure }, announce);
			return;
		}
		await this.#openDisplayed(selection, token, result.value, announce);
	}

	async #openDisplayed(
		selection: WorkflowSelection,
		token: string,
		item: WorkspaceItem,
		announce?: string,
		checkedEmpty?: string
	) {
		// The confirmation remains final even if a different tab took the
		// returned lease before its display receipt reached this visit.
		if (takenElsewhere(this.#visit, item)) {
			this.#dropItem();
			await this.#acquire(this.#epoch, 0, announce);
			return;
		}
		const current: Current = {
			session: this.#session,
			slot: this.#slotFor(selection, item),
			token,
			selection,
			item,
			revision: item.revision,
			stale: false,
			confirmCovers: 0,
			saveAttempts: 0
		};
		this.#dropItem();
		this.#current = current;
		this.#settle(
			{ kind: 'claimed', item, displayed: true, confirmation: { kind: 'idle' } },
			announce
		);
		if (this.#away) this.#releaseHiddenReservations();
		else {
			this.#trimQueue();
			void this.#refill(this.#visit, selection, item);
		}
		const found = itemContent(item, kindOf(selection));
		if (!found) return;
		const slot = checkedEmpty && current.slot;
		const clean = slot && draftKey(slot.owner, slot.target) === checkedEmpty;
		this.draft = {
			assignmentId: item.assignmentId,
			original: found.original,
			server: found.server,
			local: cloneContent(found.server),
			sequence: 0,
			deviceSequence: 0,
			serverSequence: 0,
			protection: clean ? 'ready' : 'reading',
			device: 'idle',
			serverStatus: 'idle',
			restored: 0,
			recovery: clean ? 'done' : 'scanning'
		};
		if (!clean) await Promise.all([this.#protect(current, this.draft), this.#recover(current)]);
	}

	/** Apply a refreshed dataset setting without leaving the displayed item. */
	async resizeQueue(selection: WorkflowSelection, limit: number): Promise<void> {
		const visit = this.#visit;
		if (!this.isActive(selection) || limit === visit.limit) return;
		const growing = limit > visit.limit;
		visit.limit = limit;
		if (!growing) {
			this.#trimQueue();
			return;
		}
		// A rapid increase can arrive while a smaller queue is still returning leases.
		await this.#releases;
		const current = this.#current;
		if (this.#visit !== visit || !current || this.#away) return;
		if (visit.refilling) visit.refilling.again = true;
		else await this.#refill(visit, selection, current.item);
	}

	#trimQueue(): void {
		const visit = this.#visit;
		const current = this.#current;
		// An Overview decision may have promoted *any* of these leases.
		// Wait for its receipt, then preserve the remaining queue's order.
		if (!current || current.pendingConfirm || this.#away || visit.reserved.length <= visit.limit)
			return;
		const surplus = visit.reserved.slice(visit.limit);
		this.#list(visit, visit.reserved.slice(0, visit.limit));
		this.#releaseAhead(current.token, current.selection, surplus);
	}

	/**
	 * Reserve the items after `shown`, up to the dataset's queue size, which the
	 * server enforces (ASN-12). Runs beside the lane, so no decision waits for
	 * it. Going forward through history reserves nothing new. Anything but a
	 * fresh reservation ends it until the next item opens.
	 */
	async #refill(visit: Visit, selection: WorkflowSelection, shown: WorkspaceItem): Promise<void> {
		if (this.#away || visit.refilling || !visit.token || shown.editor?.history.forward) return;
		const refilling: NonNullable<Visit['refilling']> = { again: false, opened: [] };
		visit.refilling = refilling;
		try {
			while (this.#visit === visit && visit.reserved.length < visit.limit) {
				refilling.opened.length = 0;
				const held = visit.reserved.map((entry) => entry.assignmentId);
				const onScreen = this.#current?.item.assignmentId;
				const result = await this.#api.acquireWork({
					selection: {
						datasetId: selection.datasetId,
						taskId: selection.taskId,
						kind: kindOf(selection),
						variant: passOf(selection),
						workspaceToken: visit.token
					},
					prefetch: true,
					excludedAssignmentIds: onScreen ? [onScreen, ...held] : held
				});
				if (this.#visit !== visit) return;
				// Several decisions can promote reservations while a reply is in flight.
				// Account for this exact lease even if the new queue is already full.
				const current = this.#current?.item;
				const history = current?.editor?.history.forward;
				const item =
					result.ok && result.value.outcome === 'claimed' ? result.value.item : undefined;
				if (!item || refilling.opened.some((opening) => consumed(item, opening))) {
					const advanced = current && onScreen !== current.assignmentId;
					if ((!refilling.again && !advanced) || this.#away || history) return;
					refilling.again = false;
					continue;
				}
				const known = [current?.assignmentId, ...held].includes(item.assignmentId);
				if (!item.writable || known || takenElsewhere(visit, item)) return;
				if ((this.#away || history) && !this.#openingOverview()) {
					this.#releaseAhead(visit.token, selection, [item]);
					return;
				}
				this.#list(visit, [...visit.reserved, item]);
				this.#trimQueue();
				if (this.#away) return;
			}
		} finally {
			visit.refilling = undefined;
		}
	}

	#list(visit: Visit, reserved: WorkspaceItem[]): void {
		visit.reserved = reserved;
		if (visit === this.#visit)
			this.upcoming = this.#away ? [] : reserved.map((entry) => entry.imageId);
	}

	#consumeReservation(item: Opening): void {
		const visit = this.#visit;
		visit.refilling?.opened.push({ assignmentId: item.assignmentId, imageId: item.imageId });
		this.#list(
			visit,
			visit.reserved.filter((entry) => !consumed(entry, item))
		);
	}

	#openingOverview(): boolean {
		return (
			this.#current?.item.variant === 'overview' && !!this.#current.pendingConfirm?.nextReservation
		);
	}

	/** Keep release requests alive across page exit. Live resizes use ordinary requests. */
	#releaseAhead(token: string, selection: WorkflowSelection, items: WorkspaceItem[]): void {
		this.#releases = Promise.all([
			this.#releases,
			...items.map(({ assignmentId, generation, imageId, taskId }) =>
				this.#api.releaseWork(
					{
						workspaceToken: token,
						generation,
						kind: kindOf(selection),
						item: { datasetId: selection.datasetId, taskId, imageId, assignmentId }
					},
					{ keepalive: this.#away }
				)
			)
		]);
	}

	/**
	 * The page is closing, or going into the back/forward cache: give up the
	 * items reserved ahead, so others can have them at once. The item on screen
	 * keeps its lease, because a reload opens it again (`leaveWork` would
	 * release that one too).
	 */
	pageHidden(): void {
		this.#away = true;
		// A queued transaction may never run after pagehide. A live sibling
		// can resume now, otherwise the next matching claim checks the marker.
		for (const { notice, reason } of this.#removing.values()) {
			rememberRemoval(notice, reason);
			this.#channel?.post(notice);
		}
		this.#releaseHiddenReservations();
	}

	#releaseHiddenReservations(): void {
		const visit = this.#visit;
		const selection = this.#active;
		const { reserved, token } = visit;
		// Any reserved Overview could already be on screen at the server. Wait for
		// the receipt to identify it before releasing the rest of the queue.
		if (this.#openingOverview()) {
			this.upcoming = [];
			return;
		}
		this.#list(visit, []);
		// The server may already have displayed the next lease even if the
		// combined receipt has not reached this tab yet.
		const opening = this.#current?.pendingConfirm?.nextReservation;
		if (selection && token)
			this.#releaseAhead(
				token,
				selection,
				reserved.filter((item) => item.assignmentId !== opening?.assignmentId)
			);
	}

	/** The page came back from the back/forward cache: fill the emptied queue again. */
	async pageRestored(): Promise<void> {
		this.#away = false;
		const visit = this.#visit;
		await this.#releases;
		const selection = this.#active;
		const current = this.#current;
		if (this.#visit !== visit || !selection || !current) return;
		this.#list(visit, visit.reserved);
		// A request the cache interrupted may have been refused for the old queue.
		if (visit.refilling) visit.refilling.again = true;
		else await this.#refill(visit, selection, current.item);
	}

	/**
	 * Read this lease's own device record, then restore it, offer a choice, or
	 * start clean. A failed read leaves the item uneditable until the user
	 * chooses (D12).
	 */
	async #protect(current: Current, draft: DraftState): Promise<void> {
		const slot = current.slot;
		if (!slot) return;
		draft.protection = 'reading';
		let stored: DraftRecord | undefined;
		try {
			do {
				stored = await this.#store().read(slot);
			} while (
				stored &&
				this.#current === current &&
				(await this.#resumeRemoval(slot.owner, stored))
			);
		} catch {
			if (this.draft === draft) {
				draft.protection = 'readFailed';
				this.status = copy.protection.title;
			}
			return;
		}
		if (this.draft !== draft || this.#current !== current) return;
		draft.protection = 'ready';
		if (!stored || this.#cleanup.has(deviceEntryId(stored))) return;
		const geometry = payloadContent(stored.payload);
		draft.deviceRevision = stored.revision;
		if (sameContent(geometry, draft.server)) return;
		if (stored.discoveryAttempt) {
			const id = deviceEntryId(stored);
			if (!this.stranded.some((entry) => entry.id === id))
				this.stranded = [
					...this.stranded,
					{
						id,
						origin: 'earlierSession',
						selection: { ...current.selection },
						imageId: current.item.imageId,
						object: slot.target.object,
						assignmentId: slot.target.assignmentId,
						generation: slot.target.generation,
						geometry,
						discoveryAttempt: stored.discoveryAttempt,
						device: { key: stored.key, revision: stored.revision }
					}
				];
			return;
		}
		const source = editSource(current.item);
		const found = itemContent(current.item, kindOf(current.selection));
		if (!found) return;
		if (stored.base === baseFingerprint(source, found.version, found.server)) {
			draft.beforeRestore = cloneContent(draft.local);
			draft.local = cloneContent(geometry);
			draft.sequence = 1;
			draft.deviceSequence = 1;
			draft.restored += 1;
			this.#scheduleSave(0);
		} else {
			draft.conflict = cloneContent(geometry);
		}
	}

	/** A retired lease cannot be used to retry this edit. Offer it for explicit recovery. */
	#strandUnsaved(current: Current): boolean {
		const draft = this.draft;
		if (!draft || !unsaved(draft)) return false;
		const slot = current.slot;
		if (!slot) return false;
		const key = draftKey(slot.owner, slot.target);
		// A takeover can finish a queued device write. Suspension cancels
		// unstarted writes and leaves the latest edit in memory instead.
		const pending = (!this.#suspended && this.#queuedWrites.get(current)) || current.writing;
		const device =
			pending?.sequence === draft.sequence ? { key, revision: pending.revision } : undefined;
		const id = device ? deviceEntryId(device) : `${key}#${++this.#strands}`;
		current.stranded = { sequence: draft.sequence, id };
		this.stranded = [
			...this.stranded,
			{
				id,
				device,
				origin: 'takeover',
				selection: { ...current.selection },
				imageId: slot.target.imageId,
				object: slot.target.object,
				assignmentId: slot.target.assignmentId,
				generation: slot.target.generation,
				geometry: cloneContent(draft.local),
				discoveryAttempt: current.discoveryAttempt
			}
		];
		return true;
	}

	/** This tab's lease is gone (another tab took over). Show where the item is now. */
	#leaseLost(current: Current): void {
		if (this.#current !== current) return;
		const lost = this.#strandUnsaved(current);
		this.#dropItem();
		this.status = lost ? copy.stranded.status : copy.takeover.movedAway;
		const epoch = this.#beginAcquire();
		void this.#enqueue(() => this.#acquire(epoch, 0));
	}

	/** A sibling can commit another write just after this object's first recovery scan. */
	#deviceStored(key: string): void {
		this.#deviceChanges += 1;
		const current = this.#current;
		const slot = current?.slot;
		const draft = this.draft;
		if (!current || !draft || !slot || this.#suspended) return;
		const [lower, upper] = objectKeyBounds(slot.owner, slot.target);
		if (key < lower || key > upper || key === draftKey(slot.owner, slot.target)) return;
		if (current.scan) {
			current.scan.changed = true;
		} else if (draft.recovery === 'done') {
			draft.recovery = 'scanning';
			void this.#enqueueInput(() => this.#recover(current));
		}
	}

	#receiveNotice(notice: WorkNotice): void {
		if (notice.origin !== this.#origin || notice.userId !== this.#owner) return;
		if (notice.type !== 'leaseTaken') {
			if (notice.type === 'draftStored' || notice.type === 'resumeRemoval')
				this.#deviceStored(notice.key);
			else this.#retired(notice);
			return;
		}
		if (this.#suspended) return;
		const visit = this.#visit;
		if (notice.previousAssignmentId !== notice.assignmentId)
			visit.taken.set(notice.previousAssignmentId, null);
		const known = visit.taken.get(notice.assignmentId);
		if (known === undefined || (known !== null && compareGenerations(known, notice.generation) < 0))
			visit.taken.set(notice.assignmentId, notice.generation);
		const remaining = visit.reserved.filter((item) => !takenElsewhere(visit, item));
		if (remaining.length !== visit.reserved.length) this.#list(visit, remaining);
		const current = this.#current;
		if (current && takenElsewhere(visit, current.item)) this.#leaseLost(current);
	}

	async #takeOver(
		epoch: number,
		visit: Visit,
		selection: WorkflowSelection,
		observed: WorkspaceItem
	): Promise<void> {
		const token = visit.token;
		if (!token) return;
		const session = this.#session;
		const result = await this.#api.takeOverWork({
			workspaceToken: token,
			generation: observed.generation,
			kind: kindOf(selection),
			item: {
				datasetId: selection.datasetId,
				taskId: observed.taskId,
				imageId: observed.imageId,
				assignmentId: observed.assignmentId
			}
		});
		if (session !== this.#session) return;
		// Record a transferred lease even if the user has moved on, so the
		// departure queued behind this command releases it.
		if (result.ok) visit.transferred.set(result.value.assignmentId, result.value.generation);
		if (result.ok && this.#owner) {
			this.#channel?.post({
				type: 'leaseTaken',
				origin: this.#origin,
				userId: this.#owner,
				assignmentId: result.value.assignmentId,
				generation: result.value.generation,
				previousAssignmentId: observed.assignmentId
			});
		}
		if (epoch !== this.#epoch) return;
		if (!result.ok) {
			if (result.failure.kind === 'rejected' && result.failure.envelope.code === 'conflict') {
				await this.#acquire(epoch, 0);
				if (epoch !== this.#epoch) return;
				const view = this.view;
				if (view.kind === 'readOnly') this.view = { ...view, takeover: { kind: 'lost' } };
				return;
			}
			const view = this.view;
			if (view.kind === 'readOnly') {
				this.view = { ...view, takeover: { kind: 'failed', failure: result.failure } };
			}
			return;
		}
		this.status = copy.takeover.done;
		// The server may replace the assignment: use both values it returned.
		await this.#display(
			epoch,
			selection,
			token,
			{
				...observed,
				assignmentId: result.value.assignmentId,
				generation: result.value.generation
			},
			copy.takeover.done
		);
	}

	/**
	 * Display `current` again to learn its revision. `lost` means the server
	 * no longer gives this tab the lease; if the item is on screen, the view
	 * moves to where it is now.
	 */
	async #redisplay(current: Current): Promise<{ item?: WorkspaceItem; lost: boolean }> {
		const result = await this.#api.displayWork(this.#targetOf(current));
		if (this.#session !== current.session) return { lost: true };
		if (!result.ok) {
			const lost =
				result.failure.kind === 'rejected' && result.failure.envelope.code === 'conflict';
			if (lost) this.#leaseLost(current);
			return { lost };
		}
		if (this.#current !== current) {
			// A confirmed same-account departure still flushes earlier drafts against their
			// displayed originals. A different baseline remains recoverable on this device.
			return baselineOf(current.item) === baselineOf(result.value)
				? { item: result.value, lost: false }
				: { lost: true };
		}
		current.revision = result.value.revision;
		current.stale = false;
		// The revision is never newer than what the user sees: objects that changed
		// meanwhile are shown first, and a decision made on the old ones is refused.
		if (baselineOf(result.value) !== baselineOf(current.item)) this.#rebase(current, result.value);
		// A tab that lost this object may have written its own lease's record
		// since. Awaited, so a confirmation queued behind sees the outcome.
		await this.#recover(current);
		return { item: result.value, lost: false };
	}

	/** Adopt a fresh projection of the same item, keeping edits the server lacks. */
	#rebase(current: Current, item: WorkspaceItem): void {
		current.item = item;
		const draft = this.draft;
		const found = itemContent(item, kindOf(current.selection));
		if (!draft || !found) return;
		draft.original = found.original;
		draft.server = found.server;
		draft.local = onto(
			cloneContent(draft.sequence <= draft.serverSequence ? found.server : draft.local),
			item
		);
		const view = this.view;
		if (view.kind === 'claimed') this.view = { ...view, item };
	}

	/** The current revision, displaying again first if a committed command changed it. */
	async #revision(current: Current): Promise<string | undefined> {
		if (!current.stale) return current.revision;
		const { item } = await this.#redisplay(current);
		return item?.revision;
	}

	#scheduleSave(delay: number): void {
		const current = this.#current;
		const draft = this.draft;
		if (!current || !draft) return;
		if (
			current.item.variant === 'overview' &&
			kindOf(current.selection) === 'annotation' &&
			current.item.editor?.conversion &&
			!current.item.editor.capabilities.includes('saveDraft')
		)
			return;
		this.#cancelSave?.();
		this.#cancelSave = this.#scheduler.after(delay, () => {
			this.#cancelSave = undefined;
			void this.#enqueueInput(() => this.#saveOnce(current, draft));
		});
	}

	/**
	 * Send the latest edit, or resend the unanswered one unchanged. The
	 * answer updates the screen only while `current` is still on it; a late
	 * acknowledgement raises `serverSequence` but never replaces newer edits.
	 */
	async #saveOnce(current: Current, draft: DraftState): Promise<void> {
		if (current.session !== this.#session) return;
		if (draft.protection === 'reading' || draft.protection === 'readFailed' || draft.conflict)
			return;
		if (
			current.item.variant === 'overview' &&
			kindOf(current.selection) === 'annotation' &&
			current.item.editor?.conversion &&
			!current.item.editor.capabilities.includes('saveDraft')
		)
			return;
		const onScreen = () => this.#current === current && this.draft === draft;
		let pending = current.pendingSave;
		if (!pending) {
			if (draft.sequence <= draft.serverSequence) return;
			const revision = await this.#revision(current);
			if (current.session !== this.#session) return;
			if (!revision) {
				if (onScreen() && draft.serverStatus !== 'failed') draft.serverStatus = 'unreachable';
				this.#retrySaveLater(current, draft);
				return;
			}
			const geometry = cloneContent(draft.local);
			pending = {
				body: {
					target: this.#targetOf(current),
					expectedRevision: revision,
					operationId: this.#newOperationId(),
					intent: saveIntent(geometry)
				},
				sequence: draft.sequence,
				geometry,
				deviceRevision:
					draft.deviceSequence === draft.sequence
						? draft.deviceRevision
						: current.writing?.sequence === draft.sequence
							? current.writing.revision
							: undefined
			};
			current.pendingSave = pending;
		}
		if (onScreen()) draft.serverStatus = 'saving';
		this.#carrying += 1;
		const result = await this.#api.workCommand(pending.body).finally(() => (this.#carrying -= 1));
		const committed =
			result.ok &&
			result.value.outcome === 'committed' &&
			result.value.receipt.operationId === pending.body.operationId;
		// The old answer may settle its own edit, never the replacement visit.
		if (committed)
			void this.#discardDeviceRecord(current, draft, pending.sequence, pending.deviceRevision);
		if (current.session !== this.#session) return;
		if (current.pendingSave === pending) current.pendingSave = undefined;
		if (committed) {
			current.stale = true;
			current.saveAttempts = 0;
			if (pending.sequence > draft.serverSequence) {
				draft.serverSequence = pending.sequence;
				draft.server = cloneContent(pending.geometry);
			}
			if (!onScreen()) return;
			draft.serverStatus = 'idle';
			draft.serverFailure = undefined;
			if (
				draft.sequence <= draft.serverSequence &&
				this.view.kind === 'claimed' &&
				this.view.confirmation.kind === 'unsaved'
			) {
				this.#setConfirmation({ kind: 'idle' });
			}
			if (draft.sequence > draft.serverSequence) {
				// Newer edits wait on the device; rewrite their record against the new server content.
				this.#persist();
				this.#scheduleSave(serverSaveDelay);
			} else if (
				this.#visit.reserved.length &&
				!this.#sending() &&
				this.isActive(current.selection)
			) {
				// Autosave invalidates the revision. Refresh it in the command lane
				// while the user is still editing, before they ask to advance.
				await this.#redisplay(current);
			}
			return;
		}
		if (!onScreen()) return;
		if (result.ok) {
			draft.serverStatus = 'failed';
			draft.serverFailure =
				result.value.outcome === 'blocked'
					? { kind: 'blocked', reason: result.value.reason }
					: { kind: 'unexpected', status: 200 };
			return;
		}
		const { failure } = result;
		if (outcomeUnknown(failure)) {
			// Keep the command: the retry resends it unchanged with its operation ID.
			current.pendingSave = pending;
			draft.serverStatus = 'unreachable';
			this.#retrySaveLater(current, draft);
			return;
		}
		if (failure.kind === 'rejected' && failure.envelope.code === 'conflict') {
			// Not recorded: the revision or lease moved. Learn which, then try once more.
			const { item } = await this.#redisplay(current);
			if (!item || !onScreen()) return;
			this.#rebase(current, item);
			current.saveAttempts += 1;
			if (current.saveAttempts <= 2) {
				this.#scheduleSave(0);
				return;
			}
		}
		draft.serverStatus = 'failed';
		draft.serverFailure = failure;
	}

	/**
	 * Save every edit now, the unanswered one first. Resolves to whether the
	 * server has them all.
	 */
	async #flush(current: Current, draft: DraftState): Promise<boolean> {
		while (draft.sequence > draft.serverSequence) {
			const before = draft.serverSequence;
			await this.#saveOnce(current, draft);
			if (draft.serverSequence === before) return false;
		}
		return true;
	}

	#retrySaveLater(current: Current, draft: DraftState): void {
		if (this.#current !== current || this.draft !== draft) return;
		current.saveAttempts += 1;
		this.#cancelSave?.();
		this.#cancelSave = this.#scheduler.after(retryDelay(Math.min(current.saveAttempts, 4)), () => {
			this.#cancelSave = undefined;
			void this.#enqueueInput(() => this.#saveOnce(current, draft));
		});
	}

	#nextRevision(): string {
		this.#writes += 1;
		return `${this.#writer}:${this.#writes}`;
	}

	/** Write the latest edits to this device now; writes are serialized and coalesced. */
	#persist(): void {
		const draft = this.draft;
		const current = this.#current;
		if (!draft || !current?.slot || draft.protection !== 'ready' || !unsaved(draft)) return;
		if (current.writing?.sequence === draft.sequence) return;
		this.#queuedWrites.set(current, {
			draft,
			sequence: draft.sequence,
			revision: this.#nextRevision()
		});
		if (!this.#writing) void this.#writeLoop();
	}

	async #writeLoop(): Promise<void> {
		this.#writing = true;
		try {
			// A later edit can replace the queued write while this transaction
			// is in flight. Its revision follows it through recovery or discard.
			for (const [current, queued] of this.#queuedWrites) {
				this.#queuedWrites.delete(current);
				const { draft, sequence, revision } = queued;
				const slot = current.slot;
				if (!slot || draft.protection !== 'ready' || !unsaved(draft) || draft.sequence !== sequence)
					continue;
				const source = editSource(current.item);
				const found = itemContent(current.item, kindOf(current.selection));
				const marker = current.discoveryAttempt;
				if (
					marker &&
					!marker.operationId &&
					(draft.local.kind !== 'overview' ||
						!draft.local.changes.some(
							(change) => change.kind === 'add' && change.annotationId === marker.next
						))
				)
					current.discoveryAttempt = undefined;
				const record: DraftRecord = {
					schema: draftSchema,
					key: draftKey(slot.owner, slot.target),
					owner: slot.owner,
					target: slot.target,
					base: baseFingerprint(source, found?.version ?? null, draft.server),
					revision,
					updatedAt: this.#now(),
					payload: payloadFor(cloneContent(draft.local)),
					...(current.discoveryAttempt && { discoveryAttempt: current.discoveryAttempt })
				};
				draft.device = 'writing';
				current.writing = { sequence, revision: record.revision };
				if (current.pendingSave?.sequence === sequence)
					current.pendingSave.deviceRevision = revision;
				try {
					await this.#store().write(record);
				} catch {
					draft.device = 'failed';
					if (this.#current === current && unsaved(draft) && !this.#queuedWrites.has(current)) {
						this.status = copy.device.failedStatus;
						this.#retryDeviceLater(current, draft);
					}
					continue;
				} finally {
					current.writing = undefined;
				}
				// Complete bookkeeping for the original lease before retiring its writer.
				// The interrupted edit and this device record are now the same recovery entry.
				draft.deviceRevision = record.revision;
				draft.deviceSequence = sequence;
				this.#deviceStored(record.key);
				this.#channel?.post({
					type: 'draftStored',
					...record.owner,
					key: record.key,
					revision: record.revision
				});
				if (current.stranded?.id === deviceEntryId(record))
					this.#settleRecovery(current.stranded.id, 'device');
				if (this.#current !== current || this.draft !== draft) continue;
				this.#deviceAttempts = 0;
				draft.device = 'idle';
			}
		} finally {
			this.#writing = false;
			this.#wakeIdle();
		}
	}

	#retryDeviceLater(current: Current, draft: DraftState): void {
		this.#deviceAttempts += 1;
		this.#cancelDeviceRetry?.();
		this.#cancelDeviceRetry = this.#scheduler.after(
			retryDelay(Math.min(this.#deviceAttempts, 4)),
			() => {
				this.#cancelDeviceRetry = undefined;
				if (this.#current === current && this.draft === draft) this.#persist();
			}
		);
	}

	#beginRemoval(owner: DraftSlot['owner'], key: string, revision: string, reason: Removal): void {
		const notice: DraftNotice = { type: 'resumeRemoval', ...owner, key, revision };
		this.#removing.set(deviceEntryId(notice), { notice, reason });
		if (this.#away) {
			rememberRemoval(notice, reason);
			this.#channel?.post(notice);
		}
	}

	#finishRemoval(record: DeviceRevision): void {
		this.#removing.delete(deviceEntryId(record));
		rememberRemoval(record);
	}

	/** Re-read after a successful compare-and-delete, including a concurrent replacement. */
	async #resumeRemoval(owner: DraftSlot['owner'], record: DeviceRevision): Promise<boolean> {
		const reason = interruptedRemoval(record);
		if (!reason || this.#removing.has(deviceEntryId(record))) return false;
		const { key, revision } = record;
		if (await this.#removeRecord(owner, key, revision)) return true;
		if (reason === 'saved') this.#retryRemoval(owner, key, revision, 1);
		else this.#finishRemoval(record);
		return false;
	}

	#retired(notice: DraftNotice): void {
		const id = deviceEntryId(notice);
		if (notice.type === 'cleanupPending') this.#cleanup.set(id, notice.userId);
		else {
			this.#cleanup.delete(id);
			this.#finishRemoval(notice);
		}
		this.#settleRecovery(id, 'removed');
	}

	#retireRecord(owner: DraftSlot['owner'], key: string, revision: string, pending = false): void {
		const notice: DraftNotice = {
			type: pending ? 'cleanupPending' : 'draftRemoved',
			...owner,
			key,
			revision
		};
		this.#retired(notice);
		this.#channel?.post(notice);
	}

	async #removeRecord(owner: DraftSlot['owner'], key: string, revision: string): Promise<boolean> {
		const remove = () => this.#store().remove(key, revision);
		try {
			// A transaction can abort or its connection can close. Retry in a
			// fresh transaction, still comparing the exact revision under lock.
			await remove().catch(remove);
		} catch {
			return false;
		}
		// Either the deletion committed or this revision was already gone.
		this.#retireRecord(owner, key, revision);
		return true;
	}

	async #removeSaved(
		owner: DraftSlot['owner'],
		key: string,
		revision: string,
		attempt = 1
	): Promise<void> {
		if (await this.#removeRecord(owner, key, revision)) return;
		this.#retryRemoval(owner, key, revision, attempt);
	}

	#retryRemoval(owner: DraftSlot['owner'], key: string, revision: string, attempt: number): void {
		// Server success is final even when this device cannot delete its
		// copy. Keep it out of recovery and retry without touching later edits.
		if (attempt === 1) {
			rememberRemoval({ key, revision }, 'saved');
			this.#retireRecord(owner, key, revision, true);
		}
		this.#scheduler.after(retryDelay(Math.min(attempt, 4)), () => {
			if (this.#cleanup.has(deviceEntryId({ key, revision })))
				void this.#removeSaved(owner, key, revision, attempt + 1);
		});
	}

	#settleRecovery(id: string, state: 'device' | 'removed' | 'pending' | 'failed'): void {
		if (state === 'removed') this.#current?.scan?.removed.add(id);
		function settle(entries: StrandedInput[]): StrandedInput[] {
			if (!entries.some((entry) => entry.id === id)) return entries;
			if (state === 'removed') return entries.filter((entry) => entry.id !== id);
			return entries.map((entry) => {
				if (entry.id !== id) return entry;
				return state === 'device'
					? { ...entry, origin: 'earlierSession' }
					: { ...entry, discard: state };
			});
		}
		this.stranded = settle(this.stranded);
		this.#interrupted = settle(this.#interrupted);
	}

	/**
	 * Delete the device record once its writes finish, if it is still the one
	 * last written and holds nothing newer than edit generation `covers`.
	 * A newer edit stays on the device: it is offered as a choice when this
	 * object opens again. Resolves to whether nothing newer was kept.
	 */
	async #discardDeviceRecord(
		current: Current,
		draft: DraftState | undefined,
		covers = draft?.sequence ?? 0,
		savedRevision?: string
	): Promise<boolean> {
		const slot = current.slot;
		if (!slot || !draft) return true;
		if (current.stranded && current.stranded.sequence <= covers)
			this.#settleRecovery(current.stranded.id, 'removed');
		const key = draftKey(slot.owner, slot.target);
		const pending =
			savedRevision ??
			(current.writing && current.writing.sequence <= covers
				? current.writing.revision
				: draft.deviceSequence <= covers
					? draft.deviceRevision
					: undefined);
		if (pending) this.#beginRemoval(slot.owner, key, pending, 'saved');
		await this.#deviceIdle();
		// If another write already replaced the saved record, only retire its
		// old row in any tab that read it before the replacement.
		if (pending && pending !== draft.deviceRevision) this.#retireRecord(slot.owner, key, pending);
		if (draft.deviceSequence > covers) return false;
		const revision = draft.deviceRevision;
		if (revision) {
			if (revision !== pending) this.#beginRemoval(slot.owner, key, revision, 'saved');
			await this.#removeSaved(slot.owner, key, revision);
		}
		return draft.sequence <= covers;
	}

	#confirmIntent(
		current: Current,
		draft: DraftState | undefined,
		decision: Decision
	): AnnotationIntent | undefined {
		const local = draft?.local;
		const changed = !!draft && !!local && !sameContent(local, draft.original);
		switch (decision.kind) {
			case 'deleteCompanionBox':
				return {
					kind: 'confirm',
					changes: [
						{
							kind: 'remove',
							annotationId: decision.annotationId,
							expectedVersion: decision.expectedVersion
						}
					]
				};
			case 'saveDiscovery': {
				const change =
					local?.kind === 'overview' &&
					local.changes.find((entry) => entry.annotationId === decision.localId);
				return change ? discoveryCommand(current.item, change) : undefined;
			}
			case 'revisitGuide':
			case 'reconcileCompanion':
				return decision;
			case 'previous':
			case 'forward':
				return { kind: decision.kind };
			case 'deleteSuggestion':
				return { kind: 'confirmSuggestionDeletion' };
			case 'exclude':
				return {
					kind: 'resolveGuide',
					disposition: { kind: 'exclude', reason: decision.reason, note: decision.note },
					reconcileVersion: this.#reconcileVersion(current)
				};
			case 'skip': {
				// Skip saves partial work, a return to the original included, and releases
				// the item. A reviewer's skip carries nothing: their proposal is saved first.
				const synced = !changed && !!draft && sameContent(draft.local, draft.server);
				if (kindOf(current.selection) === 'review' || !local || synced) {
					return { kind: 'skip', draft: null };
				}
				const save = saveIntent(cloneContent(local));
				return { kind: 'skip', draft: save.kind === 'saveDraft' ? save.draft : null };
			}
			case 'confirm':
				break;
		}
		if (local?.kind === 'review') {
			// A comment alone never rejects (REV-16); approval sends no comment.
			return local.changes.length === 0
				? { kind: 'approveUnchanged' }
				: { kind: 'submitCorrection', changes: local.changes, comment: local.comment };
		}
		if (local?.kind === 'overview') return { kind: 'confirm', changes: local.changes };
		const source = editSource(current.item);
		if (source?.kind === 'migration' && local && isGeometry(local)) {
			return {
				kind: 'resolveGuide',
				disposition: { kind: 'skeleton', geometry: cloneContent(local) },
				reconcileVersion: this.#reconcileVersion(current)
			};
		}
		if (source?.kind === 'prelabel') {
			return {
				kind: 'confirmSuggestion',
				annotationId: this.#newOperationId(),
				geometry: changed && local && isGeometry(local) ? cloneContent(local) : null
			};
		}
		if (source?.kind === 'annotation' && changed && local && isGeometry(local)) {
			const annotation = current.item.editor?.annotations.find(
				(entry) => entry.annotationId === source.annotationId
			);
			if (annotation) {
				return {
					kind: 'confirm',
					changes: [
						{
							kind: 'edit',
							annotationId: annotation.annotationId,
							expectedVersion: annotation.version,
							geometry: cloneContent(local)
						}
					]
				};
			}
		}
		return { kind: 'confirm', changes: [] };
	}

	/** A changed guide is resolved against the version the user saw. */
	#reconcileVersion(current: Current): number | null {
		const guide = current.item.editor?.guide;
		return guide?.requiresReconciliation ? guide.annotation.version : null;
	}

	/** Leave the item on screen and open the next one (a review decision, a skip). */
	async #advance(
		epoch: number,
		current: Current,
		announce: string,
		status: string,
		boundary = false
	) {
		if (this.#current !== current || epoch !== this.#epoch) return;
		this.#dropItem();
		const selection = this.#active;
		if (!selection) return;
		this.status = status;
		const next = this.#beginAcquire();
		this.view = { kind: 'acquiring' };
		if (boundary) void this.#boundary(selection, current.token);
		await this.#acquire(next, 0, announce);
	}

	async #confirm(
		epoch: number,
		current: Current,
		operationId: string,
		decision: Decision,
		seen: { baseline: string; local: WorkContent | undefined }
	): Promise<void> {
		if (this.#current !== current) return;
		const draft = this.draft;
		// Neither history nor a reviewer's skip carries a draft: every edit is saved
		// before the lease goes (REV-18), or the item stays where it is.
		const carries =
			concludes(decision) ||
			(decision.kind === 'skip' && kindOf(current.selection) === 'annotation');
		if (!carries && draft) {
			const saved = await this.#flush(current, draft);
			if (this.#current !== current) return;
			if (!saved) {
				this.#setConfirmation({ kind: 'unsaved' });
				return;
			}
		}
		// The revision covers the whole image, so reserving or deciding a neighbouring
		// object refuses this one too. What was decided on is compared again before
		// the decision is sent a second time.
		const exactOverview =
			decision.kind === 'deleteCompanionBox' ||
			decision.kind === 'saveDiscovery' ||
			decision.kind === 'revisitGuide' ||
			decision.kind === 'reconcileCompanion' ||
			(current.item.variant === 'overview' &&
				!!current.item.editor?.guide &&
				(decision.kind === 'confirm' || decision.kind === 'exclude'));
		if (
			await this.#decideOnce(
				epoch,
				current,
				operationId,
				decision,
				seen,
				exactOverview,
				exactOverview
			)
		)
			return;
		if (this.#current !== current) return;
		await this.#decideOnce(epoch, current, this.#newOperationId(), decision, seen, true);
	}

	/** Resolves to `false` when the server refused a stale revision and `last` is not set. */
	async #decideOnce(
		epoch: number,
		current: Current,
		operationId: string,
		decision: Decision,
		seen: { baseline: string; local: WorkContent | undefined },
		last: boolean,
		displayedRevision = false
	): Promise<boolean> {
		const draft = this.draft;
		const revision = displayedRevision ? current.item.revision : await this.#revision(current);
		if (this.#current !== current || epoch !== this.#epoch) return true;
		if (!revision) {
			this.#setConfirmation({ kind: 'failed', failure: { kind: 'unreachable' } });
			return true;
		}
		// Appended placements cannot change the command captured by decide().
		const compared =
			decision.kind === 'saveDiscovery' &&
			draft?.local.kind === 'overview' &&
			seen.local?.kind === 'overview'
				? {
						kind: 'overview' as const,
						changes: draft.local.changes.slice(0, seen.local.changes.length)
					}
				: draft?.local;
		if (
			concludes(decision) &&
			(baselineOf(current.item) !== seen.baseline ||
				(!!compared && !!seen.local && !sameContent(compared, seen.local)))
		) {
			this.#setConfirmation({ kind: 'conflict' });
			return true;
		}
		const intent = this.#confirmIntent(current, draft, decision);
		if (!intent) {
			this.#setConfirmation({ kind: 'conflict' });
			return true;
		}
		const body: AnnotationCommand = {
			target: this.#targetOf(current),
			expectedRevision: revision,
			operationId,
			intent
		};
		const reserved = this.#visit.reserved[0];
		const expected = expectedOutcome(intent, current.item.variant);
		if (
			reserved &&
			(expected === 'confirmed' || expected === 'reviewed') &&
			!current.item.editor?.history.forward
		) {
			const { imageId, assignmentId, generation } = reserved;
			body.nextReservation = { imageId, assignmentId, generation };
		}
		if (draft && (draft.recovery === 'failed' || draft.recovery === 'scanning')) {
			// A scan failed or a newer device write still needs checking.
			this.#setConfirmation({ kind: 'idle' });
			return true;
		}
		if (decision.kind === 'saveDiscovery') {
			if (!draft) return true;
			const local = draft.local;
			if (local.kind !== 'overview') return true;
			const saving = local.changes.find((change) => change.annotationId === decision.localId);
			const rapid =
				saving &&
				rapidDiscovery(
					current.item,
					{ kind: 'overview', changes: [saving] },
					{ kind: 'overview', changes: local.changes.slice(0, 2) }
				);
			const attempt = { saving: decision.localId, next: decision.next ?? rapid?.next, operationId };
			const persisted = await this.#rememberDiscovery(current, draft, attempt);
			if (this.#current !== current || epoch !== this.#epoch) return true;
			if (!persisted) {
				current.discoveryAttempt = undefined;
				this.#setConfirmation({ kind: 'discoveryNotSent' });
				return true;
			}
			current.discoveryAttempt = attempt;
		}
		current.pendingConfirm = body;
		current.pendingDecision = decision.kind;
		current.confirmCovers = draft?.sequence ?? 0;
		await this.#send(epoch, current, body, last);
		return last || this.#current !== current || !current.stale || !this.#sending();
	}

	/** Keep the prior discovery and its intended next click together before a write can commit. */
	async #rememberDiscovery(current: Current, draft: DraftState, attempt: DiscoveryAttempt) {
		// The user may explicitly save one object after declining device protection.
		if (draft.protection === 'declined') return !attempt.next;
		if (draft.protection !== 'ready') return false;
		current.discoveryAttempt = attempt;
		// The placement may already be durable. Give the marker its own write
		// sequence and use the same serialized writer as every other draft.
		draft.sequence += 1;
		const sequence = draft.sequence;
		this.#persist();
		await this.#deviceIdle();
		return this.#current === current && draft.deviceSequence >= sequence;
	}

	#sending(): boolean {
		return this.view.kind === 'claimed' && this.view.confirmation.kind === 'sending';
	}

	// Check the reserved slot while the decision is in flight. Only the empty
	// case can skip the normal restore path, and only for the exact displayed
	// lease and object. Errors and recoverable records use the full checks.
	async #emptyReservation(
		selection: WorkflowSelection,
		next: AnnotationCommand['nextReservation']
	) {
		if (!next) return;
		const item = this.#visit.reserved.find((r) => r.assignmentId === next.assignmentId);
		if (!item) return;
		const slot = this.#slotFor(selection, item);
		if (!slot) return;
		try {
			const store = this.#store();
			const [saved, others] = await Promise.all([store.read(slot), store.others(slot)]);
			if (!saved && !others.length) return draftKey(slot.owner, slot.target);
		} catch {
			return;
		}
	}

	/**
	 * Send a decision, first time or again, and act on its answer. Unless
	 * `last`, a conflict is left to the caller, with the decision still sending.
	 */
	async #send(
		epoch: number,
		current: Current,
		body: AnnotationCommand,
		last = true
	): Promise<void> {
		if (this.#current !== current) return;
		const draft = this.draft;
		const kind = current.pendingDecision;
		// The confirmation carries the full content; an unanswered draft save is moot.
		current.pendingSave = undefined;
		this.#setConfirmation({ kind: 'sending', operationId: body.operationId, decision: kind });
		this.#carrying += 1;
		const deviceChanges = this.#deviceChanges;
		let checkedEmpty: string | undefined;
		if (body.nextReservation) {
			void this.#emptyReservation(current.selection, body.nextReservation).then((key) => {
				checkedEmpty = key;
			});
		}
		const result = await this.#api.workCommand(body).finally(() => (this.#carrying -= 1));
		const outcome = result.ok ? result.value : undefined;
		// Check the receipt before any branch can retire a draft, consume
		// a reservation or change the current visit. A mismatch leaves the
		// outcome unknown, so Retry must send the original command unchanged.
		if (
			outcome &&
			outcome.outcome !== 'blocked' &&
			(outcome.receipt.operationId !== body.operationId ||
				outcome.outcome !== expectedOutcome(body.intent, current.item.variant))
		) {
			if (this.#current === current && epoch === this.#epoch && current.session === this.#session)
				this.#unanswered(body);
			return;
		}
		if (current.session !== this.#session) {
			if (
				outcome?.outcome === 'confirmed' ||
				outcome?.outcome === 'reviewed' ||
				(outcome?.outcome === 'committed' && body.intent.kind === 'skip')
			)
				void this.#discardDeviceRecord(current, draft, current.confirmCovers);
			return;
		}
		if (
			current.discoveryAttempt?.operationId === body.operationId &&
			outcome?.outcome === 'committed'
		) {
			if (this.#current !== current || epoch !== this.#epoch) return;
			const id = outcome.discoveryId;
			if (
				!id ||
				(body.intent.kind !== 'createDiscovery' &&
					(!('annotationId' in body.intent) || body.intent.annotationId !== id))
			) {
				this.#unanswered(body);
				return;
			}
			current.discoveryReceipt = id;
			await this.#finishDiscovery(epoch, current, body);
			return;
		}

		if (outcome && outcome.outcome !== 'blocked') {
			current.pendingConfirm = undefined;
			current.pendingDecision = undefined;
		}
		if (outcome?.outcome === 'confirmed' || outcome?.outcome === 'reviewed') {
			// A required follow-up pass says what remains, not what the reviewer submitted.
			const announce =
				outcome.outcome === 'confirmed'
					? copy.confirmed
					: body.intent.kind === 'submitCorrection'
						? copy.decisions.corrected
						: copy.decisions.approved;
			const displayed =
				outcome.outcome === 'reviewed'
					? outcome.displayedNext
					: outcome.displayed && outcome.next.outcome === 'claimed'
						? outcome.next.item
						: undefined;
			const reserved = body.nextReservation;
			// A terminal Overview can come from farther back in the queue or
			// outside it. The displayed projection identifies the consumed lease.
			const promoted =
				displayed &&
				reserved &&
				current.item.variant === 'overview' &&
				displayed.assignmentId !== reserved.assignmentId &&
				displayed.imageId !== reserved.imageId &&
				displayed.imageId !== current.item.imageId &&
				!!displayed.editor &&
				!!displayed.editor.review === (kindOf(current.selection) === 'review');
			// A Review decision can display the next retained visit even
			// without a prefetch hint. Reacquiring could skip that visit.
			const forward =
				outcome.outcome === 'reviewed' &&
				current.item.editor?.history.forward &&
				!!displayed?.editor?.review &&
				displayed.assignmentId !== current.item.assignmentId;
			if (
				displayed &&
				displayed.writable &&
				displayed.taskId === current.item.taskId &&
				displayed.variant === current.item.variant &&
				(forward ||
					promoted ||
					(reserved &&
						displayed.assignmentId === reserved.assignmentId &&
						displayed.generation === reserved.generation &&
						displayed.imageId === reserved.imageId))
			) {
				void this.#discardDeviceRecord(current, draft, current.confirmCovers);
				if (this.#current !== current || epoch !== this.#epoch) return;
				this.#beginAcquire();
				this.#consumeReservation(displayed);
				void this.#boundary(current.selection, current.token);
				await this.#openDisplayed(
					current.selection,
					current.token,
					displayed,
					announce,
					this.#deviceChanges === deviceChanges ? checkedEmpty : undefined
				);
				return;
			}
			if (outcome.outcome === 'reviewed') {
				void this.#discardDeviceRecord(current, draft, current.confirmCovers);
				await this.#advance(epoch, current, announce, copy.decisions.next(announce), true);
				return;
			}
		}
		if (outcome?.outcome === 'confirmed') {
			// The receipt is final. Acquiring the next item never undoes it. Only
			// the device record the confirmation covers is deleted; a newer one stays.
			void this.#discardDeviceRecord(current, draft, current.confirmCovers).then((covered) => {
				if (!covered && current.session === this.#session) this.status = copy.laterEditKept;
			});
			if (this.#current !== current || epoch !== this.#epoch) return;
			this.#dropItem();
			const selection = this.#active;
			if (!selection) return;
			this.status = copy.confirmedNext;
			const next = this.#beginAcquire();
			this.view = { kind: 'acquiring' };
			const terminal = outcome.next.outcome !== 'claimed';
			const ranking = this.#boundary(selection, current.token, terminal);
			if (terminal && (await this.#resume(next, ranking)) === obsolete) return;
			await this.#show(next, selection, current.token, outcome.next, 0, copy.confirmed);
			return;
		}
		if (
			outcome?.outcome === 'committed' &&
			current.item.variant === 'overview' &&
			(body.intent.kind === 'revisitGuide' ||
				body.intent.kind === 'reconcileCompanion' ||
				body.intent.kind === 'resolveGuide')
		) {
			if (this.#current !== current || epoch !== this.#epoch) return;
			await this.#discardDeviceRecord(current, draft, current.confirmCovers);
			if (this.#current !== current || epoch !== this.#epoch) return;
			const announce =
				body.intent.kind === 'revisitGuide'
					? copy.discovery.revisited
					: body.intent.kind === 'resolveGuide'
						? copy.discovery.resolved
						: copy.discovery.reconciled;
			await this.#display(epoch, current.selection, current.token, current.item, announce);
			return;
		}
		if (outcome?.outcome === 'committed') {
			// A skip: partial work is saved with it and the item is released.
			void this.#discardDeviceRecord(current, draft, current.confirmCovers);
			await this.#advance(epoch, current, copy.decisions.skipped, copy.decisions.skipping);
			return;
		}
		if (outcome?.outcome === 'navigated') {
			if (this.#current !== current || epoch !== this.#epoch) return;
			const selection = this.#active;
			if (!selection) return;
			const { item } = outcome.target;
			this.#dropItem();
			this.status = copy.decisions.opening;
			const next = this.#beginAcquire();
			this.view = { kind: 'acquiring' };
			await this.#display(
				next,
				selection,
				current.token,
				{
					...current.item,
					imageId: item.imageId,
					assignmentId: item.assignmentId,
					generation: outcome.target.generation
				},
				kind === 'previous' ? copy.decisions.previous : copy.decisions.forward
			);
			return;
		}
		if (this.#current !== current) return;
		if (outcome) {
			current.discoveryAttempt = undefined;
			current.pendingConfirm = undefined;
			current.pendingDecision = undefined;
			this.#setConfirmation(
				outcome.outcome === 'blocked'
					? { kind: 'blocked', reason: outcome.reason }
					: { kind: 'failed', failure: { kind: 'unexpected', status: 200 } }
			);
			return;
		}
		if (result.ok) return;
		const { failure } = result;
		if (outcomeUnknown(failure)) {
			this.#unanswered(body);
			return;
		}
		current.pendingConfirm = undefined;
		current.pendingDecision = undefined;
		current.discoveryAttempt = undefined;
		if (failure.kind === 'rejected' && failure.envelope.code === 'conflict') {
			current.stale = true;
			if (last) this.#setConfirmation({ kind: 'conflict', envelope: failure.envelope });
			return;
		}
		this.#setConfirmation({ kind: 'failed', failure });
	}

	#unanswered(body: AnnotationCommand): void {
		this.#setConfirmation({
			kind: 'unreachable',
			operationId: body.operationId,
			decided:
				body.intent.kind === 'resolveGuide' && body.intent.disposition.kind === 'exclude'
					? 'exclude'
					: body.intent.kind
		});
	}

	async #finishDiscovery(epoch: number, current: Current, body: AnnotationCommand): Promise<void> {
		const draft = this.draft;
		const attempt = current.discoveryAttempt;
		if (
			this.#current !== current ||
			this.#epoch !== epoch ||
			!attempt ||
			draft?.local.kind !== 'overview' ||
			!current.discoveryReceipt
		)
			return;
		const result = await this.#api.displayWork(this.#targetOf(current));
		if (this.#current !== current || epoch !== this.#epoch) return;
		if (!result.ok) {
			if (result.failure.kind === 'rejected' && result.failure.envelope.code === 'conflict')
				this.#leaseLost(current);
			else this.#setConfirmation({ kind: 'refreshDiscovery' });
			return;
		}
		const item = result.value;
		if (
			item.assignmentId !== current.item.assignmentId ||
			item.generation !== current.item.generation ||
			item.imageId !== current.item.imageId ||
			item.taskId !== current.item.taskId ||
			item.variant !== 'overview' ||
			!item.writable ||
			item.editor?.guide
		) {
			this.#leaseLost(current);
			return;
		}
		const found = itemContent(item, 'annotation');
		if (found?.server.kind !== 'overview' || !item.editor?.conversion) {
			this.#setConfirmation({ kind: 'refreshDiscovery' });
			return;
		}
		// A successful HTTP read may still describe a different snapshot.
		// Consume the staged placement only when this view reflects the receipt.
		const recorded = item.editor.conversion.discoveries.find(
			(entry) => entry.annotationId === current.discoveryReceipt
		);
		const visible =
			body.intent.kind === 'removeDiscovery'
				? !recorded
				: !!recorded &&
					(body.intent.kind !== 'editDiscovery' || recorded.version > body.intent.expectedVersion);
		// Placements can arrive during either the command or the following display read.
		const leftover = draft.local.changes.filter((change) => change.annotationId !== attempt.saving);
		if (
			!visible ||
			(attempt.next && !rememberedPlacement(item, draft.local, attempt.next)) ||
			leftover.some((change) => change.kind !== 'add' || !discoveryCommand(item, change))
		) {
			this.#setConfirmation({ kind: 'refreshDiscovery' });
			return;
		}
		current.pendingConfirm = undefined;
		current.pendingDecision = undefined;
		current.discoveryAttempt = leftover[0] ? { next: leftover[0].annotationId } : undefined;
		current.discoveryReceipt = undefined;
		current.item = item;
		current.revision = item.revision;
		current.stale = false;
		draft.original = found.original;
		draft.server = found.server;
		draft.local = { kind: 'overview', changes: leftover };
		draft.sequence += 1;
		// Show the committed pose and the remaining draft together. The
		// command stays busy while the device catches up with the receipt.
		if (this.view.kind === 'claimed') this.view = { ...this.view, item };

		if (!leftover.length && !found.server.changes.length) {
			draft.serverSequence = draft.sequence;
			await this.#discardDeviceRecord(current, draft, draft.sequence);
		} else {
			this.#persist();
			await this.#deviceIdle();
		}
		if (this.#current !== current || epoch !== this.#epoch) return;
		this.view = { kind: 'claimed', item, displayed: true, confirmation: { kind: 'idle' } };
		if (draft.device === 'failed') return;
		// Each additional placement asks to save its predecessor. Re-enter the
		// normal decision lane only after this receipt and device write settled.
		const [first, next] = draft.local.changes;
		if (first && next && item.editor.template?.keypoints.length === 1) {
			this.decide(
				{
					selection: current.selection,
					assignmentId: item.assignmentId,
					imageId: item.imageId,
					baseline: baselineOf(item)
				},
				{ kind: 'saveDiscovery', localId: first.annotationId, next: next.annotationId }
			);
			return;
		}
		this.status =
			body.intent.kind === 'removeDiscovery'
				? copy.discovery.removed
				: first
					? copy.discovery.next
					: copy.discovery.saved;
	}

	#setConfirmation(confirmation: Confirmation): void {
		if (this.#away && this.#visit.reserved.length) this.#releaseHiddenReservations();
		else this.#trimQueue();
		const view = this.view;
		if (view.kind === 'claimed') this.view = { ...view, confirmation };
	}
}

import type { ApiFailure, ApiResult, LabelloApi } from '#lib/api/client.js';
import type {
	AnnotationBlockReason,
	AnnotationCommand,
	AnnotationIntent,
	BoxGeometry,
	ClaimBlockReason,
	ErrorEnvelope,
	ObjectSource,
	WorkspaceDeparture,
	WorkspaceItem,
	WorkspaceOutcome,
	WorkspaceTarget
} from '#lib/api/contract.js';
import {
	compareGenerations,
	draftKey,
	draftSchema,
	objectIdentity,
	sameBox,
	type DraftRecord,
	type RecoverableDraft
} from '#lib/drafts/record.js';
import { indexedDbDraftStore, type DraftSlot, type DraftStore } from '#lib/drafts/store.js';
import { work as copy } from '#lib/strings/en.js';
import { guardCleared, type BarrierState, type GuardResult } from './session-guard.js';

/** The workflow a route shows: the bounding-box Objects pass of one task. */
export interface WorkflowSelection {
	datasetId: string;
	taskId: string;
}

/** The object a decision is about, as the user saw it. */
export interface ItemIdentity {
	selection: WorkflowSelection;
	imageId: string;
	assignmentId: string;
}

export type Confirmation =
	| { kind: 'idle' }
	| { kind: 'sending'; operationId: string }
	/** A stale revision: nothing was recorded. */
	| { kind: 'conflict'; envelope: ErrorEnvelope }
	/** The outcome is unknown; a retry resends the same command with the same operation ID. */
	| { kind: 'unreachable'; operationId: string }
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
	/** The committed geometry the confirmation's edit is relative to. */
	original: BoxGeometry;
	/** What the server holds: its draft, or the committed geometry. */
	server: BoxGeometry;
	/** What the user sees and edits. */
	local: BoxGeometry;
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
	/** The geometry to return to when the user discards restored changes. */
	beforeRestore?: BoxGeometry;
	/**
	 * This work's device record, not restored automatically because the
	 * server content moved on since it was written. Awaits a choice.
	 */
	conflict?: BoxGeometry;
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
 * - `takeover`: input this tab could not keep when another tab took its
 *   object over. It is on neither this device nor the server, and the page
 *   warns before unloading.
 * - `earlierSession`: a device record of the displayed object written under
 *   another lease (another tab, an earlier visit, a crash, or schema 1). It
 *   is never applied automatically; Discard deletes exactly that record.
 */
export interface StrandedInput {
	/**
	 * Unique and never reused: the record key plus a sequence number for
	 * `takeover`, the record key and revision for `earlierSession`.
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
	geometry: BoxGeometry;
	/** The device record an `earlierSession` entry shows. */
	device?: { key: string; revision: string };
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

export function sameSelection(
	a: WorkflowSelection | undefined,
	b: WorkflowSelection | undefined
): boolean {
	return !!a && !!b && a.datasetId === b.datasetId && a.taskId === b.taskId;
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

export interface LeaseChannel {
	post(notice: LeaseNotice): void;
	listen(receive: (notice: LeaseNotice) => void): void;
}

function browserChannel(): LeaseChannel | undefined {
	if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return undefined;
	const channel = new BroadcastChannel('labello-work-leases');
	return {
		post: (notice) => channel.postMessage(notice),
		listen: (receive) => {
			channel.onmessage = (event: MessageEvent<unknown>) => {
				const notice = event.data as Partial<LeaseNotice> | null;
				if (
					notice?.type === 'leaseTaken' &&
					typeof notice.origin === 'string' &&
					typeof notice.userId === 'string' &&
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
	/** The edit generation the pending confirmation carries. */
	confirmCovers: number;
	saveAttempts: number;
}

/** A command whose answer was lost. It is resent unchanged, with its operation ID. */
interface Pending {
	body: AnnotationCommand;
	sequence: number;
	geometry: BoxGeometry;
}

/**
 * One visit to a workflow, from activation to departure: the document's
 * workspace handle for it, the leases it took over, and its command lane.
 * Commands of one visit run in order; a departed visit's lane finishes on
 * its own, so a hung answer there never blocks the next visit.
 */
interface Visit {
	token?: string;
	transferred: Map<string, string>;
	tail: Promise<void>;
}

function newVisit(): Visit {
	return { transferred: new Map(), tail: Promise.resolve() };
}

const inactive: WorkView = { kind: 'idle' };

function unsaved(draft: DraftState | undefined): boolean {
	return !!draft && draft.sequence > Math.max(draft.deviceSequence, draft.serverSequence);
}

/** An answer that arrived after the epoch it was requested in ended. */
const obsolete: unique symbol = Symbol('obsolete');

function boxes(
	item: WorkspaceItem
): { original: BoxGeometry; server: BoxGeometry; version: number | null } | undefined {
	const editor = item.editor;
	const source = item.source;
	if (!editor || !source) return undefined;
	let original: BoxGeometry | undefined;
	let version: number | null = null;
	if (source.kind === 'annotation') {
		const annotation = editor.annotations.find(
			(entry) => entry.annotationId === source.annotationId
		);
		if (annotation?.geometry.kind === 'box') {
			original = annotation.geometry;
			version = annotation.version;
		}
	} else if (source.kind === 'prelabel') {
		const suggestion = editor.suggestions.find(
			(entry) => entry.suggestionId === source.suggestionId
		);
		if (suggestion?.geometry.kind === 'box') original = suggestion.geometry;
	}
	if (!original) return undefined;
	const draft = editor.draft;
	const server =
		draft?.kind === 'object' && draft.geometry.kind === 'box' ? draft.geometry : original;
	return { original: { ...original }, server: { ...server }, version };
}

/** The server content a device record is relative to (`DraftRecord.base`). */
function baseFingerprint(
	source: ObjectSource,
	version: number | null,
	server: BoxGeometry
): string {
	return JSON.stringify([source, version, [server.x, server.y, server.width, server.height]]);
}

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
	 * device records of earlier sessions. Append-only: nothing replaces or
	 * drops an entry except the user copying or discarding it, or leaving
	 * after WorkGuard asked.
	 */
	stranded = $state<StrandedInput[]>([]);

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
	#strands = 0;
	#writes = 0;

	#owner = $state.raw<string | undefined>();
	/** The workflow the tab's route shows, as reported by the shell. */
	#route = $state.raw<WorkflowSelection | undefined>();
	/** The workflow commands act on. Set only by explicit intent. */
	#active = $state.raw<WorkflowSelection | undefined>();
	/** Intent given before the route arrived, such as the start form's submit. */
	#intent: WorkflowSelection | undefined;
	#epoch = 0;
	#cancelRetry: (() => void) | undefined;

	#visit: Visit = newVisit();
	/** Lanes with commands still running, departed visits included. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- promise bookkeeping, never rendered
	#lanes = new Set<Promise<void>>();
	#current: Current | undefined;
	#cancelSave: (() => void) | undefined;

	/** Saves and confirmations awaiting their answer. */
	#carrying = 0;
	/**
	 * Lane tasks carrying the user's input, queued or running: saves (with
	 * the revision refresh before them), confirmations and recovery scans.
	 */
	#inputTasks = $state(0);
	#writing = $state(false);
	#writeAgain = false;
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
		this.#channel?.listen((notice) => this.#leaseTakenElsewhere(notice));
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
		if (view.confirmation.kind === 'sending' || view.confirmation.kind === 'unreachable') {
			return false;
		}
		return (draft.protection === 'ready' || draft.protection === 'declined') && !draft.conflict;
	}

	/** Input that is neither committed on this device nor acknowledged by the server. */
	get hasUnsavedInput(): boolean {
		return this.stranded.some((entry) => entry.origin === 'takeover') || unsaved(this.draft);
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
	 * Report the workflow the tab's route shows and the signed-in user, or
	 * `undefined` for either. Never claims by itself. A different user ends
	 * the previous account's work without touching its device drafts.
	 */
	follow(route: WorkflowSelection | undefined, owner?: string): void {
		if (owner !== this.#owner) {
			this.#endSession();
			this.#owner = owner;
		}
		const next = owner && route ? { ...route } : undefined;
		if (!sameSelection(next, this.#route)) this.#route = next;
		if (this.#active && !sameSelection(this.#active, next)) this.#deactivate();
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
	start(selection: WorkflowSelection): void {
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

	/** Record a local edit of the displayed box. Not a server command: autosave follows. */
	edit(target: ItemIdentity | undefined, geometry: BoxGeometry): void {
		if (!this.editable(target)) return;
		const draft = this.draft;
		if (!draft || sameBox(draft.local, geometry)) return;
		draft.local = { ...geometry };
		draft.sequence += 1;
		this.#persist();
		this.#scheduleSave(serverSaveDelay);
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
	confirm(target: ItemIdentity | undefined): void {
		const view = this.view;
		const current = this.#current;
		if (!target || view.kind !== 'claimed' || !view.displayed || !current) return;
		if (!this.#holds(view.item, target)) return;
		const draft = this.draft;
		if (draft && (draft.protection === 'reading' || draft.protection === 'readFailed')) return;
		if (draft?.conflict) return;
		if (draft && (draft.recovery === 'scanning' || draft.recovery === 'failed')) return;
		const { confirmation } = view;
		if (confirmation.kind === 'sending' || confirmation.kind === 'conflict') return;
		this.#cancelSave?.();
		this.#cancelSave = undefined;
		// Reuse the unanswered confirmation's operation ID: Retry resends it unchanged.
		const operationId = current.pendingConfirm?.operationId ?? this.#newOperationId();
		this.#setConfirmation({ kind: 'sending', operationId });
		void this.#enqueueInput(() => this.#confirm(this.#epoch, current, operationId));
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
		if (!(await this.#drain(timeoutMs))) return { ok: false, reason: 'failed' };
		if (this.leavingLosesInput) return { ok: false, reason: 'unsaved' };
		if (this.#active) this.#deactivate();
		await this.#queueIdle();
		return guardCleared;
	}

	/** Every entry as text the user can paste elsewhere, one per line. */
	strandedText(ids?: readonly string[]): string | undefined {
		const entries = this.stranded.filter((entry) => !ids || ids.includes(entry.id));
		if (entries.length === 0) return undefined;
		return entries.map((entry) => copy.stranded.values(entry.geometry)).join('\n');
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
		void write(text).then(
			() => {
				for (const id of ids) this.#settled.add(id);
				this.stranded = this.stranded.filter((entry) => !ids.includes(entry.id));
				done?.(true);
			},
			() => done?.(false)
		);
	}

	/**
	 * Discard the entries the user sees, by entry. An earlier session's entry
	 * deletes exactly the device record revision it showed. Every other entry
	 * stays.
	 */
	discardStranded(ids: readonly string[]): void {
		const gone = this.stranded.filter((entry) => ids.includes(entry.id));
		for (const id of ids) this.#settled.add(id);
		this.stranded = this.stranded.filter((entry) => !ids.includes(entry.id));
		for (const entry of gone) {
			if (!entry.device) continue;
			const { key, revision } = entry.device;
			void this.#store()
				.remove(key, revision)
				.catch(() => {
					// Still on the device: offered again when the object opens later.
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
		const run = async () => {
			try {
				await task();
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
		return this.#enqueue(async () => {
			try {
				await task();
			} finally {
				this.#inputTasks -= 1;
			}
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
		while (!timedOut) {
			sent = this.#sendWaitingSave(sent);
			if (this.#drained(sent)) break;
			await Promise.race([Promise.all([this.#queueIdle(), this.#deviceIdle()]), timeout]);
		}
		timer?.();
		// The deadline passing before the queue drained is a failure, whatever is running.
		return this.#drained(sent);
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
	#deactivate(): void {
		const selection = this.#active;
		const visit = this.#visit;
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
		this.view = inactive;
		this.status = '';
		if (!selection) return;
		void this.#enqueue(async () => {
			// Read at run time: a claim or takeover still being answered counts too.
			const token = visit.token;
			if (!token) return;
			if (current && draft && draft.sequence > draft.serverSequence && !draft.conflict) {
				await this.#saveOnce(current, draft);
			}
			await this.#leave({
				datasetId: selection.datasetId,
				taskId: selection.taskId,
				kind: 'annotation',
				variant: 'objects',
				workspaceToken: token,
				transferred: Object.fromEntries(visit.transferred)
			});
		}, visit);
	}

	/** A different or no account: forget everything without sending anything. */
	#endSession(): void {
		this.#epoch += 1;
		this.#cancelRetry?.();
		this.#cancelRetry = undefined;
		this.#dropItem();
		this.stranded = [];
		this.#active = undefined;
		this.#intent = undefined;
		this.#visit = newVisit();
		this.view = inactive;
		this.status = '';
	}

	async #leave(departure: WorkspaceDeparture): Promise<void> {
		// Leaving is idempotent; a lost answer is resent with the same body.
		for (let attempt = 0; attempt < 3; attempt += 1) {
			const result = await this.#api.leaveWork(departure);
			if (result.ok || result.failure.kind !== 'unreachable') return;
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
			kind: 'annotation',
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
		const source = item.source;
		if (!owner || !source) return undefined;
		return {
			owner: { origin: this.#origin, userId: owner },
			target: {
				datasetId: selection.datasetId,
				taskId: item.taskId,
				imageId: item.imageId,
				object: objectIdentity(source),
				assignmentId: item.assignmentId,
				generation: item.generation,
				kind: 'annotation',
				variant: item.variant
			}
		};
	}

	#slot(current: Current): DraftSlot | undefined {
		return this.#slotFor(current.selection, current.item);
	}

	/**
	 * Offer every other device record of the displayed object for recovery:
	 * records of other leases (another tab, an earlier visit, a crash
	 * mid-takeover) and schema 1. Never applied, never deleted here. A record
	 * that matches the server content has nothing to recover and is skipped.
	 */
	async #recover(current: Current): Promise<void> {
		const slot = this.#slot(current);
		const draft = this.draft;
		if (!slot || !draft) return;
		let found: RecoverableDraft[];
		try {
			found = await this.#store().others(slot);
		} catch {
			// Fail closed: confirming waits for a scan or the user's explicit choice.
			if (this.#current === current && draft.recovery !== 'skipped') draft.recovery = 'failed';
			return;
		}
		if (this.#current !== current) return;
		if (draft.recovery !== 'skipped') draft.recovery = 'done';
		const server = this.draft?.server;
		const fresh = found.filter((record) => {
			const id = `device:${record.key}:${record.revision}`;
			if (this.#settled.has(id) || this.stranded.some((entry) => entry.id === id)) return false;
			return !server || !sameBox(record.geometry, server);
		});
		if (fresh.length === 0) return;
		this.stranded = [
			...this.stranded,
			...fresh.map((record): StrandedInput => ({
				id: `device:${record.key}:${record.revision}`,
				origin: 'earlierSession',
				selection: { ...current.selection },
				imageId: slot.target.imageId,
				object: slot.target.object,
				assignmentId: record.assignmentId,
				generation: record.generation,
				geometry: { ...record.geometry },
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
					kind: 'annotation',
					variant: 'objects',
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
		claimed: WorkspaceItem,
		announce?: string
	): Promise<void> {
		const target: WorkspaceTarget = {
			workspaceToken: token,
			generation: claimed.generation,
			kind: 'annotation',
			item: {
				datasetId: selection.datasetId,
				taskId: claimed.taskId,
				imageId: claimed.imageId,
				assignmentId: claimed.assignmentId
			}
		};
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
		const item = result.value;
		const current: Current = {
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
		const found = boxes(item);
		if (!found) return;
		this.draft = {
			assignmentId: item.assignmentId,
			original: found.original,
			server: found.server,
			local: { ...found.server },
			sequence: 0,
			deviceSequence: 0,
			serverSequence: 0,
			protection: 'reading',
			device: 'idle',
			serverStatus: 'idle',
			restored: 0,
			recovery: 'scanning'
		};
		await this.#protect(current, this.draft);
		await this.#recover(current);
	}

	/**
	 * Read this lease's own device record, then restore it, offer a choice, or
	 * start clean. A failed read leaves the item uneditable until the user
	 * chooses (D12).
	 */
	async #protect(current: Current, draft: DraftState): Promise<void> {
		const slot = this.#slot(current);
		if (!slot) return;
		draft.protection = 'reading';
		let stored: DraftRecord | undefined;
		try {
			stored = await this.#store().read(slot);
		} catch {
			if (this.draft === draft) {
				draft.protection = 'readFailed';
				this.status = copy.protection.title;
			}
			return;
		}
		if (this.draft !== draft || this.#current !== current) return;
		draft.protection = 'ready';
		if (!stored) return;
		const geometry = stored.payload.geometry;
		draft.deviceRevision = stored.revision;
		if (sameBox(geometry, draft.server)) return;
		const source = current.item.source;
		const found = boxes(current.item);
		if (!source || !found) return;
		if (stored.base === baseFingerprint(source, found.version, found.server)) {
			draft.beforeRestore = { ...draft.local };
			draft.local = { ...geometry };
			draft.sequence = 1;
			draft.deviceSequence = 1;
			draft.restored += 1;
			this.#scheduleSave(0);
		} else {
			draft.conflict = { ...geometry };
		}
	}

	/** This tab's lease is gone (another tab took over). Show where the item is now. */
	#leaseLost(current: Current): void {
		if (this.#current !== current) return;
		const draft = this.draft;
		const lost = !!draft && unsaved(draft);
		const slot = this.#slot(current);
		if (draft && lost && slot) {
			// Saved nowhere: the tab that took over cannot have it. Keep it visible,
			// next to any input stranded before.
			this.#strands += 1;
			this.stranded = [
				...this.stranded,
				{
					id: `${draftKey(slot.owner, slot.target)}#${this.#strands}`,
					origin: 'takeover',
					selection: { ...current.selection },
					imageId: slot.target.imageId,
					object: slot.target.object,
					assignmentId: slot.target.assignmentId,
					generation: slot.target.generation,
					geometry: { ...draft.local }
				}
			];
		}
		this.#dropItem();
		this.status = lost ? copy.stranded.status : copy.takeover.movedAway;
		const epoch = this.#beginAcquire();
		void this.#enqueue(() => this.#acquire(epoch, 0));
	}

	#leaseTakenElsewhere(notice: LeaseNotice): void {
		const current = this.#current;
		if (!current || notice.origin !== this.#origin || notice.userId !== this.#owner) return;
		const held = current.item.assignmentId;
		const replaced = notice.previousAssignmentId === held && notice.assignmentId !== held;
		const renewed =
			notice.assignmentId === held &&
			compareGenerations(current.item.generation, notice.generation) < 0;
		if (replaced || renewed) this.#leaseLost(current);
	}

	async #takeOver(
		epoch: number,
		visit: Visit,
		selection: WorkflowSelection,
		observed: WorkspaceItem
	): Promise<void> {
		const token = visit.token;
		if (!token) return;
		const result = await this.#api.takeOverWork({
			workspaceToken: token,
			generation: observed.generation,
			kind: 'annotation',
			item: {
				datasetId: selection.datasetId,
				taskId: observed.taskId,
				imageId: observed.imageId,
				assignmentId: observed.assignmentId
			}
		});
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
				generation: result.value.generation,
				writable: true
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
		if (!result.ok) {
			const lost =
				result.failure.kind === 'rejected' && result.failure.envelope.code === 'conflict';
			if (lost) this.#leaseLost(current);
			return { lost };
		}
		current.revision = result.value.revision;
		current.stale = false;
		// A tab that lost this object may have written its own lease's record
		// since. Awaited, so a confirmation queued behind sees the outcome.
		await this.#recover(current);
		return { item: result.value, lost: false };
	}

	/** Adopt a fresh projection of the same item, keeping edits the server lacks. */
	#rebase(current: Current, item: WorkspaceItem): void {
		current.item = item;
		const draft = this.draft;
		const found = boxes(item);
		if (!draft || !found) return;
		draft.original = found.original;
		draft.server = found.server;
		if (draft.sequence <= draft.serverSequence) draft.local = { ...found.server };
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
		if (draft.protection === 'reading' || draft.protection === 'readFailed' || draft.conflict)
			return;
		const onScreen = () => this.#current === current && this.draft === draft;
		let pending = current.pendingSave;
		if (!pending) {
			if (draft.sequence <= draft.serverSequence) return;
			const revision = await this.#revision(current);
			if (!revision) {
				if (onScreen() && draft.serverStatus !== 'failed') draft.serverStatus = 'unreachable';
				this.#retrySaveLater(current, draft);
				return;
			}
			const geometry = { ...draft.local };
			pending = {
				body: {
					target: this.#targetOf(current),
					expectedRevision: revision,
					operationId: this.#newOperationId(),
					intent: { kind: 'saveDraft', draft: { kind: 'object', geometry } }
				},
				sequence: draft.sequence,
				geometry
			};
			current.pendingSave = pending;
		}
		if (onScreen()) draft.serverStatus = 'saving';
		this.#carrying += 1;
		const result = await this.#api.workCommand(pending.body).finally(() => (this.#carrying -= 1));
		if (current.pendingSave === pending) current.pendingSave = undefined;
		if (result.ok && result.value.outcome === 'committed') {
			current.stale = true;
			current.saveAttempts = 0;
			if (pending.sequence > draft.serverSequence) {
				draft.serverSequence = pending.sequence;
				draft.server = { ...pending.geometry };
			}
			// The server has everything up to this edit: its device record is synced.
			// A newer edit keeps the record (`#discardDeviceRecord` checks).
			void this.#discardDeviceRecord(current, draft, pending.sequence);
			if (!onScreen()) return;
			draft.serverStatus = 'idle';
			draft.serverFailure = undefined;
			if (draft.sequence > draft.serverSequence) {
				// Newer edits wait on the device; rewrite their record against the new server content.
				this.#persist();
				this.#scheduleSave(serverSaveDelay);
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
		if (failure.kind === 'unreachable') {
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
		if (!draft || !current || draft.protection !== 'ready') return;
		if (this.#writing) {
			this.#writeAgain = true;
			return;
		}
		void this.#writeLoop(current, draft);
	}

	async #writeLoop(current: Current, draft: DraftState): Promise<void> {
		const slot = this.#slot(current);
		const source = current.item.source;
		if (!slot || !source) return;
		this.#writing = true;
		try {
			do {
				this.#writeAgain = false;
				if (draft.protection !== 'ready' || draft.sequence <= draft.deviceSequence) break;
				const sequence = draft.sequence;
				const found = boxes(current.item);
				const record: DraftRecord = {
					schema: draftSchema,
					key: draftKey(slot.owner, slot.target),
					owner: slot.owner,
					target: slot.target,
					base: baseFingerprint(source, found?.version ?? null, draft.server),
					revision: this.#nextRevision(),
					updatedAt: this.#now(),
					payload: { kind: 'objectBox', geometry: { ...draft.local } }
				};
				draft.device = 'writing';
				try {
					await this.#store().write(record);
				} catch {
					draft.device = 'failed';
					if (this.#current === current) {
						this.status = copy.device.failedStatus;
						this.#retryDeviceLater(current, draft);
					}
					break;
				}
				this.#deviceAttempts = 0;
				draft.device = 'idle';
				draft.deviceRevision = record.revision;
				if (sequence > draft.deviceSequence) draft.deviceSequence = sequence;
			} while (this.#writeAgain || draft.sequence > draft.deviceSequence);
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

	/**
	 * Delete the device record once its writes finish, if it is still the one
	 * last written and holds nothing newer than edit generation `covers`.
	 * A newer edit stays on the device: it is offered as a choice when this
	 * object opens again, and ages out after `draftLifetimeMs`. Resolves to
	 * whether nothing newer was kept.
	 */
	async #discardDeviceRecord(
		current: Current,
		draft: DraftState | undefined,
		covers = Number.POSITIVE_INFINITY
	): Promise<boolean> {
		const slot = this.#slot(current);
		await this.#deviceIdle();
		if (!slot || !draft) return true;
		if (draft.sequence > covers || draft.deviceSequence > covers) return false;
		const revision = draft.deviceRevision;
		if (!revision) return true;
		try {
			await this.#store().remove(draftKey(slot.owner, slot.target), revision);
		} catch {
			// The record ages out; restoring checks it against the server first.
		}
		return true;
	}

	#confirmIntent(current: Current, draft: DraftState | undefined): AnnotationIntent {
		const source = current.item.source;
		const local = draft?.local;
		const changed = !!draft && !!local && !sameBox(local, draft.original);
		if (source?.kind === 'prelabel') {
			return {
				kind: 'confirmSuggestion',
				annotationId: this.#newOperationId(),
				geometry: changed && local ? { ...local } : null
			};
		}
		if (source?.kind === 'annotation' && changed && local) {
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
							geometry: { ...local }
						}
					]
				};
			}
		}
		return { kind: 'confirm', changes: [] };
	}

	async #confirm(epoch: number, current: Current, operationId: string): Promise<void> {
		if (this.#current !== current) return;
		const draft = this.draft;
		let body = current.pendingConfirm;
		if (!body) {
			const revision = await this.#revision(current);
			if (this.#current !== current) return;
			if (!revision) {
				this.#setConfirmation({ kind: 'failed', failure: { kind: 'unreachable' } });
				return;
			}
			body = {
				target: this.#targetOf(current),
				expectedRevision: revision,
				operationId,
				intent: this.#confirmIntent(current, draft)
			};
			if (draft && draft.recovery === 'failed') {
				// The scan behind this confirmation failed: nothing was sent.
				this.#setConfirmation({ kind: 'idle' });
				return;
			}
			current.pendingConfirm = body;
			current.confirmCovers = draft?.sequence ?? 0;
		}
		// The confirmation carries the full geometry; an unanswered draft save is moot.
		current.pendingSave = undefined;
		this.#setConfirmation({ kind: 'sending', operationId: body.operationId });
		this.#carrying += 1;
		const result = await this.#api.workCommand(body).finally(() => (this.#carrying -= 1));
		if (result.ok && result.value.outcome === 'confirmed') {
			// The receipt is final. Acquiring the next item never undoes it. Only
			// the device record the confirmation covers is deleted; a newer one stays.
			void this.#discardDeviceRecord(current, draft, current.confirmCovers).then((covered) => {
				if (!covered) this.status = copy.laterEditKept;
			});
			if (this.#current !== current || epoch !== this.#epoch) return;
			this.#dropItem();
			const selection = this.#active;
			if (!selection) return;
			this.status = copy.confirmedNext;
			const next = this.#beginAcquire();
			this.view = { kind: 'acquiring' };
			await this.#show(next, selection, current.token, result.value.next, 0, copy.confirmed);
			return;
		}
		if (this.#current !== current) return;
		if (result.ok) {
			current.pendingConfirm = undefined;
			this.#setConfirmation(
				result.value.outcome === 'blocked'
					? { kind: 'blocked', reason: result.value.reason }
					: { kind: 'failed', failure: { kind: 'unexpected', status: 200 } }
			);
			return;
		}
		const { failure } = result;
		if (failure.kind === 'unreachable') {
			this.#setConfirmation({ kind: 'unreachable', operationId: body.operationId });
			return;
		}
		current.pendingConfirm = undefined;
		if (failure.kind === 'rejected' && failure.envelope.code === 'conflict') {
			current.stale = true;
			this.#setConfirmation({ kind: 'conflict', envelope: failure.envelope });
			return;
		}
		this.#setConfirmation({ kind: 'failed', failure });
	}

	#setConfirmation(confirmation: Confirmation): void {
		const view = this.view;
		if (view.kind === 'claimed') this.view = { ...view, confirmation };
	}
}

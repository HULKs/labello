import type { ApiFailure, LabelloApi } from '#lib/api/client.js';
import type { BoxObjectItem, ClaimBlockReason, ErrorEnvelope } from '#lib/api/contract.js';
import { work as copy } from '#lib/strings/en.js';
import {
	guardCleared,
	type BarrierState,
	type GuardResult,
	type SessionGuard
} from './session-guard.js';

export interface WorkflowSelection {
	datasetId: string;
	taskId: string;
}

export type Confirmation =
	| { kind: 'idle' }
	| { kind: 'sending'; operationId: string }
	/** A stale revision: nothing was recorded. */
	| { kind: 'conflict'; envelope: ErrorEnvelope }
	/** The outcome is unknown; a retry must reuse the operation ID. */
	| { kind: 'unreachable'; operationId: string }
	| { kind: 'failed'; failure: ApiFailure };

export type WorkView =
	| { kind: 'idle' }
	| { kind: 'acquiring' }
	| { kind: 'claimed'; item: BoxObjectItem; displayed: boolean; confirmation: Confirmation }
	| { kind: 'empty' }
	| { kind: 'blocked'; reason: ClaimBlockReason }
	| { kind: 'retryLater'; attempt: number }
	| { kind: 'failed'; failure: ApiFailure };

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

export function sameSelection(
	a: WorkflowSelection | undefined,
	b: WorkflowSelection | undefined
): boolean {
	return !!a && !!b && a.datasetId === b.datasetId && a.taskId === b.taskId;
}

/** The object a decision is about, as the user saw it. */
export interface ItemIdentity {
	selection: WorkflowSelection;
	imageId: string;
	assignmentId: string;
}

const inactive: WorkView = { kind: 'idle' };

/** An answer that arrived after the epoch it was requested in ended. */
const obsolete: unique symbol = Symbol('obsolete');

/**
 * Owns every lease-changing command for the bounding-box Objects pass:
 * acquire, display and confirm. Components render `viewFor(selection)` and
 * call the intent methods; they never claim on mount or release on unmount.
 *
 * Work starts only from explicit intent (`start`). The shell reports the
 * tab's route with `follow`; leaving the active workflow deactivates it,
 * which cancels retries and makes every in-flight answer obsolete.
 *
 * Each activation, acquisition, reload and deactivation starts a new epoch.
 * Every await goes through `#resume`, which turns an answer from an older
 * epoch into `obsolete`; nothing after it may touch the view, the live
 * status or the server. A slow answer can therefore never replace newer
 * work on screen, announce anything in a workspace the user moved to, or act
 * on a workflow the user left.
 */
export class BoxObjectsWork implements SessionGuard {
	view = $state<WorkView>(inactive);
	/** Polite status for the shell's live region. */
	status = $state('');
	/**
	 * Commands sent and not yet answered, whatever the view or route shows
	 * now. Deactivating makes their answers obsolete but never forgets them:
	 * the server may still commit them, so a reload must wait.
	 */
	#inFlight = $state(0);
	#drained: (() => void)[] = [];

	#api: LabelloApi;
	#scheduler: Scheduler;
	#newOperationId: () => string;
	/** The workflow the tab's route shows, as reported by the shell. */
	#route = $state.raw<WorkflowSelection | undefined>();
	/** The workflow commands act on. Set only by explicit intent. */
	#active = $state.raw<WorkflowSelection | undefined>();
	/** Intent given before the route arrived, such as the start form's submit. */
	#intent: WorkflowSelection | undefined;
	#epoch = 0;
	#cancelRetry: (() => void) | undefined;

	constructor(
		api: LabelloApi,
		options: { scheduler?: Scheduler; operationId?: () => string } = {}
	) {
		this.#api = api;
		this.#scheduler = options.scheduler ?? realScheduler;
		this.#newOperationId = options.operationId ?? (() => crypto.randomUUID());
	}

	get selection(): WorkflowSelection | undefined {
		return this.#active;
	}

	/** Whether a command is on its way to the server. Reactive. */
	get saving(): boolean {
		return this.#inFlight > 0;
	}

	/** `saving` while a command is on its way; this coordinator holds no unsaved input. */
	state(): BarrierState {
		return this.#inFlight > 0 ? 'saving' : 'clear';
	}

	/** Resolves once every sent command has its answer. Nothing here is unsaved input. */
	async saveBarrier(): Promise<GuardResult> {
		while (this.#inFlight > 0) {
			await new Promise<void>((resolve) => this.#drained.push(resolve));
		}
		return guardCleared;
	}

	/** Wait for sent commands, then leave the active workflow. Leases expire on the server. */
	async prepareSessionChange(): Promise<GuardResult> {
		const result = await this.saveBarrier();
		if (result.ok && this.#active) this.#deactivate();
		return result;
	}

	/** Count `pending` as in flight until it settles, regardless of epochs. */
	#send<T>(pending: Promise<T>): Promise<T> {
		this.#inFlight += 1;
		return pending.finally(() => {
			this.#inFlight -= 1;
			if (this.#inFlight > 0) return;
			const waiting = this.#drained;
			this.#drained = [];
			for (const resolve of waiting) resolve();
		});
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

	/**
	 * Report the workflow the tab's route shows, or `undefined` when it shows
	 * none or the visitor is signed out. Never claims by itself.
	 */
	follow(route: WorkflowSelection | undefined): void {
		const next = route ? { ...route } : undefined;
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

	/** Ask the server again now, for empty, blocked, retry-later or failed states. */
	checkAgain(selection: WorkflowSelection | undefined): void {
		if (this.isActive(selection)) void this.#acquire(0);
	}

	/** Fetch the current revision after a conflict. */
	reload(target: ItemIdentity): void {
		const view = this.view;
		if (view.kind !== 'claimed' || !this.#holds(view.item, target)) return;
		if (view.confirmation.kind !== 'conflict') return;
		// A new epoch, so of two quick reloads only the later revision is kept.
		void this.#display(++this.#epoch, view.item);
	}

	/**
	 * Confirm the object the user sees. Ignored unless `target` is the
	 * displayed object of the active workflow on the current route.
	 */
	confirm(target: ItemIdentity | undefined): void {
		const view = this.view;
		const selection = this.#active;
		if (!target || view.kind !== 'claimed' || !view.displayed || !selection) return;
		if (!this.#holds(view.item, target)) return;
		const { confirmation } = view;
		if (confirmation.kind === 'sending' || confirmation.kind === 'conflict') return;
		const operationId =
			confirmation.kind === 'unreachable' ? confirmation.operationId : this.#newOperationId();
		void this.#confirm(this.#epoch, selection, view.item, operationId);
	}

	#holds(item: BoxObjectItem, target: ItemIdentity): boolean {
		return (
			this.isActive(target.selection) &&
			item.imageId === target.imageId &&
			item.assignmentId === target.assignmentId
		);
	}

	/**
	 * Await `pending` on behalf of `epoch`. Resolves to `obsolete` when a newer
	 * epoch began meanwhile, such as the user leaving the workflow. Every
	 * await in this class goes through here, and callers return on `obsolete`
	 * before writing anything.
	 */
	async #resume<T>(epoch: number, pending: Promise<T>): Promise<T | typeof obsolete> {
		const value = await pending;
		return epoch === this.#epoch ? value : obsolete;
	}

	/** Show the settled outcome of an epoch, announcing `announce` with it. */
	#settle(view: WorkView, announce: string | undefined): void {
		this.view = view;
		if (announce !== undefined) this.status = announce;
	}

	#activate(selection: WorkflowSelection): void {
		this.#active = { ...selection };
		void this.#acquire(0);
	}

	/** Stop timers and drop the view. Leases stay with the server and expire there. */
	#deactivate(): void {
		this.#epoch += 1;
		this.#cancelRetry?.();
		this.#cancelRetry = undefined;
		this.#active = undefined;
		this.view = inactive;
		this.status = '';
	}

	/**
	 * Ask for the next object. `announce` is spoken once this acquisition
	 * settles in the same epoch, and never if the user has moved on.
	 */
	async #acquire(attempt: number, announce?: string): Promise<void> {
		const selection = this.#active;
		if (!selection) return;
		this.#cancelRetry?.();
		this.#cancelRetry = undefined;
		const epoch = ++this.#epoch;
		this.view = { kind: 'acquiring' };
		const result = await this.#resume(
			epoch,
			this.#send(
				this.#api.acquireBoxObject({ datasetId: selection.datasetId, taskId: selection.taskId })
			)
		);
		if (result === obsolete) return;
		if (!result.ok) {
			this.#settle({ kind: 'failed', failure: result.failure }, announce);
			return;
		}
		const outcome = result.value;
		switch (outcome.outcome) {
			case 'claimed': {
				const { outcome: _claimed, ...item } = outcome;
				this.view = { kind: 'claimed', item, displayed: false, confirmation: { kind: 'idle' } };
				await this.#display(epoch, item, announce);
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
					if (epoch === this.#epoch) void this.#acquire(attempt + 1);
				});
				return;
		}
	}

	async #display(epoch: number, item: BoxObjectItem, announce?: string): Promise<void> {
		const selection = this.#active;
		if (!selection) return;
		const result = await this.#resume(
			epoch,
			this.#send(
				this.#api.displayBoxObject({
					datasetId: selection.datasetId,
					taskId: item.taskId,
					imageId: item.imageId,
					assignmentId: item.assignmentId
				})
			)
		);
		if (result === obsolete) return;
		if (!result.ok) {
			this.#settle({ kind: 'failed', failure: result.failure }, announce);
			return;
		}
		this.#settle(
			{ kind: 'claimed', item: result.value, displayed: true, confirmation: { kind: 'idle' } },
			announce
		);
	}

	async #confirm(
		epoch: number,
		selection: WorkflowSelection,
		item: BoxObjectItem,
		operationId: string
	): Promise<void> {
		this.#setConfirmation({ kind: 'sending', operationId });
		const result = await this.#resume(
			epoch,
			this.#send(
				this.#api.confirmBoxObject({
					operationId,
					expectedRevision: item.revision,
					target: {
						datasetId: selection.datasetId,
						taskId: item.taskId,
						imageId: item.imageId,
						assignmentId: item.assignmentId
					}
				})
			)
		);
		if (result === obsolete) return;
		if (result.ok) {
			// The receipt is final. Acquiring the next item never undoes it, and
			// "Confirmed." is spoken only if that acquisition is still current.
			this.status = copy.confirmedNext;
			void this.#acquire(0, copy.confirmed);
			return;
		}
		const { failure } = result;
		if (failure.kind === 'unreachable') {
			this.#setConfirmation({ kind: 'unreachable', operationId });
		} else if (failure.kind === 'rejected' && failure.envelope.code === 'conflict') {
			this.#setConfirmation({ kind: 'conflict', envelope: failure.envelope });
		} else {
			this.#setConfirmation({ kind: 'failed', failure });
		}
	}

	#setConfirmation(confirmation: Confirmation): void {
		const view = this.view;
		if (view.kind === 'claimed') this.view = { ...view, confirmation };
	}
}

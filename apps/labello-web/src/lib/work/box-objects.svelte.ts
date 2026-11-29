import type { ApiFailure, LabelloApi } from '#lib/api/client.js';
import type { BoxObjectItem, ClaimBlockReason, ErrorEnvelope } from '#lib/api/contract.js';
import { work as copy } from '#lib/strings/en.js';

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

/**
 * Owns every lease-changing command for the bounding-box Objects pass:
 * acquire, display and confirm. Components render `viewFor(selection)` and
 * call the intent methods; they never claim on mount or release on unmount.
 *
 * Work starts only from explicit intent (`start`). The shell reports the
 * tab's route with `follow`; leaving the active workflow deactivates it,
 * which cancels retries and makes every in-flight answer obsolete.
 *
 * Each activation and acquisition starts a new epoch. Responses from an
 * older epoch are ignored, so a slow answer can never replace newer work on
 * screen or act on a workflow the user left.
 */
export class BoxObjectsWork {
	view = $state<WorkView>(inactive);
	/** Polite status for the shell's live region. */
	status = $state('');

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
		void this.#display(this.#epoch, view.item);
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

	async #acquire(attempt: number): Promise<void> {
		const selection = this.#active;
		if (!selection) return;
		this.#cancelRetry?.();
		this.#cancelRetry = undefined;
		const epoch = ++this.#epoch;
		this.view = { kind: 'acquiring' };
		const result = await this.#api.acquireBoxObject({
			datasetId: selection.datasetId,
			taskId: selection.taskId
		});
		if (epoch !== this.#epoch) return;
		if (!result.ok) {
			this.view = { kind: 'failed', failure: result.failure };
			return;
		}
		const outcome = result.value;
		switch (outcome.outcome) {
			case 'claimed': {
				const { outcome: _claimed, ...item } = outcome;
				this.view = { kind: 'claimed', item, displayed: false, confirmation: { kind: 'idle' } };
				await this.#display(epoch, item);
				return;
			}
			case 'empty':
				this.view = { kind: 'empty' };
				return;
			case 'blocked':
				this.view = { kind: 'blocked', reason: outcome.reason };
				return;
			case 'retryLater':
				this.view = { kind: 'retryLater', attempt };
				this.#cancelRetry = this.#scheduler.after(retryDelay(attempt), () => {
					if (epoch === this.#epoch) void this.#acquire(attempt + 1);
				});
				return;
		}
	}

	async #display(epoch: number, item: BoxObjectItem): Promise<void> {
		const selection = this.#active;
		if (!selection) return;
		const result = await this.#api.displayBoxObject({
			datasetId: selection.datasetId,
			taskId: item.taskId,
			imageId: item.imageId,
			assignmentId: item.assignmentId
		});
		if (epoch !== this.#epoch) return;
		if (!result.ok) {
			this.view = { kind: 'failed', failure: result.failure };
			return;
		}
		this.view = {
			kind: 'claimed',
			item: result.value,
			displayed: true,
			confirmation: { kind: 'idle' }
		};
	}

	async #confirm(
		epoch: number,
		selection: WorkflowSelection,
		item: BoxObjectItem,
		operationId: string
	): Promise<void> {
		this.#setConfirmation({ kind: 'sending', operationId });
		const result = await this.#api.confirmBoxObject({
			operationId,
			expectedRevision: item.revision,
			target: {
				datasetId: selection.datasetId,
				taskId: item.taskId,
				imageId: item.imageId,
				assignmentId: item.assignmentId
			}
		});
		if (epoch !== this.#epoch) return;
		if (result.ok) {
			// The receipt is final. Acquiring the next item never undoes it.
			this.status = copy.confirmedNext;
			await this.#acquire(0);
			if (this.view.kind !== 'acquiring') this.status = copy.confirmed;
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

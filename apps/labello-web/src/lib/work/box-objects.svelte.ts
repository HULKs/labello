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

/**
 * Owns every lease-changing command for the bounding-box Objects pass:
 * acquire, display and confirm. Components render `view` and call the
 * intent methods; they never claim on mount or release on unmount.
 *
 * Each acquisition starts a new epoch. Responses from an older epoch are
 * ignored, so a slow answer can never replace newer work on screen.
 */
export class BoxObjectsWork {
	view = $state<WorkView>({ kind: 'idle' });
	/** Polite status for the shell's live region. */
	status = $state('');

	#api: LabelloApi;
	#scheduler: Scheduler;
	#newOperationId: () => string;
	#selection: WorkflowSelection | undefined;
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
		return this.#selection;
	}

	/** Enter a workflow. Re-entering the same workflow keeps the current item. */
	open(selection: WorkflowSelection): void {
		const current = this.#selection;
		if (
			current &&
			current.datasetId === selection.datasetId &&
			current.taskId === selection.taskId &&
			this.view.kind !== 'idle'
		) {
			return;
		}
		this.#selection = { ...selection };
		void this.#acquire(0);
	}

	/** Stop timers. Leases stay with the server; leaving is an explicit command. */
	close(): void {
		this.#epoch += 1;
		this.#cancelRetry?.();
		this.#cancelRetry = undefined;
		this.#selection = undefined;
		this.view = { kind: 'idle' };
	}

	/** Ask the server again now, for empty, blocked, retry-later or failed states. */
	checkAgain(): void {
		if (this.#selection) void this.#acquire(0);
	}

	/** Fetch the current revision after a conflict. */
	reload(): void {
		const view = this.view;
		if (view.kind !== 'claimed' || !this.#selection) return;
		void this.#display(this.#epoch, view.item);
	}

	confirm(): void {
		const view = this.view;
		const selection = this.#selection;
		if (view.kind !== 'claimed' || !view.displayed || !selection) return;
		const { confirmation } = view;
		if (confirmation.kind === 'sending' || confirmation.kind === 'conflict') return;
		const operationId =
			confirmation.kind === 'unreachable' ? confirmation.operationId : this.#newOperationId();
		void this.#confirm(this.#epoch, selection, view.item, operationId);
	}

	async #acquire(attempt: number): Promise<void> {
		const selection = this.#selection;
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
		const selection = this.#selection;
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

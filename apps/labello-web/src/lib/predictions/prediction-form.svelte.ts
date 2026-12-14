import type { ApiFailure, ApiResult } from '#lib/api/client.js';
import type {
	GeneratePredictions,
	JobResource,
	PredictionBlocker,
	PredictionDryRun
} from '#lib/api/contract.js';
import { Submission } from '#lib/submission/submission.svelte.js';

export interface PredictionRoutes {
	dryRun(datasetId: string, workflowIds: string[]): Promise<ApiResult<PredictionDryRun>>;
	generate(datasetId: string, body: GeneratePredictions): Promise<ApiResult<JobResource>>;
}

/** A blocker's key: a plain reason, or `imagesUnavailable` with its count. */
export function blockerKey(blocker: PredictionBlocker): string {
	return typeof blocker === 'string' ? blocker : Object.keys(blocker)[0]!;
}

export function blockerCount(blocker: PredictionBlocker): number | undefined {
	if (typeof blocker === 'string') return undefined;
	if ('imagesUnavailable' in blocker) return blocker.imagesUnavailable.count;
	return blocker.resultLimit.projected;
}

const outcomeOf = (estimate: PredictionDryRun) =>
	JSON.stringify(
		estimate.workflows.map((entry) => [
			entry.workflowId,
			entry.total,
			entry.reusable,
			entry.blockers
		])
	);

/**
 * Which workflows to generate predictions for, with their live estimate
 * (decision U1). Generate submits the selection and revision of the estimate on
 * screen through a `Submission`, which edits can't disturb.
 */
export class PredictionForm {
	selected = $state<string[]>([]);
	estimate = $state<PredictionDryRun | null>(null);
	estimateKey = $state<string | null>(null);
	estimating = $state(false);
	private validation = 0;
	estimateFailure = $state<ApiFailure | null>(null);
	readonly submission: Submission<string[], PredictionDryRun>;

	constructor(
		readonly datasetId: string,
		private readonly routes: PredictionRoutes
	) {
		this.submission = new Submission(
			{
				check: (workflowIds) => routes.dryRun(datasetId, workflowIds),
				submit: (workflowIds, revision) =>
					routes.generate(datasetId, { revision, selection: { workflowIds } }),
				outcome: outcomeOf,
				ready: (estimate) => estimate.workflows.every((entry) => !entry.blockers.length)
			},
			() => this.key
		);
	}

	get key(): string {
		return JSON.stringify([...this.selected].sort());
	}

	get current(): boolean {
		return !!this.estimate && this.estimateKey === this.key && !this.estimating;
	}

	toggle(workflowId: string, on: boolean): void {
		const rest = this.selected.filter((entry) => entry !== workflowId);
		this.selected = on ? [...rest, workflowId] : rest;
	}

	/** The estimate's totals for the selection. */
	get totals(): { total: number; reusable: number } {
		return (this.current ? this.estimate!.workflows : []).reduce(
			(sum, entry) => ({ total: sum.total + entry.total, reusable: sum.reusable + entry.reusable }),
			{ total: 0, reusable: 0 }
		);
	}

	get blockedBy(): 'noSelection' | 'estimating' | 'failed' | 'blockers' | 'nothing' | null {
		if (!this.selected.length) return 'noSelection';
		if (!this.current) return this.estimateFailure && !this.estimating ? 'failed' : 'estimating';
		if (this.estimate!.workflows.some((entry) => entry.blockers.length)) return 'blockers';
		if (this.totals.total - this.totals.reusable <= 0) return 'nothing';
		return null;
	}

	async refresh(force = false): Promise<boolean> {
		if (this.submission.stopped) return false;
		if (force) {
			this.validation++;
			this.estimateKey = null;
		}
		if (this.estimating) return false;
		this.estimating = true;
		try {
			for (let round = 0; round < 4 && this.selected.length; round += 1) {
				const key = this.key;
				if (this.estimateKey === key) break;
				const generation = this.validation;
				const answer = await this.routes.dryRun(this.datasetId, [...this.selected]);
				if (this.submission.stopped) return false;
				if (generation !== this.validation || key !== this.key) continue;
				if (!answer.ok) {
					this.estimateFailure = answer.failure;
					return false;
				}
				this.estimate = answer.value;
				this.estimateKey = key;
				this.estimateFailure = null;
			}
		} finally {
			this.estimating = false;
		}
		return this.current;
	}

	/** The single Generate action. Returns the admitted job, or null. */
	async submit(): Promise<JobResource | null> {
		if (this.blockedBy) return null;
		const key = this.key;
		return this.submission.run([...this.selected], this.estimate!, (estimate) => {
			// After an edit the new selection is estimated by itself.
			if (this.key !== key) return;
			this.estimate = estimate;
			this.estimateKey = key;
		});
	}
}

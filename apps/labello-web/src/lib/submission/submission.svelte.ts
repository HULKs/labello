import type { ApiFailure, ApiResult } from '#lib/api/client.js';
import type { JobResource } from '#lib/api/contract.js';
import { staleRevision } from '#lib/api/errors.js';

export interface SubmissionRoutes<Options, Checked extends { revision: string }> {
	check(options: Options): Promise<ApiResult<Checked>>;
	submit(options: Options, revision: string): Promise<ApiResult<JobResource>>;
	/** What the user decided on: an unchanged outcome needs no new question. */
	outcome(checked: Checked): string;
	/** Whether the server's check allows submitting. */
	ready(checked: Checked): boolean;
}

export type SubmissionState = 'idle' | 'submitting' | 'changed' | 'failed';

/**
 * One submission at a time, apart from the selection the user can edit
 * meanwhile. It pins the options and revision that were on screen for the
 * whole sequence, including the silent re-check of a stale revision, so an
 * edit neither releases the guard nor changes what is submitted. How it ended
 * is told only beside the selection it was about.
 */
export class Submission<Options, Checked extends { revision: string }> {
	#pending = $state(false);
	#stopped = false;

	stop(): void {
		this.#stopped = true;
	}

	get stopped(): boolean {
		return this.#stopped;
	}
	/** How the last submission ended, and the selection it was about. */
	#ended = $state.raw<{ as: 'changed' | 'failed'; key: string } | null>(null);
	failure = $state.raw<ApiFailure | null>(null);

	constructor(
		private readonly routes: SubmissionRoutes<Options, Checked>,
		/** The editable selection now. */
		private readonly key: () => string
	) {}

	get state(): SubmissionState {
		if (this.#pending) return 'submitting';
		return this.#ended?.key === this.key() ? this.#ended.as : 'idle';
	}

	/** What `key` ended as was learned elsewhere. */
	forget(key: string): void {
		if (this.#ended?.key === key) this.#ended = null;
	}

	/**
	 * Submit what `shown` describes. When the outcome changed, `onchanged`
	 * receives the new check of the same options and nothing is submitted.
	 */
	async run(
		options: Options,
		shown: Checked,
		onchanged: (checked: Checked) => void
	): Promise<JobResource | null> {
		if (this.#stopped || this.#pending) return null;
		this.#pending = true;
		this.#ended = null;
		this.failure = null;
		const key = this.key();
		const end = (as: 'changed' | 'failed', failure: ApiFailure | null = null) => {
			this.#ended = { as, key };
			this.failure = failure;
			return null;
		};
		try {
			let checked = shown;
			for (let attempt = 0; attempt < 2; attempt += 1) {
				const answer = await this.routes.submit(options, checked.revision);
				if (this.#stopped) return null;
				if (answer.ok) return answer.value;
				if (!staleRevision(answer.failure)) return end('failed', answer.failure);
				const again = await this.routes.check(options);
				if (this.#stopped) return null;
				if (!again.ok) return end('failed', again.failure);
				checked = again.value;
				if (
					this.routes.outcome(checked) !== this.routes.outcome(shown) ||
					!this.routes.ready(checked)
				)
					break;
			}
			onchanged(checked);
			return end('changed');
		} finally {
			this.#pending = false;
		}
	}
}

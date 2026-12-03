import type { ApiFailure, ApiResult } from '#lib/api/client.js';
import type { InspectionReturn, InspectionReturnResult } from '#lib/api/contract.js';
import { returnReasonBytes, returnWorkflowLimit } from './filters.js';

export interface ReturnDraft {
	workflows: string[];
	reason: string;
}

/**
 * Where a return to review stands (decision 12, D13 stale return).
 * - `stale`: the image changed since it was read. The typed reason stays, fresh
 *   state is shown, and only a new confirmation with a new request ID sends it.
 * - `unknown`: no answer arrived. Retry sends the original body unchanged, so a
 *   return that was saved is not applied twice.
 * - `rejected`: the server refused the selection (ineligible or active work).
 */
export type ReturnPhase =
	| { kind: 'editing' }
	| { kind: 'sending' }
	| { kind: 'stale' }
	| { kind: 'unknown' }
	| { kind: 'rejected'; failure: ApiFailure }
	| { kind: 'done'; sequence: string };

export type ReturnSend = (body: InspectionReturn) => Promise<ApiResult<InspectionReturnResult>>;

const encoder = new TextEncoder();

export function reasonBytes(reason: string): number {
	return encoder.encode(reason).length;
}

export type ReturnProblem = 'noWorkflow' | 'tooManyWorkflows' | 'noReason' | 'reasonTooLong';

/** Local checks before anything is sent; the server stays authoritative. */
export function returnProblems(draft: ReturnDraft): ReturnProblem[] {
	const problems: ReturnProblem[] = [];
	if (draft.workflows.length === 0) problems.push('noWorkflow');
	if (draft.workflows.length > returnWorkflowLimit) problems.push('tooManyWorkflows');
	if (!draft.reason.trim()) problems.push('noReason');
	if (reasonBytes(draft.reason) > returnReasonBytes) problems.push('reasonTooLong');
	return problems;
}

interface DraftStore {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

function storage(): DraftStore | undefined {
	try {
		return sessionStorage;
	} catch {
		return undefined;
	}
}

export class ReturnFlow {
	draft = $state<ReturnDraft>({ workflows: [], reason: '' });
	phase = $state<ReturnPhase>({ kind: 'editing' });
	readonly problems = $derived(returnProblems(this.draft));

	#key: string;
	#send: ReturnSend;
	#newId: () => string;
	#store: DraftStore | undefined;
	/** The body sent without an answer so far: a retry, even after a reload, repeats it exactly. */
	#unanswered: InspectionReturn | undefined;

	constructor(
		scope: { userId: string; datasetId: string; imageId: string },
		send: ReturnSend,
		options: { newId?: () => string; store?: DraftStore } = {}
	) {
		this.#key = `labello.inspect.return.${scope.userId}.${scope.datasetId}.${scope.imageId}`;
		this.#send = send;
		this.#newId = options.newId ?? (() => crypto.randomUUID());
		this.#store = options.store ?? storage();
		try {
			const saved = this.#store?.getItem(this.#key);
			if (saved) {
				const parsed = JSON.parse(saved) as Partial<ReturnDraft> & {
					unanswered?: InspectionReturn;
				};
				this.draft = {
					workflows: Array.isArray(parsed.workflows) ? parsed.workflows.map(String) : [],
					reason: typeof parsed.reason === 'string' ? parsed.reason : ''
				};
				if (parsed.unanswered) {
					this.#unanswered = parsed.unanswered;
					this.phase = { kind: 'unknown' };
				}
			}
		} catch {
			// A damaged draft starts empty.
		}
	}

	/** Remember the typed reason and an unanswered return in this tab, never in the URL. */
	keep(): void {
		try {
			this.#store?.setItem(
				this.#key,
				JSON.stringify({ ...this.draft, unanswered: this.#unanswered })
			);
		} catch {
			// Storage is a convenience.
		}
	}

	discard(): void {
		try {
			this.#store?.removeItem(this.#key);
		} catch {
			// Nothing kept.
		}
		this.draft = { workflows: [], reason: '' };
		this.phase = { kind: 'editing' };
		this.#unanswered = undefined;
	}

	/** Send a new return for the image as of `sequence`. */
	submit(sequence: string): Promise<void> {
		if (this.problems.length || this.phase.kind === 'sending') return Promise.resolve();
		return this.#deliver({
			requestId: this.#newId(),
			expectedSequence: sequence,
			taskIds: [...this.draft.workflows],
			reason: this.draft.reason.trim()
		});
	}

	/** After an unknown outcome: the same body, the same request ID. */
	retry(): Promise<void> {
		const body = this.#unanswered;
		if (!body || this.phase.kind === 'sending') return Promise.resolve();
		return this.#deliver(body);
	}

	/** Back to editing after a rejection, keeping the draft. */
	edit(): void {
		this.phase = { kind: 'editing' };
	}

	async #deliver(body: InspectionReturn): Promise<void> {
		this.phase = { kind: 'sending' };
		this.#unanswered = body;
		// Before sending: a reload must be able to repeat this exact return.
		this.keep();
		const result = await this.#send(body);
		if (result.ok) {
			this.#unanswered = undefined;
			try {
				this.#store?.removeItem(this.#key);
			} catch {
				// Nothing kept.
			}
			this.phase = { kind: 'done', sequence: result.value.sequence };
			return;
		}
		const { failure } = result;
		if (failure.kind === 'unreachable' || failure.status >= 500) {
			this.phase = { kind: 'unknown' };
			return;
		}
		this.#unanswered = undefined;
		this.keep();
		if (failure.kind === 'rejected' && failure.envelope.code === 'staleInspectionSequence') {
			this.phase = { kind: 'stale' };
			return;
		}
		this.phase = { kind: 'rejected', failure };
	}
}

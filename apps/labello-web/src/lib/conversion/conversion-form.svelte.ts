import type { ApiFailure, ApiResult } from '#lib/api/client.js';
import type {
	CapabilityManifest,
	ConversionPreview,
	ConvertTask,
	JobResource,
	StartConversion
} from '#lib/api/contract.js';
import type { DatasetSchema, SchemaTask } from '#lib/api/dataset-schema.js';
import { newOperationId, outcomeUnknown, statusOf } from '#lib/api/errors.js';
import { Submission } from '#lib/submission/submission.svelte.js';

export interface ConversionRoutes {
	dryRun(task: ConvertTask): Promise<ApiResult<ConversionPreview>>;
	start(body: StartConversion): Promise<ApiResult<JobResource>>;
}

/** The destination option that copies a pose workflow instead of filling one. */
export const newWorkflow = '\u0000new';

/** Labello IDs name directories: no separators, no control characters, up to 128 bytes. */
export function validId(id: string): boolean {
	return (
		id.length > 0 &&
		new TextEncoder().encode(id).length <= 128 &&
		id !== '.' &&
		id !== '..' &&
		// eslint-disable-next-line no-control-regex
		!/[\u0000-\u001f\u007f/\\]/.test(id)
	);
}

type Outcomes = Record<string, JobResource['outcome']>;
interface Unanswered {
	id: string;
	before: Outcomes | undefined;
}

const outcomes = (runs: readonly JobResource[] | undefined): Outcomes | undefined =>
	runs && Object.fromEntries(runs.map((job) => [job.id, job.outcome ?? null]));

/** New since `before`, or a finished one that was taken up again. */
const began = (job: JobResource, before: Outcomes) =>
	!(job.id in before) || (!!before[job.id] && (job.outcome ?? null) !== before[job.id]);

/** Whether a failure proves that nothing started. */
function refused(failure: ApiFailure, again: boolean): boolean {
	if (outcomeUnknown(failure)) return false;
	const status = statusOf(failure) ?? 0;
	return !again || (status < 500 && ![401, 403, 429].includes(status));
}

const outcomeOf = (preview: ConversionPreview) => JSON.stringify({ ...preview, revision: '' });

/**
 * Which workflow to convert and where its poses go, with the live count of
 * what would be converted (decision U1). Start submits the count's revision;
 * a stale one is counted again silently and starts when nothing changed.
 */
export class ConversionForm {
	source = $state('');
	destination = $state('');
	/** With `newWorkflow`: the pose workflow to copy, and the copy's ID. */
	copyFrom = $state('');
	newId = $state('');
	/** The workflow each conversion-made destination was copied from, once found. */
	copied = $state<Record<string, string>>({});
	preview = $state<ConversionPreview | null>(null);
	previewKey = $state<string | null>(null);
	counting = $state(false);
	failure = $state<ApiFailure | null>(null);
	readonly submission: Submission<ConvertTask, ConversionPreview>;

	/**
	 * Starts whose answer never arrived, by the task they were for: the operation
	 * a retry repeats, and the dataset's conversions as they were before it.
	 */
	#unanswered = $state.raw<Record<string, Unanswered>>({});
	#runs: () => readonly JobResource[] | undefined;
	#stopped = false;

	constructor(
		readonly datasetId: string,
		private readonly routes: ConversionRoutes,
		private readonly schema: () => DatasetSchema | undefined,
		private readonly manifest: () => CapabilityManifest | undefined,
		/** This account's conversions of the dataset, once listed. */
		runs: () => readonly JobResource[] | undefined = () => undefined
	) {
		this.#runs = runs;
		this.submission = new Submission(
			{
				check: (task) => routes.dryRun(task),
				submit: async (task, revision) => {
					const key = JSON.stringify(task);
					const lost = this.#unanswered[key];
					const start = lost ?? { id: newOperationId(), before: outcomes(this.#runs()) };
					const answer = await routes.start({ task, revision, operationId: start.id });
					// A refusal for who is asking says nothing about a start sent earlier.
					if (answer.ok || refused(answer.failure, !!lost)) this.#settle(key);
					else this.#unanswered = { ...this.#unanswered, [key]: start };
					return answer;
				},
				outcome: outcomeOf,
				ready: (preview) => !preview.blockers.length
			},
			() => this.key ?? ''
		);
	}

	/** Whether this selection was started without learning if that worked. */
	unanswered(key = this.key): boolean {
		return !!key && key in this.#unanswered;
	}

	#settle(key: string): void {
		this.#unanswered = Object.fromEntries(
			Object.entries(this.#unanswered).filter(([entry]) => entry !== key)
		);
	}

	/** A conversion that began since an unanswered start answers it. */
	reconcile(): boolean {
		const runs = this.#runs();
		const answered = Object.entries(this.#unanswered).filter(([, { before }]) =>
			runs?.some((job) => before && began(job, before))
		);
		for (const [key] of answered) {
			this.#settle(key);
			this.submission.forget(key);
		}
		return answered.length > 0;
	}

	/** The panel closed: requests on their way land, nothing follows them. */
	stop(): void {
		this.#stopped = true;
	}

	#pairs(): [string, string][] {
		return (this.manifest()?.conversions ?? [])
			.filter((entry) => entry.inPlaceSelection === 'source_boxes_at_start')
			.map((entry) => [entry.source.id, entry.destination.id]);
	}

	get sources(): SchemaTask[] {
		const kinds = this.#pairs().map(([source]) => source);
		return (this.schema()?.tasks ?? []).filter(
			(task) => task.enabled && task.classIds.length === 1 && kinds.includes(task.kindId)
		);
	}

	/** Workflows that can hold the result: same single class, not guided by another workflow. */
	get templates(): SchemaTask[] {
		const source = this.sources.find((task) => task.taskId === this.source);
		if (!source) return [];
		const kinds = this.#pairs()
			.filter(([from]) => from === source.kindId)
			.map(([, to]) => to);
		return (this.schema()?.tasks ?? []).filter(
			(task) =>
				task.enabled &&
				kinds.includes(task.kindId) &&
				task.classIds.length === 1 &&
				task.classIds[0] === source.classIds[0]
		);
	}

	get destinations(): SchemaTask[] {
		const open = this.templates.filter(
			(task) => task.guideTaskId === null || task.guideTaskId === this.source
		);
		// A canceled conversion leaves the workflow it created disabled; it can be resumed.
		const staged = (this.schema()?.tasks ?? []).filter(
			(task) => !task.enabled && !!this.source && task.guideTaskId === this.source
		);
		return [...open, ...staged];
	}

	/** Fill what the user hasn't chosen, or what no longer fits. */
	autofill(): void {
		if (!this.sources.some((task) => task.taskId === this.source)) {
			// A conversion already under way is the likeliest one to continue.
			const guided = (this.schema()?.tasks ?? []).map((task) => task.guideTaskId);
			const first = this.sources.find((task) => guided.includes(task.taskId)) ?? this.sources[0];
			this.source = first?.taskId ?? '';
			this.destination = '';
		}
		const known = this.destinations;
		if (
			this.destination !== newWorkflow
				? !known.some((task) => task.taskId === this.destination)
				: !this.templates.length
		) {
			const best = known.find((task) => task.guideTaskId === this.source) ?? known[0];
			this.destination = best?.taskId ?? (this.templates.length ? newWorkflow : '');
		}
		if (!this.templates.some((task) => task.taskId === this.copyFrom)) {
			this.copyFrom = this.templates[0]?.taskId ?? '';
		}
		if (!this.newId) this.newId = this.#freeId(`${this.source}-poses`);
	}

	chooseSource(taskId: string): void {
		this.source = taskId;
		this.newId = '';
		this.autofill();
	}

	#freeId(base: string): string {
		const taken = (this.schema()?.tasks ?? []).map((task) => task.taskId);
		let id = base;
		for (let next = 2; taken.includes(id); next += 1) id = `${base}-${next}`;
		return id;
	}

	get idError(): 'invalid' | 'taken' | null {
		if (this.destination !== newWorkflow) return null;
		if (!validId(this.newId.trim())) return 'invalid';
		return this.schema()?.tasks.some((task) => task.taskId === this.newId.trim()) ? 'taken' : null;
	}

	get task(): ConvertTask | null {
		if (!this.source || !this.destination || this.idError) return null;
		const base = { datasetId: this.datasetId, sourceTask: this.source };
		return this.destination === newWorkflow
			? this.copyFrom
				? { ...base, destinationTask: this.newId.trim(), copyWorkflow: this.copyFrom }
				: null
			: {
					...base,
					destinationTask: this.destination,
					...(this.copied[this.destination] ? { copyWorkflow: this.copied[this.destination] } : {})
				};
	}

	/**
	 * A conversion that created its workflow is resumed and counted only under
	 * its original request, which names the workflow it copied. The job does
	 * not report that name, so ask with each candidate.
	 */
	async #findOriginal(task: ConvertTask): Promise<boolean> {
		const destination = this.destinations.find((entry) => entry.taskId === task.destinationTask);
		if (task.copyWorkflow || destination?.guideTaskId !== task.sourceTask) return false;
		for (const { taskId } of this.templates) {
			if (this.#stopped) return false;
			if (taskId === task.destinationTask) continue;
			const answer = await this.routes.dryRun({ ...task, copyWorkflow: taskId });
			if (!answer.ok || !(answer.value.images || !answer.value.blockers.length)) continue;
			this.copied[task.destinationTask] = taskId;
			return true;
		}
		return false;
	}

	get key(): string | null {
		return this.task && JSON.stringify(this.task);
	}

	get current(): boolean {
		return !!this.preview && this.previewKey === this.key && !this.counting;
	}

	get blockedBy(): 'noSource' | 'noDestination' | 'id' | 'counting' | 'failed' | 'blockers' | null {
		if (!this.source) return 'noSource';
		if (this.idError) return 'id';
		if (!this.task) return 'noDestination';
		if (!this.current) return this.failure && !this.counting ? 'failed' : 'counting';
		return this.preview!.blockers.length ? 'blockers' : null;
	}

	async refresh(force = false): Promise<boolean> {
		if (this.counting || this.#stopped) return false;
		if (force) this.previewKey = null;
		this.counting = true;
		try {
			for (let round = 0; round < 4; round += 1) {
				const { key, task } = this;
				if (!task || this.previewKey === key) break;
				const answer = await this.routes.dryRun(task);
				if (!answer.ok) {
					this.failure = answer.failure;
					return false;
				}
				if (
					!answer.value.images &&
					answer.value.blockers.length &&
					(await this.#findOriginal(task))
				)
					continue;
				this.preview = answer.value;
				this.previewKey = key;
				this.failure = null;
			}
		} finally {
			this.counting = false;
		}
		return this.current;
	}

	/** The single Start conversion action. Returns the admitted job, or null. */
	async submit(): Promise<JobResource | null> {
		if (this.blockedBy) return null;
		const { key, task, preview } = this;
		return this.submission.run(task!, preview!, (changed) => {
			// After an edit the new choice is counted by itself.
			if (this.key !== key) return;
			this.preview = changed;
			this.previewKey = key;
		});
	}
}

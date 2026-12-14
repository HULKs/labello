import { getContext, setContext } from 'svelte';
import type { Configuration, FieldError } from '#lib/api/contract.js';
import { outcomeUnknown, statusOf } from '#lib/api/errors.js';
import type { ApiFailure, ApiResult } from '#lib/api/settle.js';
import {
	changesBetween,
	pinProblems,
	problems,
	reapply,
	same,
	sectionOf,
	valueAt,
	type ConfigurationSection,
	type Pins
} from './configuration.js';
import type { DraftRef, StagedDrafts, StoredDraft } from './recovery.js';

export interface ConfigurationRoutes {
	read(datasetId: string): Promise<ApiResult<Configuration>>;
	save(datasetId: string, body: Configuration): Promise<ApiResult<Configuration>>;
}

/**
 * The staged configuration every admin section edits, saved as one atomic,
 * revision-checked write (ADM-08). People, workflows and queue settings are
 * one form: whichever section a change was made in, Save sends all of them.
 */
export class ConfigurationEditor {
	/** What the staged changes started from. */
	baseline = $state.raw<Configuration | null>(null);
	staged = $state<Configuration | null>(null);
	saving = $state(false);
	failure = $state.raw<ApiFailure | null>(null);
	/** What someone else saved meanwhile; the changes wait for reapply or discard. */
	conflict = $state.raw<Configuration | null>(null);
	/** Changes a previous visit left on this device, waiting for a decision. */
	recovered = $state.raw<StoredDraft | null>(null);
	recovering = $state(false);
	/** Staged changes could not be kept on this device. */
	unprotected = $state(false);
	/** A save got no answer, and what is saved now hasn't been read since. */
	unsure = $state(false);
	/** Unknown until the dataset's schema is read: saved points stay locked and unsaved. */
	pins = $state.raw<Pins>(undefined);
	/** By model: output classes of a newly chosen file that still need a decision. */
	undecided = $state.raw<Record<string, readonly number[]>>({});
	#rejected = $state.raw<{ errors: FieldError[]; submitted: Configuration } | null>(null);
	/** This editor's record on the device, and the records its changes came from. */
	#kept: DraftRef | undefined;
	#restored: readonly DraftRef[] = [];
	#opened = false;
	#closed = false;

	readonly dirty = $derived(
		!!this.baseline && !!this.staged && !same(this.baseline, $state.snapshot(this.staged))
	);
	readonly changes = $derived(
		this.baseline && this.staged && this.dirty
			? changesBetween(this.baseline, $state.snapshot(this.staged))
			: []
	);
	/** The client's checks, then what the server refused and nobody has changed since. */
	readonly errors = $derived.by<FieldError[]>(() => {
		const staged = this.staged;
		if (!staged) return [];
		const found = [
			...problems(staged),
			...staged.prelabelConfigs.flatMap((model, index) =>
				this.undecided[model.configId]?.length
					? [{ path: `prelabelConfigs[${index}].yolo`, code: 'chooseClasses', params: {} }]
					: []
			),
			...(this.baseline ? pinProblems(this.baseline, staged, this.pins) : [])
		];
		const rejected = this.#rejected;
		if (!rejected) return found;
		return [
			...found,
			...rejected.errors.filter((error) =>
				same(valueAt(staged, error.path), valueAt(rejected.submitted, error.path))
			)
		];
	});

	constructor(
		readonly datasetId: string,
		private readonly routes: ConfigurationRoutes,
		private readonly drafts: StagedDrafts
	) {}

	/** The client's own checks stop Save; what the server refused may depend on other fields. */
	blocks(error: FieldError): boolean {
		return !this.#rejected?.errors.includes(error);
	}

	/** The staged changes on top of `current`, without applying them. */
	preview(current: Configuration): Configuration {
		return this.baseline && this.staged
			? reapply(this.baseline, $state.snapshot(this.staged), current)
			: current;
	}

	errorAt(path: string): FieldError | undefined {
		return this.errors.find((error) => error.path === path);
	}

	errorsIn(section: ConfigurationSection): FieldError[] {
		return this.errors.filter((error) => sectionOf(error.path) === section);
	}

	/** A fresh read. Staged changes are never replaced by it. */
	receive(current: Configuration): void {
		if (!this.#opened) {
			this.#opened = true;
			const draft = this.drafts.read();
			if (draft && !same(draft.baseline, draft.staged)) this.recovered = draft;
		}
		if (this.dirty || this.saving || this.conflict) return;
		this.#adopt(current);
	}

	#adopt(current: Configuration): void {
		this.baseline = current;
		this.staged = structuredClone(current);
		this.#rejected = null;
		this.failure = null;
		this.unsure = false;
	}

	/** The admin area closed. A save on its way still lands, and the draft it saved is forgotten. */
	close(): void {
		this.#closed = true;
	}

	/** Keep staged changes on this device. Call whenever they may have changed. */
	protect(): void {
		if (this.#closed) return;
		if (!this.baseline || !this.staged) return;
		if (this.dirty) {
			const staged = $state.snapshot(this.staged);
			const kept = this.drafts.write({ baseline: this.baseline, staged }, this.#restored);
			this.unprotected = !kept;
			this.#kept = kept ?? this.#kept;
		} else {
			this.unprotected = false;
			this.#forget();
			if (this.unsure) void this.#reread();
		}
	}

	/** Nothing is staged any more, but an unanswered save may have changed what is saved. */
	async #reread(): Promise<void> {
		const current = await this.routes.read(this.datasetId);
		if (current.ok && !this.#closed) this.receive(current.value);
	}

	/** Another tab removed `key`: what is still unsaved here is kept again. */
	removed(key: string | null): void {
		if (this.dirty && (key === null || key === this.#kept?.key)) this.protect();
	}

	/** The changes are saved or dropped: exactly the records that held them go. */
	#forget(): void {
		this.drafts.forget(this.#kept ? [this.#kept, ...this.#restored] : this.#restored);
		this.#kept = undefined;
		this.#restored = [];
	}

	/** Whether everything is saved now. */
	async save(): Promise<boolean> {
		if (!this.baseline || !this.staged || this.saving) return false;
		const kept = $state.snapshot(this.staged);
		const submitted: Configuration = {
			...kept,
			expectedRevision: this.baseline.expectedRevision
		};
		this.saving = true;
		this.failure = null;
		const answer = await this.routes.save(this.datasetId, submitted);
		if (this.#closed) {
			if (answer.ok && same($state.snapshot(this.staged), kept)) this.#forget();
			return answer.ok;
		}
		if (answer.ok) {
			// Typing continued while the request was out: keep it on the new revision.
			const later = reapply(submitted, $state.snapshot(this.staged), answer.value);
			this.#adopt(answer.value);
			this.staged = later;
			this.saving = false;
			this.protect();
			return true;
		}
		// Still saving until a conflict is read: a second Save would only meet it again.
		await this.#refused(answer.failure, submitted);
		this.saving = false;
		return false;
	}

	async #refused(failure: ApiFailure, submitted: Configuration): Promise<void> {
		const status = statusOf(failure);
		if (status === 409) {
			const current = await this.routes.read(this.datasetId);
			if (current.ok) {
				this.conflict = current.value;
				this.unsure = false;
			} else this.failure = current.failure;
			return;
		}
		this.unsure ||= outcomeUnknown(failure);
		if (failure.kind === 'rejected' && status === 400 && failure.envelope.fieldErrors.length) {
			this.#rejected = { errors: failure.envelope.fieldErrors, submitted };
			return;
		}
		this.failure = failure;
	}

	/** Put my changes on top of what is saved now. Nothing is sent yet. */
	reapply(): void {
		if (!this.baseline || !this.staged || !this.conflict) return;
		const next = this.preview(this.conflict);
		this.baseline = this.conflict;
		this.conflict = null;
		this.staged = next;
		this.protect();
	}

	/** Put a workflow's saved points back, or the whole workflow if it was removed. */
	restorePoints(taskId: string): void {
		const tasks = this.staged?.tasks;
		const at = this.baseline?.tasks.findIndex((task) => task.taskId === taskId) ?? -1;
		if (!tasks || at < 0) return;
		const saved = structuredClone(this.baseline!.tasks[at]!);
		const staged = tasks.find((task) => task.taskId === taskId);
		if (!staged) tasks.splice(at, 0, saved);
		else Object.assign(staged, { annotationType: saved.annotationType, skeleton: saved.skeleton });
	}

	/** Drop every staged change, including roles. */
	discard(): void {
		const current = this.conflict ?? this.baseline;
		const { unsure } = this;
		this.conflict = null;
		this.undecided = {};
		if (current) this.#adopt(current);
		this.unsure = unsure;
		this.protect();
	}

	/**
	 * Restore what a previous visit left. The configuration is read again first,
	 * which authorizes the person again, and the changes go on top of it.
	 */
	async restore(): Promise<void> {
		const draft = this.recovered;
		if (!draft || this.recovering) return;
		this.recovering = true;
		this.failure = null;
		const current = await this.routes.read(this.datasetId);
		this.recovering = false;
		// Discarded, or the area closed, while the answer was on its way.
		if (this.#closed || this.recovered !== draft) return;
		if (!current.ok) {
			this.failure = current.failure;
			return;
		}
		this.#adopt(current.value);
		this.staged = reapply(draft.baseline, draft.staged, current.value);
		this.recovered = null;
		this.#restored = draft.refs;
		this.protect();
	}

	discardRecovered(): void {
		if (this.recovered) this.drafts.forget(this.recovered.refs);
		this.recovered = null;
		this.failure = null;
	}
}

const editorKey = Symbol('labello-configuration');

export function provideConfiguration(editor: () => ConfigurationEditor): void {
	setContext(editorKey, editor);
}

/** The editor of the dataset whose admin area is open. */
export function useConfiguration(): () => ConfigurationEditor {
	const editor = getContext<(() => ConfigurationEditor) | undefined>(editorKey);
	if (!editor) throw new Error('No dataset configuration is open');
	return editor;
}

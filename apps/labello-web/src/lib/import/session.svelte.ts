import type { ApiFailure, LabelloApi } from '#lib/api/client.js';
import type { JobResource } from '#lib/api/contract.js';
import { newOperationId } from '#lib/api/errors.js';
import type { Folder } from './folder.js';
import { ImportForm } from './form.svelte.js';
import { workerHasher, type HashBlob } from './hashing.js';
import { dropImportRecord, importRecord, saveImportRecord, type SourceFile } from './record.js';
import { FolderUpload } from './upload.svelte.js';

type Api = Pick<LabelloApi, 'imports' | 'jobs'>;

/** What the user already called the dataset, when a folder starts over. */
export interface Wanted {
	name?: string;
	datasetId?: string;
}

export type Started = { session: ImportSession } | { failure: ApiFailure } | null;

const attempts = 3;

/**
 * Sessions of this tab, by account and job. A browser can't reopen a folder,
 * so a session outlives its screen: coming back continues where it stopped.
 */
const sessions: Record<string, ImportSession> = {};
const keyOf = (userId: string, jobId: string) => `${userId}\n${jobId}`;

/**
 * One import from the chosen folder to its end. It owns the job ID, the
 * folder, the manifest of what this browser registered, the hashing worker,
 * the upload and the form. The record in browser storage is only a recovery
 * copy for a reload; nothing here depends on storage working.
 *
 * `open` and `close` follow the screen. Closing aborts one signal, which every
 * step checks before it creates a worker or sends another request.
 */
export class ImportSession {
	folder = $state.raw<Folder>();
	upload = $state.raw<FolderUpload | null>(null);
	/** Settings are editable only after the saved draft or an owned empty job is known. */
	restoration = $state<'loading' | 'ready' | 'failed'>('loading');
	detectFailed = $state(false);
	form: ImportForm;
	/** Null for a job this tab created and registered nothing in; undefined when unknown. */
	#manifest: string | null | undefined;
	#files: SourceFile[] | undefined;
	#wanted: Wanted = {};
	#work = new AbortController();
	#hasher: ReturnType<typeof workerHasher> | null = null;

	private constructor(
		private readonly api: Api,
		readonly userId: string,
		readonly jobId: string
	) {
		this.form = new ImportForm(jobId, api.imports, '', this.#work.signal);
	}

	/** The session of a job: this tab's own, or one that has to establish its source first. */
	static of(api: Api, userId: string, jobId: string): ImportSession {
		return (sessions[keyOf(userId, jobId)] ??= new ImportSession(api, userId, jobId));
	}

	/**
	 * Start an import of `folder`. The server answers a start whose destination
	 * matches an open import with that import, without saying so. Each start
	 * therefore reserves a destination of its own, which makes the job new for
	 * certain; the first check replaces it with the ID the user chose.
	 */
	static async start(
		api: Api,
		userId: string,
		folder: Folder,
		signal: AbortSignal,
		wanted: Wanted = {}
	): Promise<Started> {
		const key = newOperationId();
		const body = {
			folderName: folder.name,
			source: { transport: 'browser_folder' as const },
			datasetId: `upload-${newOperationId()}`
		};
		for (let attempt = 1; !signal.aborted; attempt += 1) {
			const answer = await api.imports.start(body, key);
			if (answer.ok) {
				// Kept even when the screen is gone, so opening the import later continues it.
				const { id } = answer.value;
				const session = new ImportSession(api, userId, id);
				sessions[keyOf(userId, id)] = session;
				session.folder = folder;
				session.#manifest = null;
				session.#wanted = wanted;
				return { session };
			}
			// A lost answer is asked for again with the same key, which starts only one job.
			if (answer.failure.kind !== 'unreachable' || attempt === attempts)
				return { failure: answer.failure };
		}
		return null;
	}

	/** The screen opened: find out what the server has and continue from there. */
	open(): void {
		this.close();
		this.#work = new AbortController();
		this.restoration = 'loading';
		this.form = new ImportForm(
			this.jobId,
			this.api.imports,
			this.folder?.name ?? '',
			this.#work.signal
		);
		if (this.#wanted.name) this.form.setName(this.#wanted.name);
		if (this.#wanted.datasetId) this.form.setDatasetId(this.#wanted.datasetId);
		void this.#restore(this.#work.signal);
	}

	/** The screen closed: nothing more is sent, and the folder stays for coming back. */
	close(): void {
		this.#work.abort();
		this.upload?.stop();
		this.form.withdraw();
		this.#closeHasher();
	}

	/** The import ended: nothing of it stays in this browser. */
	end(): void {
		this.close();
		delete sessions[keyOf(this.userId, this.jobId)];
		dropImportRecord(this.userId, this.jobId);
	}

	/** Upload this folder for this import. It must be the one registered before, if any was. */
	choose(folder: Folder): void {
		this.upload?.stop();
		this.folder = folder;
		if (!this.form.provenance) this.form.provenance = `Browser folder “${folder.name}”`;
		this.form.sourceReady = false;
		this.form.detection = null;
		this.upload = new FolderUpload(
			this.jobId,
			folder.entries,
			this.api.imports,
			this.#hash,
			newOperationId,
			{
				// Another tab may have registered files since: its record is the newest word.
				known: () =>
					this.#manifest ?? importRecord(this.userId, this.jobId)?.manifest ?? this.#manifest,
				remember: (manifest) => {
					this.#manifest = manifest;
					saveImportRecord(this.userId, this.jobId, { manifest, files: [] });
				}
			}
		);
		this.resume();
	}

	/** Continue the upload after a failure or a closed screen. */
	resume(): void {
		if (this.upload && !this.upload.done) void this.#run(this.upload, this.#work.signal);
	}

	/**
	 * The server can't replace registered files, so another folder needs another
	 * import. The user asks for it: this one is cancelled and its names carry over.
	 */
	async startOver(folder: Folder): Promise<Started> {
		const { signal } = this.#work;
		const wanted = {
			name: this.form.name.trim() || undefined,
			datasetId: this.form.datasetId.trim() || undefined
		};
		const cancelled = await this.api.jobs.cancel(this.jobId);
		if (!cancelled.ok) return { failure: cancelled.failure };
		return ImportSession.start(this.api, this.userId, folder, signal, wanted);
	}

	/** Ask again what the uploaded files hold. */
	detect(): void {
		void this.#sourceReady(this.#work.signal);
	}

	readonly #hash: HashBlob = (blob, onBytes) => {
		this.#work.signal.throwIfAborted();
		this.#hasher ??= workerHasher();
		return this.#hasher.hash(blob, onBytes);
	};

	#closeHasher(): void {
		this.#hasher?.close();
		this.#hasher = null;
	}

	retryRestore(): void {
		if (this.restoration !== 'failed' || this.#work.signal.aborted) return;
		this.restoration = 'loading';
		void this.#restore(this.#work.signal);
	}

	async #restore(signal: AbortSignal): Promise<void> {
		const saved = await this.api.imports.draft(this.jobId);
		if (signal.aborted) return;
		// A sealed source needs no folder: a check sealed it, even when its draft was lost.
		let sealed = saved.ok;
		if (saved.ok) this.form.adopt(saved.value);
		else {
			if (saved.failure.kind !== 'rejected' || saved.failure.status !== 404) {
				this.restoration = 'failed';
				return;
			}
			const job = await this.api.jobs.get(this.jobId);
			if (signal.aborted) return;
			if (
				!job.ok ||
				job.value.id !== this.jobId ||
				job.value.creator !== this.userId ||
				job.value.kind !== 'import' ||
				job.value.phase !== 'queued' ||
				job.value.outcome
			) {
				this.restoration = 'failed';
				return;
			}
			sealed = needsNoFolder(job.value);
		}
		this.restoration = 'ready';
		if (sealed || this.upload?.done) await this.#sourceReady(signal);
		else if (this.upload) this.resume();
		else if (this.folder) this.choose(this.folder);
	}

	/** Every upload ends here, first or resumed. */
	async #run(upload: FolderUpload, signal: AbortSignal): Promise<void> {
		await upload.start(signal);
		if (signal.aborted || upload !== this.upload || !upload.done) return;
		this.#closeHasher();
		this.#files = upload.sources;
		saveImportRecord(this.userId, this.jobId, {
			manifest: this.#manifest ?? null,
			files: this.#files
		});
		await this.#sourceReady(signal);
	}

	async #sourceReady(signal: AbortSignal): Promise<void> {
		const { form } = this;
		form.files = this.#files ?? importRecord(this.userId, this.jobId)?.files ?? [];
		form.sourceReady = true;
		if (!form.detection) {
			const detection = await this.api.imports.detection(this.jobId);
			if (signal.aborted) return;
			this.detectFailed = !detection.ok;
			if (detection.ok) form.detect(detection.value);
		}
		await form.settle();
	}
}

// A queued browser upload carries reselectFolder. The server has already copied a
// queued server-directory source, including a folder with zero matching files.
const needsNoFolder = (job: JobResource) =>
	job.recoverableAction === 'editImport' ||
	(job.kind === 'import' && job.phase === 'queued' && !job.recoverableAction);

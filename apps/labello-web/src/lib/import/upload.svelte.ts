import type { ApiResult } from '#lib/api/client.js';
import type {
	ChunkProgress,
	ImportFileRegistration,
	RegisteredImportFile,
	RegisterImportFilesResult
} from '#lib/api/contract.js';
import { decimal } from '#lib/api/shape.js';
import type { FolderEntry } from './folder.js';
import type { HashBlob } from './hashing.js';

/** The import routes the upload uses, as in `LabelloApi['imports']`. */
export interface UploadRoutes {
	register(
		jobId: string,
		files: ImportFileRegistration[],
		key: string
	): Promise<ApiResult<RegisterImportFilesResult>>;
	resume(
		jobId: string,
		files: ImportFileRegistration[]
	): Promise<ApiResult<(RegisteredImportFile | null)[]>>;
	chunk(
		jobId: string,
		fileId: string,
		chunk: { body: Blob; offset: number; digest: string; key: string }
	): Promise<ApiResult<ChunkProgress>>;
}

export type UploadPhase = 'idle' | 'hashing' | 'registering' | 'uploading' | 'done' | 'failed';
export type UploadProblem = 'unreadable' | 'rejected' | 'unreachable' | 'noProgress';

/** Registration batches and chunk bounds of the browser transport (docs/import.md). */
export const registerBatch = 256;
export const chunkBytes = 8 * 1024 * 1024;
const attempts = 3;

interface Tracked extends FolderEntry {
	blake3?: string;
	fileId?: string;
	accepted: number;
}

/**
 * Uploads one chosen folder into an import job: hash every file in the
 * background, register in batches, then send bounded chunks, each with its
 * own digest and idempotency key. A chunk that the server answers without
 * moving the offset fails visibly instead of looping (decision D04). After a
 * reload the same folder resumes from the server's recorded offsets.
 */
export class FolderUpload {
	phase = $state<UploadPhase>('idle');
	problem = $state<UploadProblem | null>(null);
	hashedBytes = $state(0);
	uploadedBytes = $state(0);
	readonly totalBytes: number;
	readonly files: number;
	#entries: Tracked[];
	#run = 0;

	constructor(
		readonly jobId: string,
		entries: readonly FolderEntry[],
		private readonly routes: UploadRoutes,
		private readonly hash: HashBlob,
		private readonly newKey: () => string = () => crypto.randomUUID()
	) {
		this.#entries = entries.map((entry) => ({ ...entry, accepted: 0 }));
		this.totalBytes = entries.reduce((sum, entry) => sum + entry.file.size, 0);
		this.files = entries.length;
	}

	get done(): boolean {
		return this.phase === 'done';
	}

	/** Stop after the request in flight; `start` again resumes. */
	stop(): void {
		this.#run += 1;
		if (this.phase !== 'done') this.phase = 'idle';
	}

	/** Hash, register (or resume) and upload. Safe to call again after a failure. */
	async start(resume = false): Promise<void> {
		const run = ++this.#run;
		const live = () => run === this.#run;
		this.problem = null;
		try {
			this.phase = 'hashing';
			await this.#hashAll(live);
			if (!live()) return;
			this.phase = 'registering';
			if (!(await this.#register(resume, live))) return;
			this.phase = 'uploading';
			if (!(await this.#upload(live))) return;
			if (live()) this.phase = 'done';
		} catch {
			if (live()) this.#fail('unreadable');
		}
	}

	#fail(problem: UploadProblem): false {
		this.problem = problem;
		this.phase = 'failed';
		return false;
	}

	async #hashAll(live: () => boolean) {
		let finished = this.#entries
			.filter((entry) => entry.blake3)
			.reduce((sum, entry) => sum + entry.file.size, 0);
		this.hashedBytes = finished;
		for (const entry of this.#entries) {
			if (entry.blake3) continue;
			if (!live()) return;
			entry.blake3 = await this.hash(entry.file, (bytes) => {
				this.hashedBytes = finished + bytes;
			});
			finished += entry.file.size;
			this.hashedBytes = finished;
		}
	}

	#registration(entry: Tracked): ImportFileRegistration {
		return {
			clientFileId: entry.clientFileId,
			relativePath: entry.relativePath,
			byteSize: entry.file.size,
			blake3: entry.blake3 ?? null
		};
	}

	#record(entry: Tracked, file: RegisteredImportFile) {
		entry.fileId = file.fileId;
		entry.accepted = file.complete ? entry.file.size : (file.acceptedBytes ?? 0);
	}

	async #register(resume: boolean, live: () => boolean): Promise<boolean> {
		for (let start = 0; start < this.#entries.length; start += registerBatch) {
			if (!live()) return false;
			let batch = this.#entries.slice(start, start + registerBatch).filter((e) => !e.fileId);
			if (!batch.length) continue;
			if (resume) {
				const known = await this.routes.resume(
					this.jobId,
					batch.map((e) => this.#registration(e))
				);
				if (!known.ok)
					return this.#fail(known.failure.kind === 'unreachable' ? 'unreachable' : 'rejected');
				known.value.forEach((file, index) => {
					if (file) this.#record(batch[index]!, file);
				});
				batch = batch.filter((entry) => !entry.fileId);
				if (!batch.length) continue;
			}
			const key = this.newKey();
			const registrations = batch.map((entry) => this.#registration(entry));
			let answer = await this.routes.register(this.jobId, registrations, key);
			// A lost answer is retried with the same key, so the batch registers once.
			for (
				let retry = 1;
				!answer.ok && answer.failure.kind === 'unreachable' && retry < attempts;
				retry += 1
			) {
				answer = await this.routes.register(this.jobId, registrations, key);
			}
			if (!answer.ok)
				return this.#fail(answer.failure.kind === 'unreachable' ? 'unreachable' : 'rejected');
			const answered = answer.value.files ?? [];
			for (const entry of batch) {
				const file = answered.find((candidate) => candidate.clientFileId === entry.clientFileId);
				if (!file) return this.#fail('rejected');
				this.#record(entry, file);
			}
		}
		this.uploadedBytes = this.#entries.reduce((sum, entry) => sum + entry.accepted, 0);
		return true;
	}

	async #upload(live: () => boolean): Promise<boolean> {
		for (const entry of this.#entries) {
			while (entry.accepted < entry.file.size) {
				if (!live()) return false;
				const offset = entry.accepted;
				const body = entry.file.slice(offset, Math.min(entry.file.size, offset + chunkBytes));
				const digest = await this.hash(body);
				const key = this.newKey();
				let answer = await this.routes.chunk(this.jobId, entry.fileId!, {
					body,
					offset,
					digest,
					key
				});
				for (
					let retry = 1;
					!answer.ok && answer.failure.kind === 'unreachable' && retry < attempts;
					retry += 1
				) {
					answer = await this.routes.chunk(this.jobId, entry.fileId!, {
						body,
						offset,
						digest,
						key
					});
				}
				if (!answer.ok)
					return this.#fail(answer.failure.kind === 'unreachable' ? 'unreachable' : 'rejected');
				const accepted = answer.value.complete
					? entry.file.size
					: decimal(answer.value.acceptedOffset);
				if (accepted <= offset) return this.#fail('noProgress');
				this.uploadedBytes += accepted - offset;
				entry.accepted = accepted;
			}
		}
		return true;
	}
}

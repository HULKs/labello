import type { ApiResult } from '#lib/api/client.js';
import type {
	ChunkProgress,
	ImportFileRegistration,
	RegisteredImportFile,
	RegisterImportFilesResult
} from '#lib/api/contract.js';
import { decimal } from '#lib/api/shape.js';
import { isDescriptor, isImage, type FolderEntry } from './folder.js';
import type { HashBlob } from './hashing.js';
import type { SourceFile } from './record.js';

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
export type UploadProblem =
	| 'unreadable'
	| 'rejected'
	| 'unreachable'
	| 'noProgress'
	/** The server has no way to finish a file without bytes. */
	| 'emptyFile'
	/** The folder isn't the one this import registered: it needs a new import. */
	| 'changed'
	/** Nobody here knows what this import registered, so no folder can be matched. */
	| 'unknownSource';

export interface UploadMemory {
	/** The fingerprint of the files registered so far: null for none yet, undefined if unknown. */
	known: () => string | null | undefined;
	/** Called with the fingerprint before the first file is registered. */
	remember: (manifest: string) => void;
}

/** Registration batches and chunk bounds of the browser transport (docs/import.md). */
export const registerBatch = 256;
export const chunkBytes = 8 * 1024 * 1024;
const attempts = 3;

interface Tracked extends FolderEntry {
	blake3?: string;
	fileId?: string;
	accepted: number;
	complete: boolean;
}

/**
 * Uploads one chosen folder into an import job: hash every file in the
 * background, register in batches, then send bounded chunks, each with its
 * own digest and idempotency key. A chunk that the server answers without
 * moving the offset fails visibly instead of looping (decision D04). After a
 * reload the same folder resumes from the server's recorded offsets. Any other
 * folder stops before registering: the server can't forget files that are gone.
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
		private readonly newKey: () => string = () => crypto.randomUUID(),
		private readonly memory: UploadMemory = {
			known: () => null,
			remember: () => {}
		}
	) {
		this.#entries = entries.map((entry) => ({ ...entry, accepted: 0, complete: false }));
		this.totalBytes = entries.reduce((sum, entry) => sum + entry.file.size, 0);
		this.files = entries.length;
	}

	get done(): boolean {
		return this.phase === 'done';
	}

	/** Descriptors and one image per folder, which the import's settings refer to. */
	get sources(): SourceFile[] {
		const folders: Record<string, true> = {};
		return this.#entries.flatMap((entry): SourceFile[] => {
			if (!entry.fileId) return [];
			const source = { fileId: entry.fileId, path: entry.relativePath };
			if (isDescriptor(entry.relativePath)) return [{ ...source, image: false }];
			const folder = entry.relativePath.split('/').slice(0, -1).join('/');
			if (!isImage(entry.relativePath) || folders[folder]) return [];
			folders[folder] = true;
			return [{ ...source, image: true }];
		});
	}

	/** Stop after the request in flight; `start` again resumes. */
	stop(): void {
		this.#run += 1;
		if (this.phase !== 'done') this.phase = 'idle';
	}

	/** Hash, register (or resume) and upload. Safe to call again after a failure. */
	async start(signal?: AbortSignal): Promise<void> {
		const run = ++this.#run;
		const live = () => run === this.#run && !signal?.aborted;
		if (!live()) return;
		this.problem = null;
		if (this.memory.known() === undefined) {
			this.#fail('unknownSource');
			return;
		}
		try {
			this.phase = 'hashing';
			await this.#hashAll(live);
			if (!live()) return;
			this.phase = 'registering';
			const manifest = await this.#manifest();
			if (!live()) return;
			const known = this.memory.known();
			if (known !== null && known !== manifest) {
				this.#fail('changed');
				return;
			}
			this.memory.remember(manifest);
			if (!(await this.#register(known !== null, live))) return;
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

	/** One digest over every path, size and content digest. */
	#manifest(): Promise<string> {
		const lines = this.#entries.map((entry) =>
			JSON.stringify([entry.relativePath, entry.file.size, entry.blake3])
		);
		return this.hash(new Blob([lines.sort().join('\n')]));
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
		entry.complete = !!file.complete;
		entry.accepted = file.complete ? entry.file.size : (file.acceptedBytes ?? 0);
	}

	async #register(resume: boolean, live: () => boolean): Promise<boolean> {
		for (let start = 0; start < this.#entries.length; start += registerBatch) {
			if (!live()) return false;
			let batch = this.#entries.slice(start, start + registerBatch).filter((e) => !e.complete);
			if (!batch.length) continue;
			if (resume) {
				const known = await this.routes.resume(
					this.jobId,
					batch.map((e) => this.#registration(e))
				);
				if (!live()) return false;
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
				live() && !answer.ok && answer.failure.kind === 'unreachable' && retry < attempts;
				retry += 1
			) {
				answer = await this.routes.register(this.jobId, registrations, key);
			}
			if (!live()) return false;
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
		// Empty files first: one the server can't finish should not cost a whole upload.
		const order = [...this.#entries].sort((a, b) => Number(!!a.file.size) - Number(!!b.file.size));
		for (const entry of order) {
			// An empty file takes one empty chunk, which finishes it.
			while (!entry.complete) {
				if (!live()) return false;
				const offset = entry.accepted;
				const body = entry.file.slice(offset, Math.min(entry.file.size, offset + chunkBytes));
				const digest = await this.hash(body);
				const chunk = { body, offset, digest, key: this.newKey() };
				if (!live()) return false;
				let answer = await this.routes.chunk(this.jobId, entry.fileId!, chunk);
				for (
					let retry = 1;
					live() && !answer.ok && answer.failure.kind === 'unreachable' && retry < attempts;
					retry += 1
				) {
					answer = await this.routes.chunk(this.jobId, entry.fileId!, chunk);
				}
				if (!live()) return false;
				if (!answer.ok) {
					if (answer.failure.kind === 'unreachable') return this.#fail('unreachable');
					return this.#fail(entry.file.size ? 'rejected' : 'emptyFile');
				}
				entry.complete = answer.value.complete;
				const accepted = entry.complete ? entry.file.size : decimal(answer.value.acceptedOffset);
				if (!entry.complete && accepted <= offset)
					return this.#fail(entry.file.size ? 'noProgress' : 'emptyFile');
				this.uploadedBytes += accepted - offset;
				entry.accepted = accepted;
			}
		}
		return true;
	}
}

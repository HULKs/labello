import { getContext, setContext } from 'svelte';
import { newOperationId, outcomeUnknown, refusedAgain, statusOf } from '#lib/api/errors.js';
import type { ApiResult } from '#lib/api/settle.js';
import { imageFiles, uploadBatches, uploadRoot } from './upload.js';

export interface ImageRoutes {
	upload(datasetId: string, root: string, files: readonly File[]): Promise<ApiResult<void>>;
	scan(datasetId: string, operationId: string): Promise<ApiResult<unknown>>;
}

/**
 * Adding images to one dataset: a folder goes up in bounded batches, then the
 * folders are scanned. It belongs to the admin area, so it continues while
 * another section is open, and sends nothing more once the area is left.
 */
export class ImageUpload {
	sent = $state.raw<{ done: number; total: number } | null>(null);
	starting = $state(false);
	problem = $state.raw<'empty' | 'scan' | 'scanUnknown' | { done: number; total: number } | null>(
		null
	);
	/** The scan whose answer never arrived: trying again repeats it. */
	#unanswered: string | undefined;
	#stopped = false;

	constructor(
		readonly datasetId: string,
		private readonly routes: ImageRoutes,
		/** The dataset's configuration, jobs or images may have changed. */
		private readonly changed: () => void
	) {}

	get busy(): boolean {
		return !!this.sent || this.starting;
	}

	async scan(): Promise<void> {
		if (this.busy || this.#stopped) return;
		this.problem = null;
		await this.#scan(this.#unanswered);
	}

	async #scan(repeated?: string): Promise<void> {
		this.starting = true;
		const operation = repeated ?? newOperationId();
		const job = await this.routes.scan(this.datasetId, operation);
		this.starting = false;
		if (this.#stopped) return;
		this.#unanswered = undefined;
		if (!job.ok) {
			const { failure } = job;
			const unknown = repeated ? !refusedAgain(failure) : outcomeUnknown(failure);
			// A scan that did start may refuse its own repetition: the folders changed since.
			const taken = !!repeated && statusOf(failure) === 409;
			if (unknown) this.#unanswered = operation;
			this.problem ??= unknown || taken ? 'scanUnknown' : 'scan';
		}
		this.changed();
	}

	async upload(chosen: readonly File[]): Promise<void> {
		if (this.busy || this.#stopped || !chosen.length) return;
		const files = imageFiles(chosen);
		this.problem = files.length ? null : 'empty';
		if (!files.length) return;
		const root = uploadRoot(files);
		const total = files.length;
		let done = 0;
		this.sent = { done, total };
		for (const batch of uploadBatches(files)) {
			const answer = await this.routes.upload(this.datasetId, root, batch);
			if (this.#stopped) return;
			if (!answer.ok) {
				this.problem = { done, total };
				break;
			}
			done += batch.length;
			this.sent = { done, total };
		}
		// Whatever arrived becomes images, also when the rest did not.
		this.starting = done > 0;
		this.sent = null;
		if (done) await this.#scan();
	}

	/** The admin area closed: the batch on its way lands, nothing follows it. */
	stop(): void {
		this.#stopped = true;
	}
}

const uploadKey = Symbol('labello-image-upload');
export const provideImageUpload = (upload: ImageUpload) => setContext(uploadKey, upload);
export const useImageUpload = () => getContext<ImageUpload>(uploadKey);

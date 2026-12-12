/**
 * Thumbnails for the Inspect navigator. The list says which tiles it shows,
 * visible ones first; this loader fetches a few of them at a time, drops
 * what scrolls away, and keeps a bounded set of decoded-ready object URLs so
 * scrolling back shows them at once. The selected image's preview goes
 * first: while it is on its way, no new thumbnail starts.
 *
 * Everything belongs to one account and dataset. A change of either aborts
 * every request and revokes every URL, as does `dispose`.
 */
import { SvelteMap } from 'svelte/reactivity';
import type { ImageFetch } from '#lib/canvas/image-source.svelte.js';
import { imagePreviewUrl } from '#lib/data/dataset.svelte.js';

/** Requests in flight at once; the server serializes thumbnail work anyway. */
export const thumbnailConcurrency = 3;
/** Ready URL target; a larger rendered window stays pinned until it shrinks. */
export const thumbnailCacheLimit = 240;
/** A thumbnail is at most 256 px on its long edge. */
export const thumbnailByteLimit = 2 * 1024 * 1024;
/** Attempts after a Busy answer, with doubling delays. */
export const busyRetries = 3;
const busyDelay = 500;

export type ThumbnailState =
	{ kind: 'loading' } | { kind: 'ready'; url: string } | { kind: 'failed' };

export interface ThumbnailLoaderOptions {
	fetch?: ImageFetch;
	createUrl?: (blob: Blob) => string;
	revokeUrl?: (url: string) => void;
	wait?: (ms: number, signal: AbortSignal) => Promise<void>;
	concurrency?: number;
	cacheLimit?: number;
	baseUrl?: string;
}

class Busy extends Error {}

const sleep = (ms: number, signal: AbortSignal) =>
	new Promise<void>((resolve, reject) => {
		const timer = setTimeout(resolve, ms);
		signal.addEventListener(
			'abort',
			() => {
				clearTimeout(timer);
				reject(new Error('aborted'));
			},
			{ once: true }
		);
	});

export class ThumbnailLoader {
	/** What the list renders, by image ID. Absent means not asked for yet. */
	readonly states = new SvelteMap<string, ThumbnailState>();
	#fetch: ImageFetch;
	#createUrl: (blob: Blob) => string;
	#revokeUrl: (url: string) => void;
	#wait: (ms: number, signal: AbortSignal) => Promise<void>;
	#concurrency: number;
	#cacheLimit: number;
	#base: string;
	#scope: { userId: string; datasetId: string } | undefined;
	/** Wanted image IDs, most important first. */
	#wanted: string[] = [];
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- cache bookkeeping, never rendered
	#rendered = new Set<string>();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never rendered
	#inFlight = new Map<string, AbortController>();
	/** Ready URLs, oldest use first. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never rendered
	#ready = new Map<string, string>();
	#foreground = 0;

	constructor(options: ThumbnailLoaderOptions = {}) {
		this.#fetch =
			options.fetch ??
			((url, init) => globalThis.fetch(url, { ...init, credentials: 'same-origin' }));
		this.#createUrl = options.createUrl ?? ((blob) => URL.createObjectURL(blob));
		this.#revokeUrl = options.revokeUrl ?? ((url) => URL.revokeObjectURL(url));
		this.#wait = options.wait ?? sleep;
		this.#concurrency = options.concurrency ?? thumbnailConcurrency;
		this.#cacheLimit = options.cacheLimit ?? thumbnailCacheLimit;
		this.#base = options.baseUrl ?? '/api';
	}

	get inFlight(): number {
		return this.#inFlight.size;
	}

	get cached(): number {
		return this.#ready.size;
	}

	/** The account and dataset the thumbnails belong to; a change drops everything. */
	setScope(userId: string | undefined, datasetId: string): void {
		const next = userId ? { userId, datasetId } : undefined;
		if (next?.userId === this.#scope?.userId && next?.datasetId === this.#scope?.datasetId) return;
		this.#reset();
		this.#scope = next;
	}

	/**
	 * The tiles the list shows, visible first. Requests for anything else are
	 * aborted. During a fling keep rendered neighbours in memory without
	 * starting new requests for them until the viewport settles.
	 */
	want(imageIds: readonly string[], retainOnly: readonly string[] = []): void {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a local lookup, never rendered
		const wanted = new Set(imageIds);
		this.#wanted = [...wanted];
		for (const [id, controller] of this.#inFlight) {
			if (wanted.has(id)) continue;
			controller.abort();
			this.#inFlight.delete(id);
			this.states.delete(id);
		}
		for (const id of retainOnly) wanted.add(id);
		this.#rendered = wanted;
		for (const [id, state] of this.states) {
			if (state.kind === 'failed' && !wanted.has(id)) this.states.delete(id);
		}
		for (const id of this.#wanted) {
			const url = this.#ready.get(id);
			if (url === undefined) continue;
			// Refresh its place in the eviction order.
			this.#ready.delete(id);
			this.#ready.set(id, url);
		}
		this.#evict();
		this.#pump();
	}

	/**
	 * A fetch for the selected image: thumbnails wait while it is on its way,
	 * so the image being inspected is never queued behind the list.
	 */
	readonly foregroundFetch: ImageFetch = async (url, init) => {
		this.#foreground += 1;
		try {
			return await this.#fetch(url, init);
		} finally {
			this.#foreground -= 1;
			this.#pump();
		}
	};

	dispose(): void {
		this.#reset();
		this.#scope = undefined;
	}

	#reset(): void {
		for (const controller of this.#inFlight.values()) controller.abort();
		this.#inFlight.clear();
		for (const url of this.#ready.values()) this.#revokeUrl(url);
		this.#ready.clear();
		this.states.clear();
		this.#wanted = [];
		this.#rendered.clear();
	}

	#pump(): void {
		if (!this.#scope || this.#foreground > 0) return;
		for (const id of this.#wanted) {
			if (this.#inFlight.size >= this.#concurrency) return;
			if (this.states.has(id)) continue;
			this.#start(id, this.#scope);
		}
	}

	#start(imageId: string, scope: { userId: string; datasetId: string }): void {
		const controller = new AbortController();
		this.#inFlight.set(imageId, controller);
		this.states.set(imageId, { kind: 'loading' });
		void this.#load(imageId, scope, controller.signal)
			.then(
				(blob) => {
					if (controller.signal.aborted || this.#scope !== scope) return;
					const url = this.#createUrl(blob);
					this.#ready.set(imageId, url);
					this.states.set(imageId, { kind: 'ready', url });
					this.#evict();
				},
				() => {
					if (controller.signal.aborted || this.#scope !== scope) return;
					this.states.set(imageId, { kind: 'failed' });
				}
			)
			.finally(() => {
				if (this.#inFlight.get(imageId) === controller) this.#inFlight.delete(imageId);
				if (this.#scope === scope) this.#pump();
			});
	}

	async #load(imageId: string, scope: { datasetId: string }, signal: AbortSignal): Promise<Blob> {
		const url = imagePreviewUrl(scope.datasetId, imageId, 'thumbnail_v1', this.#base);
		for (let attempt = 0; ; attempt += 1) {
			try {
				const response = await this.#fetch(url, { signal });
				if (response.status === 409) throw new Busy();
				if (!response.ok) throw new Error(`status ${response.status}`);
				const declared = Number(response.headers.get('content-length'));
				if (Number.isFinite(declared) && declared > thumbnailByteLimit)
					throw new Error('too large');
				const blob = await response.blob();
				if (blob.size > thumbnailByteLimit) throw new Error('too large');
				return blob;
			} catch (error) {
				if (!(error instanceof Busy) || attempt >= busyRetries || signal.aborted) throw error;
				await this.#wait(busyDelay * 2 ** attempt, signal);
			}
		}
	}

	/** Keep at most max(cacheLimit, unique rendered count), without evicting rendered tiles. */
	#evict(): void {
		if (this.#ready.size <= this.#cacheLimit) return;
		for (const [id, url] of this.#ready) {
			if (this.#ready.size <= this.#cacheLimit) return;
			if (this.#rendered.has(id)) continue;
			this.#ready.delete(id);
			this.states.delete(id);
			this.#revokeUrl(url);
		}
	}
}

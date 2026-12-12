/**
 * The image under the canvas: the Data Saver preview by default, and an
 * explicit, bounded "Load original detail" that swaps in the original
 * pixels (decision 04, CNV-34). Geometry and the viewport transform are in
 * original pixels, so the swap changes neither zoom, pan nor any object.
 *
 * The previous picture stays on screen until the next one has decoded
 * (design-system.md, What the image never shows). Superseded requests are
 * aborted and every object URL is revoked, so repeated claims do not hold
 * decoded images.
 */
import type { Size } from './geometry.js';

export interface ImageRef {
	datasetId: string;
	imageId: string;
}

/** Limits from the API contract (inventory 04 §4, docs/api.md). */
export const previewByteLimit = 16 * 1024 * 1024;
export const detailByteLimit = 64 * 1024 * 1024;
/** Pictures fetched ahead and held in memory until they are opened. */
export const preloadLimit = 4;
export const detailPixelLimit = 32 * 1024 * 1024;

export type ImageFetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

export type ImagePhase = 'idle' | 'loading' | 'ready' | 'failed';
export type DetailState = 'available' | 'loading' | 'loaded' | 'failed' | 'tooLarge';

export interface Picture {
	/** Keep the decoded element alive until the viewport can present it. */
	element?: HTMLImageElement;
	url: string;
	quality: 'preview' | 'original';
	/** Pixel size of the bytes on screen. */
	pixels: Size;
}

const encode = encodeURIComponent;

const keyOf = (ref: ImageRef) => `${encode(ref.datasetId)}/${encode(ref.imageId)}`;
export const sameImage = (a: ImageRef, b: ImageRef): boolean =>
	a.datasetId === b.datasetId && a.imageId === b.imageId;

export function previewUrl(ref: ImageRef, base = '/api'): string {
	return `${base}/datasets/${encode(ref.datasetId)}/images/${encode(ref.imageId)}/encoded-preview?profile=data_saver_v1`;
}

export function detailUrl(ref: ImageRef, base = '/api'): string {
	return `${base}/datasets/${encode(ref.datasetId)}/images/${encode(ref.imageId)}/detail`;
}

function headerSize(response: Response, width: string, height: string): Size | undefined {
	const w = Number(response.headers.get(width));
	const h = Number(response.headers.get(height));
	return Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0
		? { width: w, height: h }
		: undefined;
}

class Rejected extends Error {}

async function boundedBlob(response: Response, limit: number): Promise<Blob> {
	if (!response.ok) throw new Rejected(`status ${response.status}`);
	const declared = Number(response.headers.get('content-length'));
	if (Number.isFinite(declared) && declared > limit) throw new Rejected('too large');
	const blob = await response.blob();
	if (blob.size > limit) throw new Rejected('too large');
	return blob;
}

/** Decodes off the page, so the swap is instant and a broken file never reaches the canvas. */
export type Decoder = (url: string) => Promise<Size & { element?: HTMLImageElement }>;

export const browserDecoder: Decoder = async (url) => {
	const image = new Image();
	image.decoding = 'async';
	image.src = url;
	await image.decode();
	return { width: image.naturalWidth, height: image.naturalHeight, element: image };
};

/**
 * Whether decoded pixels match what the server measured. The canvas shows
 * stored pixels without EXIF rotation (`image-orientation: none`), and a
 * decoder may report the rotated size, so a swap of the two sides passes.
 */
export function decodedMatches(decoded: Size, expected: Size): boolean {
	return (
		(decoded.width === expected.width && decoded.height === expected.height) ||
		(decoded.width === expected.height && decoded.height === expected.width)
	);
}

interface Preview {
	picture: Picture;
	original: Size;
}

export interface ImageSourceOptions {
	fetch?: ImageFetch;
	decode?: Decoder;
	createUrl?: (blob: Blob) => string;
	revokeUrl?: (url: string) => void;
	baseUrl?: string;
}

export class ImageSource {
	phase = $state<ImagePhase>('idle');
	detail = $state<DetailState>('available');
	/** Original pixel size: the coordinate space of every object. */
	original = $state.raw<Size | undefined>();
	picture = $state.raw<Picture | undefined>();
	/** The image asked for, which may still be loading. */
	ref = $state.raw<ImageRef | undefined>();
	/** The image `picture` and `original` belong to: the pixels on screen. */
	shown = $state.raw<ImageRef | undefined>();
	#controller: AbortController | undefined;
	#detailController: AbortController | undefined;
	#fetch: ImageFetch;
	#decode: Decoder;
	#createUrl: (blob: Blob) => string;
	#revokeUrl: (url: string) => void;
	#base: string;
	/** Bounded decoded previews. Only load() can promote one to the canvas. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never rendered
	#ahead = new Map<string, { abort: AbortController; preview: Promise<Preview | undefined> }>();
	/** Object URLs created and not yet revoked, for the heap check. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never rendered
	#live = new Set<string>();

	constructor(options: ImageSourceOptions = {}) {
		this.#fetch =
			options.fetch ??
			((url, init) => globalThis.fetch(url, { ...init, credentials: 'same-origin' }));
		this.#decode = options.decode ?? browserDecoder;
		this.#createUrl = options.createUrl ?? ((blob) => URL.createObjectURL(blob));
		this.#revokeUrl = options.revokeUrl ?? ((url) => URL.revokeObjectURL(url));
		this.#base = options.baseUrl ?? '/api';
	}

	get liveUrls(): number {
		return this.#live.size;
	}

	/** Whether the decoded pixels on screen are `ref`'s, not the previous image's. */
	shows(ref: ImageRef): boolean {
		return !!this.picture && !!this.shown && sameImage(this.shown, ref);
	}

	/** Open an image. The current picture stays until the new one is ready. */
	async load(ref: ImageRef): Promise<void> {
		// The next object is often on the image already on screen.
		if (this.phase === 'ready' && this.shows(ref)) return;
		this.#controller?.abort();
		this.#detailController?.abort();
		const controller = new AbortController();
		this.#controller = controller;
		this.ref = ref;
		this.phase = 'loading';
		this.detail = 'available';
		try {
			const key = keyOf(ref);
			const ahead = this.#ahead.get(key);
			this.#ahead.delete(key);
			const cancel = () => ahead?.abort.abort();
			if (ahead) controller.signal.addEventListener('abort', cancel, { once: true });
			const prepared = ahead && (await ahead.preview);
			controller.signal.removeEventListener('abort', cancel);
			if (controller.signal.aborted) {
				if (prepared) this.#release(prepared.picture.url);
				return;
			}
			const { picture, original } = prepared ?? (await this.#preview(ref, controller.signal));
			if (controller.signal.aborted) {
				this.#release(picture.url);
				return;
			}
			this.#show(picture);
			this.original = original;
			this.shown = ref;
			this.phase = 'ready';
			this.detail = original.width * original.height > detailPixelLimit ? 'tooLarge' : 'available';
		} catch {
			if (controller.signal.aborted) return;
			// Another image's picture never stands in for one that failed.
			if (!this.shows(ref)) this.#clear();
			this.phase = 'failed';
		}
	}

	/**
	 * Fetch the previews of `refs`, nearest first, so opening them shows no wait.
	 * Replaces the previous list; what is no longer on it is dropped.
	 */
	preload(refs: readonly ImageRef[]): void {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a local list, never rendered
		const wanted = new Map(
			refs
				.filter((ref) => !this.shows(ref))
				.slice(0, preloadLimit)
				.map((ref) => [keyOf(ref), ref])
		);
		for (const [key, { abort, preview }] of this.#ahead) {
			if (wanted.has(key)) continue;
			abort.abort();
			void preview.then((ready) => {
				if (ready) this.#release(ready.picture.url);
			});
			this.#ahead.delete(key);
		}
		for (const [key, ref] of wanted) {
			if (this.#ahead.has(key)) continue;
			const abort = new AbortController();
			// A failed preload is silent: opening the image fetches it again and reports.
			const preview = this.#preview(ref, abort.signal).catch(() => undefined);
			this.#ahead.set(key, { abort, preview });
		}
	}

	async #preview(ref: ImageRef, signal: AbortSignal): Promise<Preview> {
		const response = await this.#fetch(previewUrl(ref, this.#base), { signal });
		const pixels = headerSize(response, 'x-image-width', 'x-image-height');
		const original = headerSize(response, 'x-original-width', 'x-original-height');
		const blob = await boundedBlob(response, previewByteLimit);
		if (!pixels || !original) throw new Rejected('missing dimensions');
		if (signal.aborted) throw new Rejected('superseded');
		const url = this.#track(blob);
		try {
			const decoded = await this.#decode(url);
			if (signal.aborted || !decodedMatches(decoded, pixels)) throw new Rejected('invalid preview');
			return { picture: { url, quality: 'preview', pixels, element: decoded.element }, original };
		} catch (error) {
			this.#release(url);
			throw error;
		}
	}

	retry(): Promise<void> {
		return this.ref ? this.load(this.ref) : Promise.resolve();
	}

	/** Swap in the original pixels. Zoom, pan and geometry stay as they are. */
	async loadOriginalDetail(): Promise<void> {
		const ref = this.ref;
		const original = this.original;
		if (!ref || !original || this.phase !== 'ready') return;
		if (this.detail === 'loading' || this.detail === 'loaded') return;
		if (original.width * original.height > detailPixelLimit) {
			this.detail = 'tooLarge';
			return;
		}
		this.#detailController?.abort();
		const controller = new AbortController();
		this.#detailController = controller;
		this.detail = 'loading';
		let url: string | undefined;
		try {
			const response = await this.#fetch(detailUrl(ref, this.#base), { signal: controller.signal });
			const blob = await boundedBlob(response, detailByteLimit);
			url = this.#track(blob);
			const decoded = await this.#decode(url);
			if (controller.signal.aborted || this.ref !== ref) throw new Rejected('superseded');
			if (!decodedMatches(decoded, original)) throw new Rejected('dimension mismatch');
			this.#show({ url, quality: 'original', pixels: original, element: decoded.element });
			this.detail = 'loaded';
		} catch (error) {
			if (url) this.#release(url);
			if (controller.signal.aborted || this.ref !== ref) return;
			this.detail =
				error instanceof Rejected && error.message === 'too large' ? 'tooLarge' : 'failed';
		}
	}

	/** Abort everything and release every decoded picture. */
	dispose(): void {
		this.#controller?.abort();
		this.#detailController?.abort();
		this.preload([]);
		this.#clear();
		for (const url of [...this.#live]) this.#release(url);
		this.phase = 'idle';
		this.ref = undefined;
	}

	#clear(): void {
		if (this.picture) this.#release(this.picture.url);
		this.picture = undefined;
		this.shown = undefined;
		this.original = undefined;
	}

	#track(blob: Blob): string {
		const url = this.#createUrl(blob);
		this.#live.add(url);
		return url;
	}

	#release(url: string): void {
		if (this.#live.delete(url)) this.#revokeUrl(url);
	}

	#show(picture: Picture): void {
		const previous = this.picture;
		this.picture = picture;
		if (previous && previous.url !== picture.url) this.#release(previous.url);
	}
}

/**
 * Viewport state: the container, the original image size and the view. One
 * transform derives from them; navigation commands (fit, zoom, pan, refocus)
 * change only the view. The workspace offers these as catalogue actions.
 */
import { untrack } from 'svelte';
import type { Point, Rect, Size } from './geometry.js';
import {
	clampView,
	fitView,
	focusView,
	panBy,
	resizeView,
	stepZoom,
	transformOf,
	visibleImageRect,
	wheelFactor,
	zoomAt,
	type Transform,
	type View
} from './transform.js';
import type { ToolFrame } from './types.js';

export class ViewportController {
	container = $state.raw<Size>({ width: 0, height: 0 });
	image = $state.raw<Size | undefined>();
	view = $state.raw<View>({ zoom: 1, offsetX: 0, offsetY: 0 });
	/** Primary drag pans instead of editing (P, CNV-19). Meaningful only when zoomed. */
	panMode = $state(false);
	#imageKey: string | undefined;
	#framed: Rect | undefined;

	/** The host can resolve the current selection after edits or a guide change. */
	constructor(private readonly focusTarget?: () => Rect | undefined) {}

	// Callbacks, never rendered: a plain set.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	#viewListeners = new Set<() => void>();

	/**
	 * Called synchronously on every navigation request (Fit, zoom steps, wheel,
	 * pinch, pan, Refocus), even one that clamping turns into a no-op, and
	 * whenever an image or resize changes the transform, so the viewport can
	 * supersede a tool gesture before the pointer's next event (CNV-18).
	 * Returns the unsubscribe function.
	 */
	onViewChange(listener: () => void): () => void {
		this.#viewListeners.add(listener);
		return () => this.#viewListeners.delete(listener);
	}

	#setView(next: View, requested = false): void {
		const before = this.view;
		this.view = next;
		if (
			requested ||
			before.zoom !== next.zoom ||
			before.offsetX !== next.offsetX ||
			before.offsetY !== next.offsetY
		)
			this.#notify();
	}

	#notify(): void {
		for (const listener of this.#viewListeners) listener();
	}

	get transform(): Transform | undefined {
		const image = this.image;
		if (!image || this.container.width <= 0 || this.container.height <= 0) return undefined;
		return transformOf(this.view, this.container, image);
	}

	get frame(): ToolFrame | undefined {
		const transform = this.transform;
		const image = this.image;
		if (!transform || !image) return undefined;
		return {
			image,
			container: this.container,
			transform,
			visible: visibleImageRect(transform, this.container, image)
		};
	}

	get zoomed(): boolean {
		return this.view.zoom > 1 + 1e-9;
	}

	/**
	 * Show an image in original pixels. A new `key` (another image) fits it; the
	 * same key (its preview replaced by original detail) keeps the view.
	 */
	setImage(image: Size | undefined, key: string | undefined): void {
		// Hosts call this from an effect; reading the view must not subscribe it.
		untrack(() => {
			const same = key !== undefined && key === this.#imageKey && !!this.image;
			this.#imageKey = key;
			this.image = image;
			if (!same) this.#framed = undefined;
			if (!image) return;
			this.#setView(
				same ? clampView(this.view, this.container, image) : fitView(this.container, image)
			);
			if (!same) this.panMode = false;
		});
	}

	resize(next: Size): void {
		const before = this.container;
		if (before.width === next.width && before.height === next.height) return;
		this.container = next;
		if (!this.image) return;
		// Automatic framing follows the selection through aspect-ratio changes.
		// Once the user navigates, keep their zoom and centre instead.
		if (this.#framed && this.focusTarget) this.#framed = this.focusTarget();
		this.view = this.#framed
			? focusView(this.#framed, next, this.image)
			: resizeView(this.view, before, next, this.image);
		// The same view on a new container is still a new transform.
		this.#notify();
	}

	#update(change: (image: Size) => View, framed?: Rect): void {
		const image = this.image;
		if (!image || this.container.width <= 0) return;
		this.#framed = framed;
		this.#setView(change(image), true);
		if (!this.zoomed) this.panMode = false;
	}

	fit(): void {
		this.#update((image) => fitView(this.container, image));
	}

	zoomIn(): void {
		this.#update((image) => stepZoom(this.view, 1, this.container, image));
	}

	zoomOut(): void {
		this.#update((image) => stepZoom(this.view, -1, this.container, image));
	}

	wheel(anchor: Point, deltaX: number, deltaY: number): void {
		this.zoomAround(anchor, wheelFactor(deltaX, deltaY));
	}

	zoomAround(anchor: Point, factor: number, destination = anchor): void {
		this.#update((image) => zoomAt(this.view, anchor, factor, this.container, image, destination));
	}

	pan(dx: number, dy: number): void {
		this.#update((image) => panBy(this.view, dx, dy, this.container, image));
	}

	focus(rect: Rect | undefined): void {
		if (!rect) return;
		this.#update((image) => focusView(rect, this.container, image), rect);
	}

	togglePan(): void {
		this.panMode = this.zoomed ? !this.panMode : false;
	}
}

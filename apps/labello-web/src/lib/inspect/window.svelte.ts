import { SvelteMap } from 'svelte/reactivity';
import type { ApiFailure, ApiResult } from '#lib/api/client.js';
import type { InspectionPage, InspectionTile } from '#lib/api/contract.js';
import { decimal } from '#lib/api/shape.js';

export type PageFetch = (cursor: string | null) => Promise<ApiResult<InspectionPage>>;

export interface WindowOptions {
	pageSize?: number;
	/** At most this many pages of tiles stay loaded; their cursors stay to reload them. */
	retainPages?: number;
	/** The list changed under its cursor and starts again from the top. */
	onRestart?: () => void;
}

/**
 * A bounded window over one filtered, sorted image list (decision 12, D13).
 * The server pages forward by opaque cursor bound to the filters and index
 * generation. Tiles are kept only near the viewport; every page's cursor is
 * kept, so scrolling back reloads an evicted page without walking from the
 * top. A changed generation, or a stale cursor, restarts from page one.
 */
export class InspectWindow {
	readonly pageSize: number;
	readonly retainPages: number;
	total = $state<number | undefined>(undefined);
	workflowNames = $state<Record<string, string>>({});
	failure = $state<ApiFailure | undefined>(undefined);
	loading = $state(false);
	/** Page indexes currently held, for tests and diagnostics. */
	readonly pages = new SvelteMap<number, readonly InspectionTile[]>();

	#fetch: PageFetch;
	#onRestart: (() => void) | undefined;
	/** Cursor that loads page `i`; page 0 starts without one. */
	#cursors: (string | null)[] = [null];
	#generation: string | undefined;
	#epoch = 0;
	#wanted: { first: number; last: number } = { first: 0, last: 0 };
	#running = false;

	constructor(fetch: PageFetch, options: WindowOptions = {}) {
		this.#fetch = fetch;
		this.pageSize = options.pageSize ?? 50;
		this.retainPages = Math.max(2, options.retainPages ?? 8);
		this.#onRestart = options.onRestart;
	}

	/** The tile at list position `index`, if its page is loaded. */
	tile(index: number): InspectionTile | undefined {
		return this.pages.get(Math.floor(index / this.pageSize))?.[index % this.pageSize];
	}

	/** List position of a loaded image, or -1. */
	indexOf(imageId: string): number {
		for (const [page, tiles] of this.pages) {
			const at = tiles.findIndex((tile) => tile.imageId === imageId);
			if (at >= 0) return page * this.pageSize + at;
		}
		return -1;
	}

	/** Ask for list positions `first`..`last` (inclusive) to be loaded. */
	ensure(first: number, last: number): void {
		const firstPage = Math.max(0, Math.floor(first / this.pageSize));
		const lastPage = Math.max(firstPage, Math.floor(last / this.pageSize));
		this.#wanted = { first: firstPage, last: lastPage };
		this.#evict();
		void this.#pump();
	}

	/** Start again from the top, keeping nothing: new filters or a refresh. */
	reset(): void {
		this.#epoch += 1;
		this.#cursors = [null];
		this.#generation = undefined;
		this.pages.clear();
		this.workflowNames = {};
		this.total = undefined;
		this.failure = undefined;
		this.loading = false;
		this.#running = false;
		this.#wanted = { first: 0, last: 0 };
		void this.#pump();
	}

	/** Try the failed page again. */
	retry(): void {
		this.failure = undefined;
		void this.#pump();
	}

	#lastPage(): number | undefined {
		if (this.total === undefined) return undefined;
		return Math.max(0, Math.ceil(this.total / this.pageSize) - 1);
	}

	#nextMissing(): number | undefined {
		const last = this.#lastPage();
		const upper = last === undefined ? this.#wanted.first : Math.min(this.#wanted.last, last);
		for (let page = this.#wanted.first; page <= upper; page += 1) {
			if (!this.pages.has(page)) {
				// A page is reachable once its cursor is known; otherwise walk forward to it.
				if (page < this.#cursors.length) return page;
				return this.#cursors.length - 1;
			}
		}
		if (this.total === undefined) return 0;
		return undefined;
	}

	async #pump(): Promise<void> {
		if (this.#running) return;
		this.#running = true;
		const epoch = this.#epoch;
		try {
			while (!this.failure && epoch === this.#epoch) {
				const page = this.#nextMissing();
				if (page === undefined) break;
				const cursor = this.#cursors[page] ?? null;
				if (page > 0 && cursor === null) break;
				this.loading = true;
				const result = await this.#fetch(cursor);
				if (epoch !== this.#epoch) return;
				if (!result.ok) {
					if (
						result.failure.kind === 'rejected' &&
						result.failure.envelope.code === 'staleInspectionCursor'
					) {
						this.#restart();
						return;
					}
					this.failure = result.failure;
					break;
				}
				const { generation, items, nextCursor, total } = result.value;
				if (this.#generation !== undefined && generation !== this.#generation) {
					this.#restart();
					return;
				}
				this.#generation = generation;
				this.workflowNames = result.value.workflowNames;
				this.total = decimal(total);
				this.pages.set(page, items);
				if (nextCursor) this.#cursors[page + 1] = nextCursor;
				this.#evict();
				// Walking towards a wanted page: keep the walk short-lived in memory.
			}
		} finally {
			if (epoch === this.#epoch) {
				this.loading = false;
				this.#running = false;
			}
		}
	}

	#restart(): void {
		this.#running = false;
		this.reset();
		this.#onRestart?.();
	}

	/** Drop the pages furthest from the wanted range beyond the retention bound. */
	#evict(): void {
		if (this.pages.size <= this.retainPages) return;
		const { first, last } = this.#wanted;
		const distance = (page: number) =>
			page < first ? first - page : page > last ? page - last : 0;
		const order = [...this.pages.keys()].sort((a, b) => distance(b) - distance(a));
		for (const page of order) {
			if (this.pages.size <= this.retainPages) break;
			if (distance(page) === 0) break;
			this.pages.delete(page);
		}
	}
}

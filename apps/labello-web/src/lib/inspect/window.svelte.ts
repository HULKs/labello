import { SvelteMap } from 'svelte/reactivity';
import type { ApiFailure, ApiResult } from '#lib/api/client.js';
import type { InspectionPage, InspectionTile } from '#lib/api/contract.js';
import { decimal } from '#lib/api/shape.js';

export type PageFetch = (
	offset: number,
	seek: string | undefined,
	signal: AbortSignal
) => Promise<ApiResult<InspectionPage>>;

export interface WindowOptions {
	pageSize?: number;
	retainPages?: number;
	onRestart?: () => void;
}

/** One generation of a filtered catalog. Keep a selected page and its neighbours
 * independently of the visible range, so browsing never evicts J/K navigation. */
export class InspectWindow {
	readonly pageSize: number;
	readonly retainPages: number;
	total = $state<number>();
	workflowNames = $state.raw<Record<string, string>>({});
	navigator = $state.raw<InspectionPage['navigator']>();
	failure = $state.raw<ApiFailure>();
	loading = $state(false);
	readonly pages = new SvelteMap<number, readonly InspectionTile[]>();
	#fetch: PageFetch;
	#onRestart: (() => void) | undefined;
	#generation?: string;
	#wanted = [0];
	#pinned: number[] = [];
	#active?: { page: number; controller: AbortController };

	constructor(fetch: PageFetch, options: WindowOptions = {}) {
		this.#fetch = fetch;
		this.pageSize = options.pageSize ?? 50;
		this.retainPages = Math.max(2, options.retainPages ?? 8);
		this.#onRestart = options.onRestart;
	}
	tile(index: number) {
		return this.pages.get(Math.floor(index / this.pageSize))?.[index % this.pageSize];
	}
	indexOf(imageId: string) {
		for (const [page, tiles] of this.pages) {
			const at = tiles.findIndex((tile) => tile.imageId === imageId);
			if (at >= 0) return page * this.pageSize + at;
		}
		return -1;
	}
	#range(first: number, last: number) {
		const start = Math.max(0, Math.floor(first / this.pageSize));
		const end = Math.floor(Math.min(last, (this.total ?? 1) - 1) / this.pageSize);
		return Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => start + i);
	}
	ensure(first: number, last: number, priority = first) {
		this.#wanted = this.#range(first, last);
		// A justified row can straddle two pages. Fetch the destination before
		// the preceding page, which may contain only offscreen neighbours.
		const page = Math.floor(priority / this.pageSize);
		const index = this.#wanted.indexOf(page);
		if (index > 0) {
			this.#wanted.splice(index, 1);
			this.#wanted.unshift(page);
		}
		this.#pump();
	}
	pin(index: number) {
		this.#pinned = index < 0 ? [] : this.#range(index - 1, index + 1);
		this.#pump();
	}
	dispose() {
		this.#active?.controller.abort();
		this.#active = undefined;
		this.loading = false;
	}
	reset() {
		this.dispose();
		this.#generation = undefined;
		this.navigator = undefined;
		this.pages.clear();
		this.workflowNames = {};
		this.failure = undefined;
		this.total = undefined;
		this.#wanted = [0];
		this.#pinned = [];
		this.#pump();
	}
	retry() {
		this.failure = undefined;
		this.#pump();
	}
	#pump() {
		const wanted = [...this.#pinned, ...this.#wanted];
		if (this.pages.size > this.retainPages) {
			for (const key of this.pages.keys()) {
				if (this.pages.size <= this.retainPages) break;
				if (!wanted.includes(key)) this.pages.delete(key);
			}
		}
		if (this.#active) {
			if (this.total === undefined || wanted.includes(this.#active.page)) return;
			this.dispose();
		}
		if (this.failure) return;
		const page = this.total === undefined ? 0 : wanted.find((p) => !this.pages.has(p));
		if (page === undefined) return;
		const controller = new AbortController();
		this.#active = { page, controller };
		this.loading = true;
		void this.#fetch(page * this.pageSize, this.navigator?.seek, controller.signal).then(
			(result) => {
				if (controller.signal.aborted) return;
				this.#active = undefined;
				this.loading = false;
				if (!result.ok) {
					if (
						this.#generation !== undefined &&
						result.failure.kind === 'rejected' &&
						result.failure.envelope.code === 'staleInspectionCursor'
					) {
						this.#restart();
					} else this.failure = result.failure;
					return;
				}
				const data = result.value;
				if (this.#generation !== undefined && this.#generation !== data.generation) {
					this.#restart();
					return;
				}
				this.#generation = data.generation;
				if (data.navigator) this.navigator = data.navigator;
				this.workflowNames = data.workflowNames;
				this.total = decimal(data.total);
				this.pages.set(page, data.items);
				this.#pump();
			}
		);
	}
	#restart() {
		this.reset();
		this.#onRestart?.();
	}
}

import { SvelteMap } from 'svelte/reactivity';
import type { ApiResult } from '#lib/api/client.js';
import type { InspectionPage } from '#lib/api/contract.js';

// One length byte and a ThumbHash. Keep decoded pixels out of the directory.
const slot = 32;
const block = 8;
type Read = (
	offset: number,
	limit: number,
	signal: AbortSignal
) => Promise<ApiResult<InspectionPage>>;

/** One authorized seek order. Retain packed bytes after the tile pages are evicted. */
export class InspectHashes {
	#blocks = new SvelteMap<number, Uint8Array>();
	#first = 0;
	#last = 0;

	prioritize(first: number, last: number) {
		this.#first = Math.floor(first / block);
		this.#last = Math.floor(last / block);
	}

	at(index: number) {
		const bytes = this.#blocks.get(Math.floor(index / block));
		const start = (index % block) * slot;
		const length = bytes?.[start];
		return bytes && length ? bytes.subarray(start + 1, start + 1 + length) : undefined;
	}

	async load(total: number, generation: string, read: Read, signal: AbortSignal) {
		let cursor = 0;
		const count = Math.ceil(total / block);
		while (!signal.aborted && cursor < count) {
			while (cursor < count && this.#blocks.has(cursor)) cursor++;
			if (cursor === count) return;
			// Small batches paint the viewport progressively. Coalesce background
			// reads, keeping just one request in flight even during a long fling.
			let next = this.#first;
			while (next <= this.#last && this.#blocks.has(next)) next++;
			const visible = next <= this.#last && next < count;
			if (!visible) next = cursor;
			let end = next + 1;
			while (!visible && end < count && end < next + 8 && !this.#blocks.has(end)) end++;
			const offset = next * block;
			const limit = Math.min(end * block, total) - offset;
			const result = await read(offset, limit, signal);
			if (signal.aborted) return;
			if (
				!result.ok ||
				result.value.generation !== generation ||
				result.value.items.length !== limit
			) {
				this.#blocks.clear();
				return;
			}
			for (let i = 0; i < limit; i += block) {
				const size = Math.min(block, limit - i);
				const bytes = new Uint8Array(size * slot);
				for (let j = 0; j < size; j++) {
					const hash = result.value.items[i + j]?.thumbHash;
					if (!hash || hash.length < 5 || hash.length >= slot) continue;
					bytes[j * slot] = hash.length;
					bytes.set(hash, j * slot + 1);
				}
				this.#blocks.set(next + i / block, bytes);
			}
		}
	}
}

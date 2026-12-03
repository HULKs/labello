import { Blake3 } from './blake3.js';

export interface HashRequest {
	id: number;
	blob: Blob;
}
export type HashReply =
	| { id: number; bytes: number; hex?: undefined; failed?: undefined }
	| { id: number; hex: string; bytes?: undefined; failed?: undefined }
	| { id: number; failed: true; bytes?: undefined; hex?: undefined };

/** BLAKE3 of a file or chunk, as lowercase hex. `onBytes` reports bytes read so far. */
export type HashBlob = (blob: Blob, onBytes?: (bytes: number) => void) => Promise<string>;

/** Hashes in a dedicated worker, one request at a time in order, until it is closed. */
export function workerHasher(): { hash: HashBlob; close: () => void } {
	const worker = new Worker(new URL('./hash.worker.ts', import.meta.url), { type: 'module' });
	const pending = new Map<
		number,
		{
			resolve: (hex: string) => void;
			reject: (error: Error) => void;
			onBytes?: (n: number) => void;
		}
	>();
	let next = 0;
	worker.addEventListener('message', (event: MessageEvent<HashReply>) => {
		const reply = event.data;
		const entry = pending.get(reply.id);
		if (!entry) return;
		if (reply.bytes !== undefined) entry.onBytes?.(reply.bytes);
		else {
			pending.delete(reply.id);
			if (reply.hex !== undefined) entry.resolve(reply.hex);
			else entry.reject(new Error('The file could not be read.'));
		}
	});
	return {
		hash: (blob, onBytes) =>
			new Promise((resolve, reject) => {
				next += 1;
				pending.set(next, { resolve, reject, onBytes });
				worker.postMessage({ id: next, blob } satisfies HashRequest);
			}),
		close: () => {
			worker.terminate();
			for (const entry of pending.values()) entry.reject(new Error('Hashing was stopped.'));
			pending.clear();
		}
	};
}

/** The same hashing on the calling thread, for tests and browsers without module workers. */
export const inlineHasher: HashBlob = async (blob, onBytes) => {
	const hasher = new Blake3();
	const slice = 4 * 1024 * 1024;
	for (let offset = 0; offset < blob.size; offset += slice) {
		hasher.update(new Uint8Array(await blob.slice(offset, offset + slice).arrayBuffer()));
		onBytes?.(Math.min(blob.size, offset + slice));
	}
	return hasher.hex();
};

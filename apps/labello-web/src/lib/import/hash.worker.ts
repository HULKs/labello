import { Blake3 } from './blake3.js';
import type { HashReply, HashRequest } from './hashing.js';

/**
 * Hashes import files and chunks off the main thread, one at a time, in
 * slices, so a large folder neither blocks editing nor sits in memory.
 */
// The worker's own global, typed locally so the DOM types of the app stay as they are.
const scope = self as unknown as {
	postMessage(message: HashReply): void;
	addEventListener(type: 'message', listener: (event: MessageEvent<HashRequest>) => void): void;
};
const slice = 4 * 1024 * 1024;
const queue: HashRequest[] = [];
let busy = false;

async function run(request: HashRequest): Promise<HashReply> {
	try {
		const hasher = new Blake3();
		let lastReport = 0;
		for (let offset = 0; offset < request.blob.size; offset += slice) {
			const bytes = new Uint8Array(await request.blob.slice(offset, offset + slice).arrayBuffer());
			hasher.update(bytes);
			const done = Math.min(request.blob.size, offset + slice);
			if (done - lastReport >= 16 * slice || done === request.blob.size) {
				lastReport = done;
				scope.postMessage({ id: request.id, bytes: done });
			}
		}
		return { id: request.id, hex: hasher.hex() };
	} catch {
		return { id: request.id, failed: true };
	}
}

async function drain() {
	if (busy) return;
	busy = true;
	for (let next = queue.shift(); next; next = queue.shift()) scope.postMessage(await run(next));
	busy = false;
}

scope.addEventListener('message', (event: MessageEvent<HashRequest>) => {
	queue.push(event.data);
	void drain();
});

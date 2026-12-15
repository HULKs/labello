import { expect, it } from 'vitest';
import type { InspectionPage } from '#lib/api/contract.js';
import { InspectHashes } from './hashes.svelte.js';

function page(offset: number, limit: number, generation = 'current'): InspectionPage {
	return {
		generation,
		total: '6068',
		workflowNames: {},
		items: Array.from({ length: limit }, (_, i) => ({
			imageId: String(offset + i),
			fileName: 'frame.png',
			thumbHash: [(offset + i) % 256, 1, 2, 3, 4]
		}))
	};
}

it('prepares the entire order once, follows a jump and retains only packed bytes', async () => {
	const directory = new InspectHashes();
	const calls: number[] = [];
	const requested: number[] = [];
	await directory.load(
		6068,
		'current',
		(offset, limit) => {
			calls.push(offset);
			if (calls.length === 1) directory.prioritize(6001, 6010);
			requested.push(...Array.from({ length: limit }, (_, i) => offset + i));
			return Promise.resolve({ ok: true, value: page(offset, limit) });
		},
		new AbortController().signal
	);
	expect(calls.slice(0, 3)).toEqual([0, 6000, 6008]);
	expect(requested.length).toBe(6068);
	expect(new Set(requested).size).toBe(6068);
	const buffers = new Set<ArrayBufferLike>();
	for (let i = 0; i < 6068; i++) {
		const hash = directory.at(i)!;
		expect(hash[0]).toBe(i % 256);
		buffers.add(hash.buffer);
	}
	expect([...buffers].reduce((sum, buffer) => sum + buffer.byteLength, 0)).toBe(6068 * 32);
});

it('discards stale positions and ignores a reply after cancellation', async () => {
	const directory = new InspectHashes();
	const controller = new AbortController();
	await directory.load(
		16,
		'current',
		(offset, limit) =>
			Promise.resolve({
				ok: true,
				value: page(offset, limit, offset === 0 ? 'current' : 'new')
			}),
		controller.signal
	);
	expect(directory.at(0)).toBeUndefined();
	await directory.load(
		8,
		'current',
		(offset, limit) => {
			controller.abort();
			return Promise.resolve({ ok: true, value: page(offset, limit) });
		},
		controller.signal
	);
	expect(directory.at(0)).toBeUndefined();
});

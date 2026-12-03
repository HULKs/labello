import { describe, expect, it } from 'vitest';
import type { ApiResult } from '#lib/api/settle.js';
import { ImageUpload } from './image-upload.svelte.js';
import { imageFiles, uploadBatches, uploadPath } from './upload.js';

const file = (path: string, size = 4) => {
	const made = new File([new Uint8Array(size)], path.split('/').at(-1)!);
	Object.defineProperty(made, 'webkitRelativePath', { value: path });
	return made;
};
const many = (count: number) =>
	Array.from({ length: count }, (_, index) => file(`match/${index}.png`));

describe('image upload', () => {
	it('keeps images with their folder paths and loses none between batches', () => {
		const files = imageFiles([file('match/a.png'), file('match/notes.txt'), file('match/b/c.JPG')]);
		expect(files.map((entry) => entry.name)).toEqual(['a.png', 'c.JPG']);
		expect(uploadPath(files[1]!)).toContain('c.JPG');
		const all = many(450);
		expect(uploadBatches(all).flat()).toEqual(all);
		expect(uploadBatches(all).length).toBeGreaterThan(1);
	});

	it('sends nothing more once the area is left, and runs one upload at a time', async () => {
		let release = () => {};
		let uploads = 0;
		let scans = 0;
		const upload = new ImageUpload(
			'ds',
			{
				upload: () => {
					uploads += 1;
					return new Promise<ApiResult<void>>(
						(resolve) => (release = () => resolve({ ok: true, value: undefined }))
					);
				},
				scan: () => {
					scans += 1;
					return Promise.resolve({ ok: true, value: {} });
				}
			},
			() => {}
		);
		const sending = upload.upload(many(450));
		await upload.upload(many(2));
		expect(uploads).toBe(1);
		upload.stop();
		release();
		await sending;
		expect([uploads, scans]).toEqual([1, 0]);
	});

	it('repeats an unanswered scan until it is answered, and scans anew after an upload', async () => {
		const lost: ApiResult<never> = { ok: false, failure: { kind: 'unreachable' } };
		const refusal: ApiResult<never> = {
			ok: false,
			failure: { kind: 'rejected', status: 401, envelope: { code: 'unauthorized' } as never }
		};
		const done: ApiResult<unknown> = { ok: true, value: {} };
		const answers = [lost, refusal, done, lost, done];
		const operations: string[] = [];
		const upload = new ImageUpload(
			'ds',
			{
				upload: () => Promise.resolve({ ok: true, value: undefined }),
				scan: (_, operation) => {
					operations.push(operation);
					return Promise.resolve(answers.shift()!);
				}
			},
			() => {}
		);
		await upload.scan();
		expect(upload.problem).toBe('scanUnknown');
		await upload.scan();
		expect(upload.problem).toBe('scanUnknown');
		await upload.scan();
		expect(upload.problem).toBeNull();
		await upload.scan();
		await upload.upload(many(1));
		const [a, b, c, d, e] = operations;
		expect([b, c]).toEqual([a, a]);
		expect(new Set([a, d, e]).size).toBe(3);
	});
});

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
});

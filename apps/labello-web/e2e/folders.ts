import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { png } from './live/seed.js';

/**
 * Writes a small YOLO detection folder for a folder picker: a data.yaml,
 * frames in train and val, one label file per frame, and a hidden file that
 * must not be uploaded. The last `bare` frames have no objects, so their label
 * files are empty. Returns the folder's path.
 */
export function yoloFolder(root: string, name = 'pitch_frames', frames = 4, bare = 0): string {
	const folder = join(root, name);
	const write = (path: string, content: string | Buffer) => {
		mkdirSync(dirname(join(folder, path)), { recursive: true });
		writeFileSync(join(folder, path), content);
	};
	write(
		'data.yaml',
		'path: .\ntrain: images/train\nval: images/val\nnames:\n  0: robot\n  1: ball\n'
	);
	write('.DS_Store', 'hidden');
	for (let index = 0; index < frames; index += 1) {
		const split = index % 2 ? 'val' : 'train';
		const frame = `frame_${String(index + 1).padStart(4, '0')}`;
		write(`images/${split}/${frame}.png`, png(16 + index, 12));
		write(
			`labels/${split}/${frame}.txt`,
			index < frames - bare ? `${index % 2} 0.5 0.5 0.25 0.25\n` : ''
		);
	}
	return folder;
}

/** A COCO instances folder nested inside the disposable server's import root. */
export function cocoFolder(root: string) {
	const folder = join(root, 'coco');
	mkdirSync(join(folder, 'annotations'), { recursive: true });
	mkdirSync(join(folder, 'images'), { recursive: true });
	writeFileSync(join(folder, 'images', 'ball.png'), png(32, 24));
	writeFileSync(
		join(folder, 'annotations', 'instances_train.json'),
		JSON.stringify({
			images: [{ id: 1, file_name: 'ball.png', width: 32, height: 24 }],
			categories: [{ id: 1, name: 'ball', supercategory: 'object' }],
			annotations: [
				{
					id: 1,
					image_id: 1,
					category_id: 1,
					bbox: [4, 3, 12, 10],
					area: 120,
					iscrowd: 0,
					segmentation: [[4, 3, 16, 3, 16, 13, 4, 13]]
				}
			]
		})
	);
}

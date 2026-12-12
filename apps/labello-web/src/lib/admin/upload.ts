/** Bounded upload batches, as the server's body limit expects them. */
export const maxBatchFiles = 24;
export const maxBatchBytes = 32 * 1024 * 1024;

const image = /\.(png|jpe?g|webp)$/i;

export const imageFiles = (files: Iterable<File>): File[] =>
	[...files].filter((file) => image.test(file.name) && !file.name.startsWith('.'));

/** Files in order, each batch within both limits. A larger single file goes alone. */
export function uploadBatches(files: readonly File[]): File[][] {
	const batches: File[][] = [];
	let bytes = 0;
	for (const file of files) {
		const batch = batches.at(-1);
		if (!batch || batch.length >= maxBatchFiles || bytes + file.size > maxBatchBytes) {
			batches.push([file]);
			bytes = file.size;
		} else {
			batch.push(file);
			bytes += file.size;
		}
	}
	return batches;
}

/**
 * Where one chosen folder is stored. The same folder always goes to the same
 * place, so uploading it again continues an interrupted upload.
 */
export function uploadRoot(files: readonly File[]): string {
	const folder = files[0]?.webkitRelativePath.split('/')[0] ?? '';
	const safe = folder.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+/, '');
	return `uploads/${safe || 'images'}`;
}

/** The path below the chosen folder. */
export const uploadPath = (file: File): string =>
	file.webkitRelativePath.split('/').slice(1).join('/') || file.name;

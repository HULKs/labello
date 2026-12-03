/** A file chosen from a folder, with its path relative to that folder. */
export interface FolderEntry {
	clientFileId: string;
	relativePath: string;
	file: Blob;
}

export interface Folder {
	name: string;
	entries: FolderEntry[];
	/** Hidden files (a path segment starting with a dot) are never uploaded. */
	skippedHidden: number;
	images: number;
	labelFiles: number;
	descriptors: number;
	bytes: number;
}

const imageExtensions = /\.(jpe?g|png|bmp|gif|tiff?|webp)$/i;
const descriptorExtensions = /\.(ya?ml|json)$/i;

export const isImage = (path: string) => imageExtensions.test(path);
export const isDescriptor = (path: string) => descriptorExtensions.test(path);

/**
 * Reads a folder picked with `webkitdirectory`. Every path is relative to the
 * chosen folder; the folder's own name is the first segment and is removed.
 */
export function readFolder(files: Iterable<{ webkitRelativePath: string } & Blob>): Folder | null {
	const entries: FolderEntry[] = [];
	let name = '';
	let skippedHidden = 0;
	let images = 0;
	let labelFiles = 0;
	let descriptors = 0;
	let bytes = 0;
	for (const file of files) {
		const segments = file.webkitRelativePath.split('/').filter(Boolean);
		if (segments.length < 2) continue;
		name ||= segments[0]!;
		const relative = segments.slice(1);
		if (relative.some((segment) => segment.startsWith('.'))) {
			skippedHidden += 1;
			continue;
		}
		const relativePath = relative.join('/');
		entries.push({ clientFileId: `f${entries.length + 1}`, relativePath, file });
		bytes += file.size;
		if (isImage(relativePath)) images += 1;
		else if (relativePath.endsWith('.txt')) labelFiles += 1;
		else if (isDescriptor(relativePath)) descriptors += 1;
	}
	if (!entries.length) return null;
	entries.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
	return { name, entries, skippedHidden, images, labelFiles, descriptors, bytes };
}

/** Lower-case identifier from a display name: `German Open 2026` → `german-open-2026`. */
export function slugify(name: string): string {
	return name
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 64);
}

/** Why a dataset ID can't be used, by the server's rule: one safe path segment of at most 255 bytes. */
export function datasetIdProblem(id: string): 'empty' | 'tooLong' | 'unsafe' | null {
	if (!id) return 'empty';
	if (new TextEncoder().encode(id).length > 255) return 'tooLong';
	// eslint-disable-next-line no-control-regex -- control characters are exactly what is refused
	if (id === '.' || id === '..' || /[/\\\u0000-\u001f\u007f]/.test(id)) return 'unsafe';
	return null;
}

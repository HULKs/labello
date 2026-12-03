import type { Folder } from './folder.js';

/**
 * Folders chosen in this tab, by import job. A browser can't reopen a folder
 * after a reload, so this lives only in memory: the import page asks for the
 * same folder again when its job has no entry here.
 */
const chosen = new Map<string, Folder>();

export function rememberFolder(jobId: string, folder: Folder): void {
	chosen.set(jobId, folder);
}

export function chosenFolder(jobId: string): Folder | undefined {
	return chosen.get(jobId);
}

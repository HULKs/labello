import type { Folder } from './folder.js';

/**
 * Folders chosen in this tab, by account and import job. A browser can't
 * reopen a folder after a reload, so this lives only in memory: the import
 * page asks for the same folder again when its job has no entry here.
 */
const chosen = new Map<string, Folder>();
const keyOf = (userId: string, jobId: string) => `${userId}\n${jobId}`;

export function rememberFolder(userId: string, jobId: string, folder: Folder): void {
	chosen.set(keyOf(userId, jobId), folder);
}

export function chosenFolder(userId: string, jobId: string): Folder | undefined {
	return chosen.get(keyOf(userId, jobId));
}

/** The import ended: its files are no longer needed. */
export function forgetFolder(userId: string, jobId: string): void {
	chosen.delete(keyOf(userId, jobId));
}

/** A folder that needs a new import, with the name and ID already chosen for it. */
export interface Restart {
	userId: string;
	folder: Folder;
	name?: string;
	datasetId?: string;
}

let restart: Restart | undefined;

export function restartWith(next: Restart): void {
	restart = next;
}

export function takeRestart(userId: string): Restart | undefined {
	const next = restart;
	restart = undefined;
	return next?.userId === userId ? next : undefined;
}

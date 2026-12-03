/** A file of the upload that a setting may refer to: a descriptor, or one image per folder. */
export interface SourceFile {
	fileId: string;
	path: string;
	image: boolean;
}

/**
 * What this browser remembers about one import's upload, for one account:
 * the fingerprint of the complete folder (null while nothing is registered)
 * and the few files the settings name. The server answers a resumed upload
 * only for the files it is asked about, so this is what notices files that
 * were removed since.
 */
export interface ImportRecord {
	manifest: string | null;
	files: SourceFile[];
}

const keyOf = (userId: string, jobId: string) => `labello.import.${userId}.${jobId}`;

export function importRecord(userId: string, jobId: string): ImportRecord | undefined {
	try {
		const saved = localStorage.getItem(keyOf(userId, jobId));
		return saved ? (JSON.parse(saved) as ImportRecord) : undefined;
	} catch {
		return undefined;
	}
}

export function saveImportRecord(userId: string, jobId: string, record: ImportRecord): void {
	try {
		localStorage.setItem(keyOf(userId, jobId), JSON.stringify(record));
	} catch {
		// Without storage a later resume starts a fresh upload instead.
	}
}

export function dropImportRecord(userId: string, jobId: string): void {
	try {
		localStorage.removeItem(keyOf(userId, jobId));
	} catch {
		// Nothing was stored.
	}
}

/**
 * The dataset this account opened last, as a per-browser convenience for
 * ordering the dataset list (AUTH-12). It is keyed by account, holds only a
 * dataset ID, and is never authoritative: the list still shows only what the
 * server returns.
 */
const prefix = 'labello.recentDataset.';

export function rememberDataset(userId: string, datasetId: string): void {
	try {
		localStorage.setItem(prefix + userId, datasetId);
	} catch {
		// A convenience only.
	}
}

export function recentDataset(userId: string): string | undefined {
	try {
		return localStorage.getItem(prefix + userId) ?? undefined;
	} catch {
		return undefined;
	}
}

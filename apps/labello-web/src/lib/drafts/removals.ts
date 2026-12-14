/**
 * A tab can close with a conditional IndexedDB delete still queued behind
 * another writer. Preserve just its intent, scoped to the same owner, lease
 * key and revision. No draft content is copied to local storage.
 */
export type Removal = 'saved' | 'discarded';
export interface DeviceRevision {
	key: string;
	revision: string;
}

function marker({ key, revision }: DeviceRevision): string {
	return 'labello-draft-removal:' + JSON.stringify([key, revision]);
}

export function interruptedRemoval(record: DeviceRevision): Removal | undefined {
	try {
		const value = globalThis.localStorage?.getItem(marker(record));
		if (value === 'saved' || value === 'discarded') return value;
	} catch {
		// If storage is unavailable, preserve the device copy.
	}
}

export function rememberRemoval(record: DeviceRevision, reason?: Removal): void {
	try {
		if (reason) globalThis.localStorage?.setItem(marker(record), reason);
		else globalThis.localStorage?.removeItem(marker(record));
	} catch {
		// IndexedDB cleanup and cross-tab notifications can still succeed.
	}
}

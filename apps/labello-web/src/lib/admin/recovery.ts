import type { Configuration } from '#lib/api/contract.js';

/** Staged changes kept on this device, with the saved configuration they started from. */
export interface StagedDraft {
	baseline: Configuration;
	staged: Configuration;
}

/** One stored record exactly as it was written; a later write is another record. */
export interface DraftRef {
	key: string;
	stamp: string;
}

export interface StoredDraft extends StagedDraft {
	/** This record, and the ones its changes were restored from. */
	refs: DraftRef[];
}

export interface StagedDrafts {
	/** The latest record another tab or an earlier visit left. */
	read(): StoredDraft | undefined;
	/** Replace this writer's record. `restored`: the records its changes came from. */
	write(draft: StagedDraft, restored: readonly DraftRef[]): DraftRef | undefined;
	/** Delete exactly these records, unless they were written again since. */
	forget(refs: readonly DraftRef[]): void;
}

interface Stored extends StagedDraft {
	version: number;
	stamp: string;
	savedAt: number;
	restored: DraftRef[];
}

const version = 2;

function isConfiguration(value: unknown): value is Configuration {
	const config = value as Configuration | null | undefined;
	return (
		typeof config?.expectedRevision === 'string' &&
		Array.isArray(config.labelClasses) &&
		Array.isArray(config.tasks) &&
		Array.isArray(config.imageRoots) &&
		Array.isArray(config.prelabelConfigs) &&
		typeof config.members === 'object' &&
		config.members !== null
	);
}

/**
 * One account's staged changes to one dataset (ADM-36, D08), one record for
 * each tab that edits them. A convenience: the browser may clear it, and
 * nothing is applied until the person accepts it and the server has authorized
 * them again.
 */
export function stagedDrafts(
	userId: string,
	datasetId: string,
	storage: () => Storage = () => localStorage
): StagedDrafts {
	const prefix = `labello-admin-draft:${JSON.stringify([userId, datasetId])}:`;
	const own = prefix + crypto.randomUUID();

	function stored(key: string): Stored | undefined {
		try {
			const found = JSON.parse(storage().getItem(key) ?? 'null') as Stored | null;
			return found?.version === version &&
				isConfiguration(found.baseline) &&
				isConfiguration(found.staged)
				? found
				: undefined;
		} catch {
			return undefined;
		}
	}

	return {
		read() {
			try {
				const records = Array.from({ length: storage().length }, (_, at) => storage().key(at))
					.filter((key) => key !== null)
					.filter((key) => key.startsWith(prefix) && key !== own)
					.flatMap((key) => {
						const record = stored(key);
						return record ? [{ ...record, key }] : [];
					})
					.sort((a, b) => b.savedAt - a.savedAt);
				const latest = records.find(
					({ key, stamp }) =>
						!records.some((other) =>
							other.restored.some((ref) => ref.key === key && ref.stamp === stamp)
						)
				);
				if (!latest) return undefined;
				const { key, stamp, baseline, staged, restored } = latest;
				return { baseline, staged, refs: [{ key, stamp }, ...restored] };
			} catch {
				return undefined;
			}
		},
		write({ baseline, staged }, restored) {
			const stamp = crypto.randomUUID();
			const record: Stored = {
				version,
				stamp,
				savedAt: Date.now(),
				baseline,
				staged,
				restored: [...restored]
			};
			try {
				storage().setItem(own, JSON.stringify(record));
				return { key: own, stamp };
			} catch {
				return undefined;
			}
		},
		forget(refs) {
			for (const { key, stamp } of refs) {
				if (stored(key)?.stamp !== stamp) continue;
				try {
					storage().removeItem(key);
				} catch {
					// Blocked storage holds nothing to forget.
				}
			}
		}
	};
}

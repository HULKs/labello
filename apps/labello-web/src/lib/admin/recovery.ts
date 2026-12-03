import type { Configuration } from '#lib/api/contract.js';

/** Staged changes kept on this device, with the saved configuration they started from. */
export interface StagedDraft {
	baseline: Configuration;
	staged: Configuration;
}

export interface StagedDrafts {
	read(): StagedDraft | undefined;
	/** Whether the draft is now stored. */
	write(draft: StagedDraft): boolean;
	forget(): void;
}

const version = 1;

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
 * One account's staged changes to one dataset (ADM-36, D08). A convenience:
 * the browser may clear it, and nothing is applied until the person accepts
 * it and the server has authorized them again.
 */
export function stagedDrafts(
	userId: string,
	datasetId: string,
	storage: () => Storage = () => localStorage
): StagedDrafts {
	const key = `labello-admin-draft:${JSON.stringify([userId, datasetId])}`;
	return {
		read() {
			try {
				const stored = JSON.parse(storage().getItem(key) ?? 'null') as
					(StagedDraft & { version: number }) | null;
				if (
					stored?.version !== version ||
					!isConfiguration(stored.baseline) ||
					!isConfiguration(stored.staged)
				)
					return undefined;
				return { baseline: stored.baseline, staged: stored.staged };
			} catch {
				return undefined;
			}
		},
		write(draft) {
			try {
				storage().setItem(key, JSON.stringify({ version, ...draft }));
				return true;
			} catch {
				return false;
			}
		},
		forget() {
			try {
				storage().removeItem(key);
			} catch {
				// Blocked storage holds nothing to forget.
			}
		}
	};
}

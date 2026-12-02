import type { DatasetProgress } from '#lib/api/contract.js';
import { queryKeys } from '#lib/query.js';
import { untilUtcMidnight } from './activity.js';

/**
 * Keys for statistics reads. A dataset's reads sit under that dataset, the
 * cross-dataset ones under the account's dataset list, so `datasetChanged`
 * and `resync` revalidate both (docs/api.md, Statistics).
 */
export function statsKey(userId: string, datasetId: string | null, ...parts: unknown[]) {
	return datasetId
		? [...queryKeys.dataset(userId, datasetId), 'statistics', ...parts]
		: [...queryKeys.datasets(userId), 'statistics', ...parts];
}

/** Statistics revalidate on UTC rollover even when no event arrives. */
export function rolloverInterval(): number {
	return untilUtcMidnight(new Date());
}

/** Poll while the scan runs or failed; the stream announces later changes (docs/api.md). */
export function progressInterval(progress: DatasetProgress | undefined): number | false {
	if (!progress) return false;
	return progress.status === 'ready' ? false : 2_000;
}

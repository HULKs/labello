import { statusOf, unwrap } from '#lib/api/errors.js';
import type { ApiResult, LabelloApi } from '#lib/api/client.js';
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

/**
 * A rejected read must replace the cached sample. Throwing alone preserves
 * the last successful data through a later outage, even after a role loss.
 */
export function progressResult<T>(result: ApiResult<T>): T | null {
	if (!result.ok && [401, 403, 404].includes(statusOf(result.failure) ?? 0)) return null;
	return unwrap(result);
}

/** The rail and the dialog share both samples and denials for this dataset. */
export function progressQuery(api: LabelloApi, userId: string, datasetId: string) {
	return {
		queryKey: statsKey(userId, datasetId, 'progress'),
		queryFn: async () => progressResult(await api.stats.progress(datasetId)),
		enabled: !!userId && !!datasetId,
		staleTime: 0
	};
}

/** Statistics revalidate on UTC rollover even when no event arrives. */
export function rolloverInterval(): number {
	return untilUtcMidnight(new Date());
}

/** Poll while the scan runs or failed; the stream announces later changes (docs/api.md). */
export function progressInterval(progress: DatasetProgress | null | undefined): number | false {
	if (!progress) return false;
	return progress.status === 'ready' ? false : 2_000;
}

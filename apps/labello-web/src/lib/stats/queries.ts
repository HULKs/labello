import type { Query, QueryFunctionContext } from '@tanstack/svelte-query';
import { failureOf, statusOf, unwrap } from '#lib/api/errors.js';
import type { LabelloApi } from '#lib/api/client.js';
import type { DatasetProgress } from '#lib/api/contract.js';
import { queryKeys } from '#lib/query.js';
import { untilUtcMidnight } from './activity.js';

/**
 * All Statistics reads in a scope check the same membership. A rejection
 * replaces that scope's cached samples and cancels older answers that could
 * refill them. An outage alone preserves the last available sample.
 */
export function statsQuery<T>(
	userId: string,
	datasetId: string | null,
	parts: unknown[],
	read: (signal: AbortSignal) => Promise<T>,
	grantKey = ''
) {
	const aggregates = [...queryKeys.datasets(userId), 'statistics'];
	const prefix =
		datasetId === null
			? [...aggregates, grantKey]
			: [...queryKeys.dataset(userId, datasetId), 'statistics'];
	return {
		queryKey: [...prefix, ...parts],
		queryFn: async ({ client, queryKey, signal }: QueryFunctionContext): Promise<T | null> => {
			try {
				// A fresh sample replaces its own denial. Sibling reads retain
				// their individual failure states until they recover in turn.
				return await read(signal);
			} catch (error) {
				if (signal.aborted || ![401, 403, 404].includes(statusOf(failureOf(error)) ?? 0))
					throw error;
				// Aggregate samples can include every dataset, even before the
				// catalog reports a role change. Other scoped datasets are independent.
				const scopes = datasetId === null ? [prefix] : [prefix, aggregates];
				for (const scope of scopes) {
					const siblings = {
						queryKey: scope,
						predicate: (query: Query) =>
							query.queryKey !== queryKey &&
							(query.isActive() ||
								query.state.data !== undefined ||
								query.state.fetchStatus === 'fetching')
					};
					void client.cancelQueries(siblings);
					client.setQueriesData(siblings, null);
				}
				return null;
			}
		},
		enabled: !!userId && datasetId !== '',
		gcTime: 0,
		staleTime: 0
	};
}

export function progressQuery(api: LabelloApi, userId: string, datasetId: string) {
	return statsQuery(userId, datasetId, ['progress'], async (signal) =>
		unwrap(await api.stats.progress(datasetId, signal))
	);
}

export function summaryQuery(
	api: LabelloApi,
	userId: string,
	datasetId: string | null,
	grantKey = ''
) {
	return statsQuery(
		userId,
		datasetId,
		['summary'],
		async (signal) => unwrap(await api.stats.summary(datasetId, signal)),
		grantKey
	);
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

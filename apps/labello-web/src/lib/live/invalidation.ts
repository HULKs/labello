import type { QueryClient, QueryKey } from '@tanstack/svelte-query';
import type { SessionEvent } from '#lib/api/contract.js';
import { queryKeys } from '#lib/query.js';

/**
 * The reads one stream event makes stale for `userId` (docs/api.md, Session
 * change stream). Feature packages put their reads under these keys, so an
 * event reaches them without the shell knowing every screen.
 */
export function invalidatedBy(event: SessionEvent, userId: string): QueryKey[] {
	switch (event.type) {
		case 'resync':
			return [queryKeys.session, queryKeys.account(userId)];
		case 'datasetChanged':
			return [
				queryKeys.datasets(userId),
				queryKeys.dataset(userId, event.datasetId),
				queryKeys.presence(userId)
			];
		case 'datasetJobsChanged':
			return [queryKeys.jobs(userId), [...queryKeys.dataset(userId, event.datasetId), 'jobs']];
		case 'jobProgress':
			return [queryKeys.jobs(userId)];
		case 'importProgress':
		case 'importsChanged':
			return [queryKeys.imports(userId), queryKeys.jobs(userId)];
		case 'preferencesChanged':
			return [queryKeys.preferences(userId)];
		case 'heartbeat':
			// Lease expiry and account identity projections refresh on the fixed
			// heartbeat cadence, so their timing discloses nothing (docs/api.md).
			return [queryKeys.session, queryKeys.presence(userId)];
	}
}

export function refreshReads(client: QueryClient, queryKey: QueryKey) {
	// Invalidation normally replaces an in-flight read, but joins it when
	// the cache is still empty. That first answer predates the event too.
	void client.cancelQueries(
		{
			queryKey,
			type: 'active',
			fetchStatus: 'fetching',
			predicate: (query) => query.state.data === undefined
		},
		{ silent: true }
	);
	return client.invalidateQueries({ queryKey });
}

export type LiveListener = (event: SessionEvent) => void;

/**
 * Raw stream events for features that act on them directly, such as job
 * progress counters. Listeners only see events for the tab's current account.
 */
export class LiveEvents {
	#listeners = new Set<LiveListener>();

	subscribe(listener: LiveListener): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	emit(event: SessionEvent): void {
		for (const listener of this.#listeners) listener(event);
	}
}

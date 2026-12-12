import { QueryClient } from '@tanstack/svelte-query';

/**
 * Query keys. Everything readable only as one account sits under
 * `account(userId)`, so signing out or switching accounts purges exactly
 * that account's server state and nothing public.
 */
export const queryKeys = {
	session: ['session'] as const,
	authOptions: ['auth-options'] as const,
	build: ['build-information'] as const,
	account: (userId: string) => ['account', userId] as const,
	datasets: (userId: string) => ['account', userId, 'datasets'] as const,
	/** Every read about one dataset: metadata, presence, statistics, workflows. */
	dataset: (userId: string, datasetId: string) =>
		['account', userId, 'dataset', datasetId] as const,
	jobs: (userId: string) => ['account', userId, 'jobs'] as const,
	imports: (userId: string) => ['account', userId, 'imports'] as const,
	preferences: (userId: string) => ['account', userId, 'preferences'] as const,
	presence: (userId: string) => ['account', userId, 'presence'] as const
};

/**
 * Server state cache. The session event stream invalidates it (F7); window
 * focus no longer refetches, except for the session itself.
 */
export function createQueryClient(): QueryClient {
	return new QueryClient({
		defaultOptions: {
			queries: {
				retry: false,
				staleTime: 30_000,
				refetchOnWindowFocus: false,
				// The adapter otherwise reports only fields read so far, so data that
				// arrives before a template first reads it would never appear.
				notifyOnChangeProps: 'all'
			}
		}
	});
}

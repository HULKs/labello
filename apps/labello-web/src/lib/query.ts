import { QueryClient } from '@tanstack/svelte-query';

export const queryKeys = {
	session: ['session'] as const,
	authOptions: ['auth-options'] as const
};

/** Server state cache. SSE invalidation replaces focus refetching once the stream exists (F7). */
export function createQueryClient(): QueryClient {
	return new QueryClient({
		defaultOptions: {
			queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: true }
		}
	});
}

import { queryOptions, useQueryClient } from '@tanstack/svelte-query';
import { useApi, useShell } from '#lib/app-context.js';
import type { LabelloApi } from '#lib/api/client.js';
import { unwrap } from '#lib/api/errors.js';
import type { WorkKind } from '#lib/api/contract.js';
import { queryKeys } from '#lib/query.js';
import { canOpen, type Destination } from './access.js';

export function availabilityQuery(
	api: LabelloApi,
	userId: string,
	datasetId: string,
	kind: WorkKind
) {
	return queryOptions({
		queryKey: [...queryKeys.dataset(userId, datasetId), 'work-availability', kind],
		queryFn: async ({ signal }) => unwrap(await api.workAvailability(datasetId, kind, signal))
	});
}

/** Start the same advisory read as the picker on deliberate navigation.
 * No work is reserved. The route still revalidates on mount. */
export function usePreloadWork() {
	const client = useQueryClient();
	const api = useApi();
	const shell = useShell();
	return (id: string | undefined, destination: Destination) => {
		if (
			!id ||
			(destination !== 'annotate' && destination !== 'review') ||
			shell.session?.kind !== 'signedIn' ||
			shell.signingOut
		)
			return;
		const dataset = shell.catalog?.find((row) => row.datasetId === id);
		if (!dataset || !canOpen(dataset.roles, destination)) return;
		const kind = destination === 'annotate' ? 'annotation' : 'review';
		void client.prefetchQuery({
			...availabilityQuery(api, shell.session.info.account.userId, id, kind),
			staleTime: 5000
		});
	};
}

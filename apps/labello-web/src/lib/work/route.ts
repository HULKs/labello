import type { WorkflowSelection } from './coordinator.svelte.js';

/** The route id of the Objects workspace. */
export const annotateRouteId = '/datasets/[datasetId]/annotate';

/**
 * The workflow a route shows, or `undefined` when it shows none. The shell
 * reports this to the work coordinator, and the workspace renders only the
 * view for the same workflow, so both agree on what the user sees.
 */
export function workflowFromRoute(
	routeId: string | null,
	params: Partial<Record<string, string>>,
	url: { readonly searchParams: Pick<URLSearchParams, 'get'> }
): WorkflowSelection | undefined {
	if (routeId !== annotateRouteId) return undefined;
	const datasetId = params.datasetId ?? '';
	const taskId = url.searchParams.get('workflow') ?? '';
	return datasetId && taskId ? { datasetId, taskId } : undefined;
}

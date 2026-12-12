import type { WorkKind, WorkPass } from '#lib/api/contract.js';
import type { WorkflowSelection } from './coordinator.svelte.js';

/** The route id of the annotation workspace. */
export const annotateRouteId = '/datasets/[datasetId]/annotate';
/** The route id of the review workspace. */
export const reviewRouteId = '/datasets/[datasetId]/review';

const routeKinds: Record<string, WorkKind> = {
	[annotateRouteId]: 'annotation',
	[reviewRouteId]: 'review'
};

/** The role a work route serves, or undefined for any other route. */
export function routeKind(routeId: string | null): WorkKind | undefined {
	return routeId ? routeKinds[routeId] : undefined;
}

/**
 * The workflow a route shows, or `undefined` when it shows none. The shell
 * reports this to the work coordinator, and the workspace renders only the
 * view for the same workflow, so both agree on what the user sees. The
 * query carries the workflow (`workflow`) and its pass (`pass`, Objects by
 * default).
 */
export function workflowFromRoute(
	routeId: string | null,
	params: Partial<Record<string, string>>,
	url: { readonly searchParams: Pick<URLSearchParams, 'get'> }
): WorkflowSelection | undefined {
	const kind = routeKind(routeId);
	if (!kind) return undefined;
	const datasetId = params.datasetId ?? '';
	const taskId = url.searchParams.get('workflow') ?? '';
	const variant: WorkPass = url.searchParams.get('pass') === 'overview' ? 'overview' : 'objects';
	return datasetId && taskId ? { datasetId, taskId, kind, variant } : undefined;
}

/** The query that opens `selection` on its route. */
export function workflowQuery(selection: { taskId: string; variant?: WorkPass }): string {
	const query = new URLSearchParams({ workflow: selection.taskId });
	if (selection.variant === 'overview') query.set('pass', 'overview');
	return `?${query}`;
}

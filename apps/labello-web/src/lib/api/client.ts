import createClient, { type Middleware } from 'openapi-fetch';
import type {
	AcquireWorkspaceItem,
	AnnotationCommand,
	AnnotationCommandOutcome,
	AuthOptions,
	BuildIdentity,
	CapabilityManifest,
	DatasetSummary,
	LabelloPaths,
	QueueBoundary,
	PreviousReview,
	PreviousReviewOutcome,
	ReviewSubmitter,
	QueueChoices,
	SessionInfo,
	WorkAvailability,
	WorkKind,
	TakeoverResult,
	WorkspaceDeparture,
	WorkspaceItem,
	WorkspaceOutcome,
	WorkspaceTarget,
	WorkspaceToken
} from './contract.js';
import { decodeDatasetSchema, type DatasetSchema } from './dataset-schema.js';
import { decodeReasons, type WorkflowReason } from './reasons.js';
import {
	decodeCapabilities,
	decodeAuthOptions,
	decodeBuildIdentity,
	decodeCommandOutcome,
	decodeDatasets,
	decodeNothing,
	decodeQueueChoices,
	decodePreviousReview,
	decodeReviewSubmitters,
	decodeSessionInfo,
	decodeTakeover,
	decodeWorkspaceItem,
	decodeWorkspaceOutcome,
	decodeWorkAvailability,
	decodeWorkspaceToken
} from './decode.js';
import { createAdministration, type Administration } from './administration.js';
import { createResources, type Resources } from './resources.js';
import { settle, type ApiFailure, type ApiResult, type Exchange } from './settle.js';

export type { ApiFailure, ApiResult } from './settle.js';

export interface LabelloApiOptions {
	/** Same-origin API prefix. Tests running outside a browser pass an absolute URL. */
	baseUrl?: string;
	fetch?: (request: Request) => Promise<Response>;
	/** Session-bound CSRF token, sent on every unsafe request. */
	csrfToken?: () => string | undefined;
	/**
	 * Called when a request other than the session read is answered 401, so
	 * the shell can revalidate who is signed in. Never receives the request.
	 */
	onUnauthorized?: (failure: ApiFailure) => void;
	/** The current visit or recovery for this dataset when a member read starts. */
	workspaceFor?: (datasetId: string, kind?: WorkKind) => string | undefined;
	/** Handles 401 and 403 for a bound work request in place of the general 401 hook. */
	onWorkDenied?: (workspaceToken: string) => void;
}

export interface LabelloApi extends Administration, Resources {
	/** `GET /me`. A 401 is an answer here: the visitor is signed out. */
	session(): Promise<ApiResult<SessionInfo>>;
	authOptions(): Promise<ApiResult<AuthOptions>>;
	/** Development-only sign-in; the server offers it only on loopback. */
	localAdminLogin(): Promise<ApiResult<SessionInfo>>;
	/**
	 * `csrfToken` binds the request to the session it was read from: if another
	 * tab changed the session meanwhile, the server rejects it with
	 * `csrfFailure` instead of ending the other account's session.
	 */
	logout(csrfToken?: string): Promise<ApiResult<void>>;
	datasets(): Promise<ApiResult<DatasetSummary[]>>;
	buildInformation(): Promise<ApiResult<BuildIdentity>>;
	/** A fresh workspace handle for this document (`POST /workspaces`). */
	openWorkspace(): Promise<ApiResult<WorkspaceToken>>;
	acquireWork(body: AcquireWorkspaceItem): Promise<ApiResult<WorkspaceOutcome>>;
	displayWork(target: WorkspaceTarget): Promise<ApiResult<WorkspaceItem>>;
	takeOverWork(target: WorkspaceTarget): Promise<ApiResult<TakeoverResult>>;
	/** Give one item up. `keepalive` lets the request outlive the page. */
	/** Only return unseen reservations. A late cleanup must never undo a display. */
	releaseWork(target: WorkspaceTarget, options?: { keepalive?: boolean }): Promise<ApiResult<null>>;
	leaveWork(body: WorkspaceDeparture): Promise<ApiResult<null>>;
	workCommand(body: AnnotationCommand): Promise<ApiResult<AnnotationCommandOutcome>>;
	previousReview(body: PreviousReview): Promise<ApiResult<PreviousReviewOutcome>>;
	reviewSubmitters(
		dataset: string,
		image: string,
		signal: AbortSignal
	): Promise<ApiResult<ReviewSubmitter[]>>;
	/** Ranked workflows and an optional switch at an item boundary (A1). Never claims. */
	queueChoices(body: QueueBoundary): Promise<ApiResult<QueueChoices>>;
	/** This account's pass availability in one dataset and role, for the picker. Never claims. */
	workAvailability(
		datasetId: string,
		kind: WorkKind,
		signal?: AbortSignal
	): Promise<ApiResult<WorkAvailability>>;
	/** Kind and conversion descriptors; the editor registry resolves against them. */
	capabilities(): Promise<ApiResult<CapabilityManifest>>;
	/** Classes and workflows of a dataset, for any member (legacy route; see `dataset-schema.ts`). */
	datasetSchema(datasetId: string, signal?: AbortSignal): Promise<ApiResult<DatasetSchema>>;
	/** Why an image's work came back (legacy route; see `reasons.ts`). */
	workflowReasons(
		datasetId: string,
		imageId: string,
		signal?: AbortSignal
	): Promise<ApiResult<WorkflowReason[]>>;
}

const unsafeMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const nothing = (): void => undefined;

/**
 * The GitHub sign-in navigation. It leaves the app, so it is a link and not
 * a fetch; `returnTo` carries only this origin and an in-app path.
 */
export function githubSignInHref(next: string, origin = location.origin, baseUrl = '/api'): string {
	return `${baseUrl}/auth/github/login?${new URLSearchParams({ returnTo: `${origin}${next}` })}`;
}

/** Typed operations generated from the Rust contract, with failures mapped once. */
export function createLabelloApi(options: LabelloApiOptions = {}): LabelloApi {
	const client = createClient<LabelloPaths>({
		baseUrl: options.baseUrl ?? '/api',
		// Resolve fetch per request so test interceptors installed later still apply.
		fetch: options.fetch ?? ((request) => globalThis.fetch(request)),
		credentials: 'same-origin'
	});
	const csrf: Middleware = {
		onRequest({ request }) {
			if (!unsafeMethods.has(request.method)) return request;
			// A caller that bound the request to one session keeps its token.
			if (request.headers.has('x-csrf-token')) return request;
			const token = options.csrfToken?.();
			if (token) request.headers.set('x-csrf-token', token);
			return request;
		}
	};
	client.use(csrf);

	const baseUrl = options.baseUrl ?? '/api';
	const send = options.fetch ?? ((request: Request) => globalThis.fetch(request));
	/** A read of a route outside the generated contract, in `openapi-fetch`'s shape. */
	async function legacyGet(path: string, signal?: AbortSignal): Promise<Exchange> {
		const response = await send(
			new Request(`${baseUrl}${path}`, { credentials: 'same-origin', cache: 'no-store', signal })
		);
		const body: unknown = await response.json().catch(() => undefined);
		return response.ok ? { data: body, response } : { error: body, response };
	}

	// Every 401 outside the session read means the session may have changed.
	async function watched<T>(
		pending: Promise<ApiResult<T>>,
		workspaceToken?: string,
		signal?: AbortSignal
	): Promise<ApiResult<T>> {
		const result = await pending;
		if (!signal?.aborted && !result.ok && 'status' in result.failure) {
			const { status } = result.failure;
			if (workspaceToken && options.onWorkDenied && (status === 401 || status === 403)) {
				options.onWorkDenied(workspaceToken);
			} else if (status === 401) {
				options.onUnauthorized?.(result.failure);
			}
		}
		return result;
	}

	// A member read can be the first indication of lost access. Match its
	// dataset (and role for availability) when issuing the request. A later
	// response must never suspend a different visit or another account.
	function watchRead<T>(
		pending: Promise<ApiResult<T>>,
		datasetId?: string | null,
		signal?: AbortSignal,
		kind?: WorkKind
	) {
		const visit = datasetId ? options.workspaceFor?.(datasetId, kind) : undefined;
		return watched(pending, visit, signal);
	}

	return {
		session: () => settle(() => client.GET('/me'), decodeSessionInfo),
		authOptions: () => settle(() => client.GET('/auth/options'), decodeAuthOptions),
		localAdminLogin: () => settle(() => client.POST('/auth/local-admin'), decodeSessionInfo),
		logout: (csrfToken) =>
			settle(
				() =>
					client.POST(
						'/logout',
						csrfToken ? { headers: { 'x-csrf-token': csrfToken } } : undefined
					),
				nothing
			),
		datasets: () => watched(settle(() => client.GET('/datasets'), decodeDatasets)),
		buildInformation: () => settle(() => client.GET('/build-information'), decodeBuildIdentity),
		openWorkspace: () => watched(settle(() => client.POST('/workspaces'), decodeWorkspaceToken)),
		acquireWork: (body) =>
			watched(
				settle(() => client.POST('/work/acquire', { body }), decodeWorkspaceOutcome),
				body.selection.workspaceToken
			),
		displayWork: (body) =>
			watched(
				settle(() => client.POST('/work/display', { body }), decodeWorkspaceItem),
				body.workspaceToken
			),
		takeOverWork: (body) =>
			watched(
				settle(() => client.POST('/work/takeover', { body }), decodeTakeover),
				body.workspaceToken
			),
		releaseWork: (body, { keepalive = false } = {}) =>
			watched(
				settle(
					() =>
						client.POST('/work/release', {
							body,
							keepalive,
							params: { query: { unseenOnly: true } }
						}),
					decodeNothing
				),
				body.workspaceToken
			),
		leaveWork: (body) =>
			watched(
				settle(() => client.POST('/work/leave', { body }), decodeNothing),
				body.workspaceToken
			),
		workCommand: (body) =>
			watched(
				settle(() => client.POST('/work/command', { body }), decodeCommandOutcome),
				body.target.workspaceToken
			),
		previousReview: (body) =>
			watched(
				settle(() => client.POST('/work/review-previous', { body }), decodePreviousReview),
				body.selection.workspaceToken
			),
		reviewSubmitters: (dataset_id, image_id, signal) =>
			watchRead(
				settle(
					() =>
						client.GET('/datasets/{dataset_id}/images/{image_id}/review-submitters', {
							params: { path: { dataset_id, image_id } },
							signal
						}),
					(value) => decodeReviewSubmitters(value, image_id)
				),
				dataset_id,
				signal
			),
		queueChoices: (body) =>
			watched(
				settle(() => client.POST('/work/queue-choices', { body }), decodeQueueChoices),
				body.selection.workspaceToken
			),
		workAvailability: (dataset_id, kind, signal) =>
			watchRead(
				settle(
					() =>
						client.GET('/datasets/{dataset_id}/work-availability', {
							params: { path: { dataset_id }, query: { kind } },
							signal
						}),
					decodeWorkAvailability
				),
				dataset_id,
				signal,
				kind
			),
		capabilities: () => settle(() => client.GET('/capabilities'), decodeCapabilities),
		datasetSchema: (datasetId, signal) =>
			watchRead(
				settle(
					() => legacyGet(`/datasets/${encodeURIComponent(datasetId)}`, signal),
					decodeDatasetSchema
				),
				datasetId,
				signal
			),
		workflowReasons: (datasetId, imageId, signal) =>
			watchRead(
				settle(
					() =>
						legacyGet(
							`/datasets/${encodeURIComponent(datasetId)}/images/${encodeURIComponent(imageId)}/reasons`,
							signal
						),
					decodeReasons
				),
				datasetId,
				signal
			),
		...createResources(client, watchRead),
		...createAdministration(client, watched)
	};
}

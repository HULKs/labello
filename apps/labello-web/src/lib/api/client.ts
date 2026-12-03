import createClient, { type Middleware } from 'openapi-fetch';
import type {
	DatasetProgress,
	AcquireWorkspaceItem,
	AnnotationCommand,
	AnnotationCommandOutcome,
	AuthOptions,
	BuildIdentity,
	CapabilityManifest,
	DatasetSummary,
	ErrorEnvelope,
	LabelloPaths,
	QueueBoundary,
	QueueChoices,
	SessionInfo,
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
	ContractMismatch,
	decodeCapabilities,
	decodeAuthOptions,
	decodeBuildIdentity,
	decodeCommandOutcome,
	decodeDatasets,
	decodeErrorEnvelope,
	decodeNothing,
	decodeQueueChoices,
	decodeProgress,
	decodeSessionInfo,
	decodeTakeover,
	decodeWorkspaceItem,
	decodeWorkspaceOutcome,
	decodeWorkspaceToken
} from './decode.js';

/** Why a request produced no usable result. */
export type ApiFailure =
	/** The server answered with the contract's error envelope. */
	| { kind: 'rejected'; status: number; envelope: ErrorEnvelope }
	/** No response arrived: offline, DNS, reset connection or an aborted request. */
	| { kind: 'unreachable' }
	/** A response arrived that the generated contract does not describe. */
	| { kind: 'unexpected'; status: number };

export type ApiResult<T> = { ok: true; value: T } | { ok: false; failure: ApiFailure };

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
}

export interface LabelloApi {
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
	releaseWork(target: WorkspaceTarget): Promise<ApiResult<null>>;
	leaveWork(body: WorkspaceDeparture): Promise<ApiResult<null>>;
	workCommand(body: AnnotationCommand): Promise<ApiResult<AnnotationCommandOutcome>>;
	/** Ranked workflows and an optional switch at an item boundary (A1). Never claims. */
	queueChoices(body: QueueBoundary): Promise<ApiResult<QueueChoices>>;
	/** Kind and conversion descriptors; the editor registry resolves against them. */
	capabilities(): Promise<ApiResult<CapabilityManifest>>;
	/** Classes and workflows of a dataset, for any member (legacy route; see `dataset-schema.ts`). */
	datasetSchema(datasetId: string): Promise<ApiResult<DatasetSchema>>;
	/** Why an image's work came back (legacy route; see `reasons.ts`). */
	workflowReasons(datasetId: string, imageId: string): Promise<ApiResult<WorkflowReason[]>>;
	/** The dataset's completion counts for the touchline. */
	progress(datasetId: string): Promise<ApiResult<DatasetProgress>>;
}

const unsafeMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

interface Exchange {
	data?: unknown;
	error?: unknown;
	response: Response;
}

async function settle<T>(
	exchange: () => Promise<Exchange>,
	decode: (value: unknown) => T
): Promise<ApiResult<T>> {
	let result: Exchange;
	try {
		result = await exchange();
	} catch {
		return { ok: false, failure: { kind: 'unreachable' } };
	}
	const { response } = result;
	try {
		if (response.ok) return { ok: true, value: decode(result.data) };
		return {
			ok: false,
			failure: {
				kind: 'rejected',
				status: response.status,
				envelope: decodeErrorEnvelope(result.error)
			}
		};
	} catch (error) {
		if (!(error instanceof ContractMismatch)) throw error;
		return { ok: false, failure: { kind: 'unexpected', status: response.status } };
	}
}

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
	async function legacyGet(path: string): Promise<Exchange> {
		const response = await send(
			new Request(`${baseUrl}${path}`, { credentials: 'same-origin', cache: 'no-store' })
		);
		const body: unknown = await response.json().catch(() => undefined);
		return response.ok ? { data: body, response } : { error: body, response };
	}

	// Every 401 outside the session read means the session may have changed.
	async function watched<T>(pending: Promise<ApiResult<T>>): Promise<ApiResult<T>> {
		const result = await pending;
		if (!result.ok && 'status' in result.failure && result.failure.status === 401) {
			options.onUnauthorized?.(result.failure);
		}
		return result;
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
			watched(settle(() => client.POST('/work/acquire', { body }), decodeWorkspaceOutcome)),
		displayWork: (body) =>
			watched(settle(() => client.POST('/work/display', { body }), decodeWorkspaceItem)),
		takeOverWork: (body) =>
			watched(settle(() => client.POST('/work/takeover', { body }), decodeTakeover)),
		releaseWork: (body) =>
			watched(settle(() => client.POST('/work/release', { body }), decodeNothing)),
		leaveWork: (body) => watched(settle(() => client.POST('/work/leave', { body }), decodeNothing)),
		workCommand: (body) =>
			watched(settle(() => client.POST('/work/command', { body }), decodeCommandOutcome)),
		queueChoices: (body) =>
			watched(settle(() => client.POST('/work/queue-choices', { body }), decodeQueueChoices)),
		capabilities: () => settle(() => client.GET('/capabilities'), decodeCapabilities),
		datasetSchema: (datasetId) =>
			watched(
				settle(() => legacyGet(`/datasets/${encodeURIComponent(datasetId)}`), decodeDatasetSchema)
			),
		workflowReasons: (datasetId, imageId) =>
			watched(
				settle(
					() =>
						legacyGet(
							`/datasets/${encodeURIComponent(datasetId)}/images/${encodeURIComponent(imageId)}/reasons`
						),
					decodeReasons
				)
			),
		progress: (datasetId) =>
			watched(
				settle(
					() =>
						client.GET('/datasets/{dataset_id}/progress', {
							params: { path: { dataset_id: datasetId } }
						}),
					decodeProgress
				)
			)
	};
}

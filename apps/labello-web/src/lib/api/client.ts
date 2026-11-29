import createClient, { type Middleware } from 'openapi-fetch';
import type {
	AcquireBoxObject,
	AcquireOutcome,
	AuthOptions,
	BoxObjectItem,
	ConfirmBoxObject,
	ConfirmationReceipt,
	ErrorEnvelope,
	LabelloPaths,
	WorkItemTarget
} from './contract.js';
import {
	ContractMismatch,
	decodeAcquireOutcome,
	decodeBoxObjectItem,
	decodeErrorEnvelope,
	decodeReceipt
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
}

export interface LabelloApi {
	authOptions(): Promise<ApiResult<AuthOptions>>;
	acquireBoxObject(body: AcquireBoxObject): Promise<ApiResult<AcquireOutcome>>;
	displayBoxObject(target: WorkItemTarget): Promise<ApiResult<BoxObjectItem>>;
	confirmBoxObject(body: ConfirmBoxObject): Promise<ApiResult<ConfirmationReceipt>>;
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

function decodeAuthOptions(value: unknown): AuthOptions {
	if (typeof value === 'object' && value !== null) {
		const { githubOauth, localAdminLogin } = value as Record<string, unknown>;
		if (typeof githubOauth === 'boolean' && typeof localAdminLogin === 'boolean') {
			return { githubOauth, localAdminLogin };
		}
	}
	throw new ContractMismatch('auth options');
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
			const token = options.csrfToken?.();
			if (token && unsafeMethods.has(request.method)) request.headers.set('x-csrf-token', token);
			return request;
		}
	};
	client.use(csrf);

	return {
		authOptions: () => settle(() => client.GET('/auth/options'), decodeAuthOptions),
		acquireBoxObject: (body) =>
			settle(() => client.POST('/work/box-objects/acquire', { body }), decodeAcquireOutcome),
		displayBoxObject: (body) =>
			settle(() => client.POST('/work/box-objects/display', { body }), decodeBoxObjectItem),
		confirmBoxObject: (body) =>
			settle(() => client.POST('/work/box-objects/confirm', { body }), decodeReceipt)
	};
}

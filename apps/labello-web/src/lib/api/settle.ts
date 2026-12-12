import type { ErrorEnvelope } from './contract.js';
import { ContractMismatch, decodeErrorEnvelope } from './decode.js';

/** Why a request produced no usable result. */
export type ApiFailure =
	/** The server answered with the contract's error envelope. */
	| { kind: 'rejected'; status: number; envelope: ErrorEnvelope }
	/** No response arrived: offline, DNS, reset connection or an aborted request. */
	| { kind: 'unreachable' }
	/** A response arrived that the generated contract does not describe. */
	| { kind: 'unexpected'; status: number };

export type ApiResult<T> = { ok: true; value: T } | { ok: false; failure: ApiFailure };

export interface Exchange {
	data?: unknown;
	error?: unknown;
	response: Response;
}

export async function settle<T>(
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

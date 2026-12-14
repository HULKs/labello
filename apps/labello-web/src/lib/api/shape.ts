import { ContractMismatch } from './decode.js';

/**
 * Field kinds a response decoder checks at the trust boundary. A trailing `?`
 * accepts `null` or an absent field. Nested objects are checked by their own
 * decoders where a screen depends on their members.
 */
export type FieldKind =
	| 'string'
	| 'number'
	| 'boolean'
	| 'array'
	| 'object'
	| 'string?'
	| 'number?'
	| 'boolean?'
	| 'array?'
	| 'object?';

function matches(value: unknown, kind: FieldKind): boolean {
	const optional = kind.endsWith('?');
	if (optional && (value === null || value === undefined)) return true;
	switch (kind.replace('?', '')) {
		case 'string':
			return typeof value === 'string';
		case 'number':
			return typeof value === 'number' && Number.isFinite(value);
		case 'boolean':
			return typeof value === 'boolean';
		case 'array':
			return Array.isArray(value);
		case 'object':
			return typeof value === 'object' && value !== null && !Array.isArray(value);
		default:
			return false;
	}
}

/**
 * A decoder that checks the named fields of a JSON object and then trusts the
 * generated type for the rest. Unknown extra fields are tolerated (decision 14,
 * additive changes within a release).
 */
export function shaped<T>(what: string, fields: Record<string, FieldKind>): (value: unknown) => T {
	return (value) => {
		if (typeof value !== 'object' || value === null || Array.isArray(value)) {
			throw new ContractMismatch(what);
		}
		const record = value as Record<string, unknown>;
		for (const [key, kind] of Object.entries(fields)) {
			if (!matches(record[key], kind)) throw new ContractMismatch(what);
		}
		return value as T;
	};
}

/** A list whose entries each pass `entry`. */
export function listOf<T>(what: string, entry: (value: unknown) => T): (value: unknown) => T[] {
	return (value) => {
		if (!Array.isArray(value)) throw new ContractMismatch(what);
		return value.map(entry);
	};
}

/** Decimal-string counters (`DecimalU64`) read as numbers for display. */
export function decimal(value: string): number {
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : 0;
}

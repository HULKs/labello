import type { BoxGeometry, ObjectSource, WorkKind, WorkPass } from '#lib/api/contract.js';

/**
 * Browser draft records (decision 13, F5). A record protects input the server
 * has not acknowledged yet. It is a recoverable convenience, never workflow
 * state: the server's lease decides what is editable, and a record is applied
 * only to the exact lease it was written under.
 *
 * Rules:
 * - A record's key is the object and the lease: assignment and generation. A
 *   tab writes only under its own current lease. A tab that lost its lease
 *   may still write its own key; the server refuses its commands, and no tab
 *   ever applies that record automatically.
 * - A record the server has not acknowledged is never deleted or overwritten
 *   implicitly. Only an acknowledgement or receipt covering it, or the user's
 *   explicit choice, removes it.
 * - Records of the same object under any other lease, and schema 1 records,
 *   are offered for recovery ("Changes from an earlier session"), never
 *   applied.
 *
 * The schema is this client's own. Records of the egui client
 * (`labello-workspace-v2`) are never read (F5, A6).
 */
export const draftSchema = 2;

/** Bound on one encoded record (CST-11). */
export const maxDraftBytes = 8 * 1024 * 1024;

/** The account a record belongs to: the server origin and the exact user. */
export interface DraftOwner {
	origin: string;
	userId: string;
}

/** One object's work, across every lease it was or will be held under. */
export interface DraftItem {
	datasetId: string;
	taskId: string;
	imageId: string;
	/** The object being edited: `objectIdentity(item.source)`. */
	object: string;
	kind: WorkKind;
	variant: WorkPass;
}

/** The exact lease a record was written under. */
export interface DraftTarget extends DraftItem {
	assignmentId: string;
	/** Decimal u64 string; the server increments it on every takeover. */
	generation: string;
}

/** A stable identity for the object a work item edits. */
export function objectIdentity(source: ObjectSource): string {
	switch (source.kind) {
		case 'annotation':
			return `annotation:${source.annotationId}`;
		case 'prelabel':
			return `prelabel:${source.suggestionId}`;
		case 'migration':
			return `migration:${source.objectGroupId}`;
	}
}

/** Recoverable input, one member per editor kind (decision 13, New task types). */
export type DraftPayload = { kind: 'objectBox'; geometry: BoxGeometry };

export interface DraftRecord {
	schema: typeof draftSchema;
	key: string;
	owner: DraftOwner;
	target: DraftTarget;
	/**
	 * The server content the input is relative to (`baseFingerprint`). If the
	 * server content moved on, the record is a conflict and the user chooses.
	 */
	base: string;
	/** Unique per write; conditional deletes name the revision they inspected. */
	revision: string;
	/** Epoch milliseconds of the write. */
	updatedAt: number;
	payload: DraftPayload;
}

function joinKey(segments: (string | number)[]): string {
	return segments.map((segment) => encodeURIComponent(String(segment))).join('/');
}

function objectSegments(owner: DraftOwner, item: DraftItem): (string | number)[] {
	return [
		'draft',
		draftSchema,
		owner.origin,
		owner.userId,
		item.datasetId,
		item.kind,
		item.variant,
		item.taskId,
		item.imageId,
		item.object
	];
}

/** A record's key: owner, object and lease, escaped so no two leases share one. */
export function draftKey(owner: DraftOwner, target: DraftTarget): string {
	return joinKey([...objectSegments(owner, target), target.assignmentId, target.generation]);
}

/** Every key of one object's records, whatever the lease: `[lower, upper]` for a key range. */
export function objectKeyBounds(owner: DraftOwner, item: DraftItem): [string, string] {
	const prefix = `${joinKey(objectSegments(owner, item))}/`;
	return [prefix, `${prefix}￿`];
}

/**
 * Where schema 1 kept a record of `item`'s image and task. Schema 1 keyed
 * neither the object nor the lease, so such a record is only ever offered
 * for recovery.
 */
export function legacyDraftKey(owner: DraftOwner, item: DraftItem): string {
	return joinKey([
		'draft',
		1,
		owner.origin,
		owner.userId,
		item.datasetId,
		item.kind,
		item.variant,
		item.taskId,
		item.imageId
	]);
}

/** Lease generations are decimal u64 strings; compare without losing precision. */
export function compareGenerations(a: string, b: string): number {
	const left = BigInt(a);
	const right = BigInt(b);
	return left === right ? 0 : left < right ? -1 : 1;
}

export function sameBox(a: BoxGeometry, b: BoxGeometry): boolean {
	return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0 && value.length <= 4096;
}

function isGeneration(value: unknown): value is string {
	return typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value);
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

function decodeGeometry(value: unknown): BoxGeometry | undefined {
	if (!isRecord(value)) return undefined;
	if (
		value.kind !== 'box' ||
		!isFiniteNumber(value.x) ||
		!isFiniteNumber(value.y) ||
		!isFiniteNumber(value.width) ||
		!isFiniteNumber(value.height)
	) {
		return undefined;
	}
	return { kind: 'box', x: value.x, y: value.y, width: value.width, height: value.height };
}

function decodePayload(value: unknown): DraftPayload | undefined {
	if (!isRecord(value) || value.kind !== 'objectBox') return undefined;
	const geometry = decodeGeometry(value.geometry);
	return geometry && { kind: 'objectBox', geometry };
}

function decodeTarget(value: unknown): DraftTarget | undefined {
	if (!isRecord(value)) return undefined;
	const { datasetId, taskId, imageId, object, assignmentId, generation, kind, variant } = value;
	if (![datasetId, taskId, imageId, object, assignmentId].every(isText)) return undefined;
	if (!isGeneration(generation)) return undefined;
	if (kind !== 'annotation' && kind !== 'review') return undefined;
	if (variant !== 'objects' && variant !== 'overview') return undefined;
	return {
		datasetId: datasetId as string,
		taskId: taskId as string,
		imageId: imageId as string,
		object: object as string,
		assignmentId: assignmentId as string,
		generation,
		kind,
		variant
	};
}

/**
 * What a stored value is to this build:
 * - `record`: a valid record of this schema, stored under its own key;
 * - `newer`: written by a newer build of this client. It is left alone; the
 *   managed reload brings this tab up to date;
 * - `undecodable`: anything else. It is never read as a draft.
 */
export type Decoded =
	{ kind: 'record'; record: DraftRecord } | { kind: 'newer' } | { kind: 'undecodable' };

export function decodeDraft(value: unknown, storedKey: unknown): Decoded {
	if (!isRecord(value)) return { kind: 'undecodable' };
	if (typeof value.schema === 'number' && value.schema > draftSchema) return { kind: 'newer' };
	if (value.schema !== draftSchema) return { kind: 'undecodable' };
	const target = decodeTarget(value.target);
	const payload = decodePayload(value.payload);
	const owner = value.owner;
	if (
		!target ||
		!payload ||
		!isRecord(owner) ||
		!isText(owner.origin) ||
		!isText(owner.userId) ||
		!isText(value.base) ||
		!isText(value.revision) ||
		!isFiniteNumber(value.updatedAt)
	) {
		return { kind: 'undecodable' };
	}
	const decodedOwner = { origin: owner.origin, userId: owner.userId };
	const key = draftKey(decodedOwner, target);
	if (value.key !== key || storedKey !== key) return { kind: 'undecodable' };
	return {
		kind: 'record',
		record: {
			schema: draftSchema,
			key,
			owner: decodedOwner,
			target,
			base: value.base,
			revision: value.revision,
			updatedAt: value.updatedAt,
			payload
		}
	};
}

/**
 * A record the device holds for an object under some other lease, or under
 * schema 1, as recovery shows it. `revision` names exactly the value
 * inspected, for the user's Discard.
 */
export interface RecoverableDraft {
	key: string;
	revision: string;
	updatedAt: number;
	geometry: BoxGeometry;
	schema: 1 | typeof draftSchema;
	/** The lease it was written under, when the schema recorded it. */
	assignmentId?: string;
	generation?: string;
}

/** Read a schema 1 record for recovery only, or `undefined` if it does not decode. */
export function decodeLegacy(value: unknown, storedKey: string): RecoverableDraft | undefined {
	if (!isRecord(value) || value.schema !== 1 || value.key !== storedKey) return undefined;
	const payload = decodePayload(value.payload);
	if (!payload || !isText(value.revision) || !isFiniteNumber(value.updatedAt)) return undefined;
	const target = isRecord(value.target) ? value.target : {};
	return {
		key: storedKey,
		revision: value.revision,
		updatedAt: value.updatedAt,
		geometry: payload.geometry,
		schema: 1,
		assignmentId: isText(target.assignmentId) ? target.assignmentId : undefined,
		generation: isGeneration(value.generation) ? value.generation : undefined
	};
}

/** A schema 2 record as recovery shows it. */
export function recoverable(record: DraftRecord): RecoverableDraft {
	return {
		key: record.key,
		revision: record.revision,
		updatedAt: record.updatedAt,
		geometry: record.payload.geometry,
		schema: draftSchema,
		assignmentId: record.target.assignmentId,
		generation: record.target.generation
	};
}

/** The encoded size a record would take, for the write bound. */
export function encodedSize(record: DraftRecord): number {
	return new TextEncoder().encode(JSON.stringify(record)).byteLength;
}

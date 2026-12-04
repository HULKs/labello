import type {
	BoxGeometry,
	EditorChange,
	EditorGeometry,
	ExclusionCategory,
	ObjectSource,
	ReviewChange,
	WorkKind,
	WorkPass
} from '#lib/api/contract.js';
import { decodeGeometry } from '#lib/api/decode.js';
import type { WorkContent } from '#lib/work/content.js';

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
export type DraftPayload =
	| { kind: 'objectBox'; geometry: BoxGeometry }
	| { kind: 'objectPose'; geometry: Extract<EditorGeometry, { kind: 'pose' }> }
	| { kind: 'overview'; changes: EditorChange[] }
	| { kind: 'review'; changes: ReviewChange[]; comment: string | null };

/** The record payload that stores `content`. */
export function payloadFor(content: WorkContent): DraftPayload {
	switch (content.kind) {
		case 'box':
			return { kind: 'objectBox', geometry: content };
		case 'pose':
			return { kind: 'objectPose', geometry: content };
		case 'overview':
			return { kind: 'overview', changes: content.changes };
		case 'review':
			return { kind: 'review', changes: content.changes, comment: content.comment };
	}
}

/** The content a payload stores. */
export function payloadContent(payload: DraftPayload): WorkContent {
	switch (payload.kind) {
		case 'objectBox':
		case 'objectPose':
			return payload.geometry;
		case 'overview':
			return { kind: 'overview', changes: payload.changes };
		case 'review':
			return { kind: 'review', changes: payload.changes, comment: payload.comment };
	}
}

/** A command awaiting its receipt, or just the local placement left after it committed. */
export type DiscoveryAttempt =
	| {
			saving: string;
			operationId: string;
			next?: string;
	  }
	| {
			next: string;
			saving?: never;
			operationId?: never;
	  };

export interface DraftRecord {
	discoveryAttempt?: DiscoveryAttempt;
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

function decodeBox(value: unknown): BoxGeometry | undefined {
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

// The previous browser writer could retain the domain's 1e-6 pose-coordinate
// tolerance. Normalize only that roundoff in the recovered copy.
function storedCoordinate(value: unknown): unknown {
	return isFiniteNumber(value) && value >= -1e-6 && value <= 1 + 1e-6
		? Math.min(1, Math.max(0, value))
		: value;
}

function normalizeStoredPose(value: unknown): unknown {
	if (!isRecord(value) || value.kind !== 'pose' || !Array.isArray(value.slots)) return value;
	let changed = false;
	const slots = value.slots.map((slot: unknown) => {
		if (!isRecord(slot) || (slot.state !== 'positioned' && slot.state !== 'occluded')) return slot;
		const x = storedCoordinate(slot.x);
		const y = storedCoordinate(slot.y);
		if (x === slot.x && y === slot.y) return slot;
		changed = true;
		return { ...slot, x, y };
	});
	return changed ? { ...value, slots } : value;
}

function decodeStoredGeometry(value: unknown): EditorGeometry | undefined {
	try {
		return decodeGeometry(normalizeStoredPose(value));
	} catch {
		return undefined;
	}
}

// baseFingerprint stores [source, version, canonical server content]. The
// version can itself encode the captured Overview or review projection.
function normalizeStoredBase(base: string): string {
	try {
		const parts: unknown = JSON.parse(base);
		if (!Array.isArray(parts) || parts.length !== 3) return base;
		let changed = false;
		for (const i of [1, 2]) {
			const part: unknown = parts[i];
			if (typeof part !== 'string' || !part.includes('"pose"')) continue;
			let clipped = false;
			const normalized: unknown = JSON.parse(part, (_key, value: unknown) => {
				const result = normalizeStoredPose(value);
				if (result !== value) clipped = true;
				return result;
			});
			if (clipped) {
				parts[i] = JSON.stringify(normalized);
				changed = true;
			}
		}
		return changed ? JSON.stringify(parts) : base;
	} catch {
		return base;
	}
}

function isVersion(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function decodeChange(value: unknown): EditorChange | undefined {
	if (!isRecord(value) || !isText(value.annotationId)) return undefined;
	const annotationId = value.annotationId;
	switch (value.kind) {
		case 'add': {
			const geometry = decodeStoredGeometry(value.geometry);
			if (!geometry || !isText(value.classId)) return undefined;
			return { kind: 'add', annotationId, classId: value.classId, geometry };
		}
		case 'edit': {
			const geometry = decodeStoredGeometry(value.geometry);
			if (!geometry || !isVersion(value.expectedVersion)) return undefined;
			return { kind: 'edit', annotationId, expectedVersion: value.expectedVersion, geometry };
		}
		case 'remove':
			if (!isVersion(value.expectedVersion)) return undefined;
			return { kind: 'remove', annotationId, expectedVersion: value.expectedVersion };
		default:
			return undefined;
	}
}

function decodeReviewChange(value: unknown): ReviewChange | undefined {
	if (!isRecord(value)) return undefined;
	if (value.kind === 'annotation') {
		const change = decodeChange(value.change);
		return change && { kind: 'annotation', change };
	}
	if (value.kind !== 'disposition' || !isText(value.objectGroupId)) return undefined;
	if (!isVersion(value.expectedVersion) || !isRecord(value.replacement)) return undefined;
	const replacement = value.replacement;
	if (replacement.kind === 'skeleton') {
		const geometry = decodeStoredGeometry(replacement.geometry);
		return geometry
			? {
					kind: 'disposition',
					objectGroupId: value.objectGroupId,
					expectedVersion: value.expectedVersion,
					replacement: { kind: 'skeleton', geometry }
				}
			: undefined;
	}
	if (replacement.kind !== 'exclude' || !exclusionCategories.has(replacement.reason as string))
		return undefined;
	return {
		kind: 'disposition',
		objectGroupId: value.objectGroupId,
		expectedVersion: value.expectedVersion,
		replacement: {
			kind: 'exclude',
			reason: replacement.reason as ExclusionCategory,
			note: typeof replacement.note === 'string' ? replacement.note : null
		}
	};
}

const exclusionCategories = new Set<string>([
	'noValidSkeleton',
	'insufficientVisibleFeatures',
	'invalidSourceBox',
	'duplicateSourceObject',
	'objectNotPresent',
	'other'
] satisfies ExclusionCategory[]);

function decodeList<T>(value: unknown, decode: (entry: unknown) => T | undefined): T[] | undefined {
	if (!Array.isArray(value) || value.length > 10_001) return undefined;
	const out: T[] = [];
	for (const entry of value) {
		const decoded = decode(entry);
		if (!decoded) return undefined;
		out.push(decoded);
	}
	return out;
}

function decodePayload(value: unknown): DraftPayload | undefined {
	if (!isRecord(value)) return undefined;
	switch (value.kind) {
		case 'objectBox': {
			const geometry = decodeBox(value.geometry);
			return geometry && { kind: 'objectBox', geometry };
		}
		case 'objectPose': {
			const geometry = decodeStoredGeometry(value.geometry);
			return geometry?.kind === 'pose' ? { kind: 'objectPose', geometry } : undefined;
		}
		case 'overview': {
			const changes = decodeList(value.changes, decodeChange);
			return changes && { kind: 'overview', changes };
		}
		case 'review': {
			const changes = decodeList(value.changes, decodeReviewChange);
			const comment = value.comment;
			if (!changes || (comment !== null && typeof comment !== 'string')) return undefined;
			return { kind: 'review', changes, comment };
		}
		default:
			return undefined;
	}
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
		// The baseline contains the visible annotations on an Overview, and grows with the image.
		typeof value.base !== 'string' ||
		value.base.length === 0 ||
		value.base.length > maxDraftBytes ||
		!isText(value.revision) ||
		!isFiniteNumber(value.updatedAt)
	) {
		return { kind: 'undecodable' };
	}
	const attempt = value.discoveryAttempt;
	let discoveryAttempt: DiscoveryAttempt | undefined;
	if (attempt !== undefined) {
		if (!isRecord(attempt) || payload.kind !== 'overview') return { kind: 'undecodable' };
		const next = attempt.next;
		if (
			next !== undefined &&
			(!isText(next) ||
				!payload.changes.some((change) => change.kind === 'add' && change.annotationId === next))
		)
			return { kind: 'undecodable' };
		if (attempt.saving === undefined && attempt.operationId === undefined && next !== undefined) {
			discoveryAttempt = { next };
		} else {
			if (
				!isText(attempt.saving) ||
				!isText(attempt.operationId) ||
				next === attempt.saving ||
				!payload.changes.some((change) => change.annotationId === attempt.saving)
			)
				return { kind: 'undecodable' };
			discoveryAttempt = { saving: attempt.saving, operationId: attempt.operationId, next };
		}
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
			base: normalizeStoredBase(value.base),
			revision: value.revision,
			updatedAt: value.updatedAt,
			...(discoveryAttempt && { discoveryAttempt }),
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
	discoveryAttempt?: DiscoveryAttempt;
	key: string;
	revision: string;
	updatedAt: number;
	/** The recorded content: geometry for an Objects pass, changes otherwise. */
	geometry: WorkContent;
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
		geometry: payloadContent(payload),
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
		geometry: payloadContent(record.payload),
		...(record.discoveryAttempt && { discoveryAttempt: record.discoveryAttempt }),
		schema: draftSchema,
		assignmentId: record.target.assignmentId,
		generation: record.target.generation
	};
}

/** The encoded size a record would take, for the write bound. */
export function encodedSize(record: DraftRecord): number {
	return new TextEncoder().encode(JSON.stringify(record)).byteLength;
}

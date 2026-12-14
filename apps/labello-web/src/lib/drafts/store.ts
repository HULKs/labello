import {
	decodeDraft,
	decodeLegacy,
	draftKey,
	encodedSize,
	legacyDraftKey,
	maxDraftBytes,
	objectKeyBounds,
	recoverable,
	type DraftOwner,
	type DraftRecord,
	type DraftTarget,
	type RecoverableDraft
} from './record.js';

/** Why the device store could not do what was asked. Never carries record content. */
export type DraftFailureReason =
	/** IndexedDB is missing, blocked, or the database could not open. */
	| 'unavailable'
	/** The browser refused the write for lack of space. */
	| 'quota'
	/** The record exceeds `maxDraftBytes`. */
	| 'tooLarge'
	/** The transaction failed or aborted for another reason. */
	| 'failed'
	/** The stored record was written by a newer build of this client. */
	| 'newer';

export class DraftStoreFailure extends Error {
	constructor(readonly reason: DraftFailureReason) {
		super(`Draft storage failed: ${reason}`);
		this.name = 'DraftStoreFailure';
	}
}

/** One lease's record slot: exactly one owner, object and lease. */
export interface DraftSlot {
	owner: DraftOwner;
	target: DraftTarget;
}

/**
 * Durable draft storage on this device. Every method resolves only after its
 * transaction commits, so "Saved on this device" is never shown early. There
 * are no device-side leases: the server's lease is the only fence, and a tab
 * writes only its own lease's key (see `record.ts`). Nothing here deletes a
 * record except `remove`, which a caller uses only for a record the server
 * acknowledged or the user chose to discard.
 */
export interface DraftStore {
	/**
	 * The record of exactly this lease, if one decodes. Anything else at the
	 * key is ignored and left in place; a record of a newer build fails `newer`.
	 */
	read(slot: DraftSlot): Promise<DraftRecord | undefined>;
	/**
	 * Every other record of the slot's object: schema 2 records under any other
	 * lease, and a decodable schema 1 record of its task and image. Oldest
	 * first. A caller reconciling a previous scan can also collect occupied
	 * keys, including records it cannot decode. Only absence proves removal.
	 */
	others(slot: DraftSlot, occupied?: Set<string>): Promise<RecoverableDraft[]>;
	/** Put `record` at its own key. Refuses to replace a newer build's record. */
	write(record: DraftRecord): Promise<void>;
	/** Delete the value at `key` only if it is still `revision`. */
	remove(key: string, revision: string): Promise<boolean>;
}

export const draftDatabase = 'labello-drafts';
export const draftObjectStore = 'drafts';
/**
 * Bumped whenever the record layout changes, so builds with incompatible
 * layouts never share a database: an older build cannot open it, and
 * cannot run its own cleanup over these records. Version 3: records keyed
 * by lease, no device fence.
 */
export const draftDatabaseVersion = 3;
/** Object stores of earlier layouts, dropped on upgrade. Drafts are never dropped. */
const retiredStores = ['fences'];
const stores = [draftObjectStore];

function failure(error: unknown): DraftStoreFailure {
	if (error instanceof DraftStoreFailure) return error;
	if (error instanceof DOMException && error.name === 'QuotaExceededError') {
		return new DraftStoreFailure('quota');
	}
	return new DraftStoreFailure('failed');
}

export interface IndexedDbDraftStoreOptions {
	/** Defaults to the page's `indexedDB`; tests pass a failure-injecting factory. */
	factory?: () => IDBFactory | undefined;
	name?: string;
}

/** The production draft store. Opens lazily and reopens after a failed open. */
export function indexedDbDraftStore(options: IndexedDbDraftStoreOptions = {}): DraftStore {
	const name = options.name ?? draftDatabase;
	const factory = options.factory ?? (() => globalThis.indexedDB);
	let opening: Promise<IDBDatabase> | undefined;

	function open(): Promise<IDBDatabase> {
		opening ??= new Promise<IDBDatabase>((resolve, reject) => {
			let request: IDBOpenDBRequest;
			try {
				const idb = factory();
				if (!idb) throw new DraftStoreFailure('unavailable');
				request = idb.open(name, draftDatabaseVersion);
			} catch {
				reject(new DraftStoreFailure('unavailable'));
				return;
			}
			request.onupgradeneeded = () => {
				const db = request.result;
				for (const store of stores) {
					if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath: 'key' });
				}
				for (const store of retiredStores) {
					if (db.objectStoreNames.contains(store)) db.deleteObjectStore(store);
				}
			};
			request.onsuccess = () => {
				const db = request.result;
				// A newer schema in another tab: step aside and reopen on next use.
				db.onversionchange = () => {
					db.close();
					opening = undefined;
				};
				db.onclose = () => (opening = undefined);
				resolve(db);
			};
			request.onerror = () => reject(new DraftStoreFailure('unavailable'));
			request.onblocked = () => reject(new DraftStoreFailure('unavailable'));
		}).catch((error: unknown) => {
			opening = undefined;
			throw failure(error);
		});
		return opening;
	}

	/**
	 * Run `body` in one transaction and resolve with its result on commit.
	 * `oncomplete` is assigned rather than listened for, so a browser harness
	 * can observe the commit the same way a user-visible state would.
	 */
	async function transact<T>(
		mode: IDBTransactionMode,
		body: (
			store: (name: string) => IDBObjectStore,
			done: (value: T) => void,
			fail: (error: unknown) => void
		) => void
	): Promise<T> {
		const db = await open();
		return new Promise<T>((resolve, reject) => {
			let result: T | undefined;
			let settled = false;
			let rejection: DraftStoreFailure | undefined;
			let transaction: IDBTransaction;
			try {
				transaction = db.transaction(stores, mode);
			} catch (error) {
				opening = undefined;
				reject(failure(error));
				return;
			}
			const fail = (error: unknown) => {
				rejection ??= failure(error);
				try {
					transaction.abort();
				} catch {
					// Already finished; onabort or oncomplete reports it.
				}
			};
			transaction.oncomplete = () => {
				if (settled) return;
				settled = true;
				if (rejection) reject(rejection);
				else resolve(result as T);
			};
			transaction.onabort = () => {
				if (settled) return;
				settled = true;
				reject(rejection ?? failure(transaction.error));
			};
			try {
				body(
					(name) => transaction.objectStore(name),
					(value) => (result = value),
					fail
				);
			} catch (error) {
				fail(error);
			}
		});
	}

	/** Issue a request whose success handler continues the transaction. */
	function request<R>(
		make: () => IDBRequest<R>,
		fail: (error: unknown) => void,
		next: (value: R) => void
	): void {
		const pending = make();
		pending.onsuccess = () => {
			try {
				next(pending.result);
			} catch (error) {
				fail(error);
			}
		};
		pending.onerror = (event) => {
			event.preventDefault();
			fail(pending.error);
		};
	}

	return {
		read(slot) {
			const key = draftKey(slot.owner, slot.target);
			return transact<DraftRecord | undefined>('readonly', (store, done, fail) => {
				done(undefined);
				request(
					() => store(draftObjectStore).get(key),
					fail,
					(value) => {
						if (value === undefined) return;
						const decoded = decodeDraft(value, key);
						if (decoded.kind === 'newer') fail(new DraftStoreFailure('newer'));
						else if (decoded.kind === 'record') done(decoded.record);
					}
				);
			});
		},

		others(slot, occupied) {
			const own = draftKey(slot.owner, slot.target);
			const [lower, upper] = objectKeyBounds(slot.owner, slot.target);
			const legacy = legacyDraftKey(slot.owner, slot.target);
			return transact<RecoverableDraft[]>('readonly', (store, done, fail) => {
				const drafts = store(draftObjectStore);
				const found: RecoverableDraft[] = [];
				const finish = () =>
					done([...found].sort((a, b) => a.updatedAt - b.updatedAt || (a.key < b.key ? -1 : 1)));
				finish();
				request(
					() => drafts.get(legacy),
					fail,
					(value) => {
						if (value !== undefined) occupied?.add(legacy);
						const decoded = value === undefined ? undefined : decodeLegacy(value, legacy);
						if (decoded) {
							found.push(decoded);
							finish();
						}
					}
				);
				request(
					() => drafts.openCursor(IDBKeyRange.bound(lower, upper)),
					fail,
					function visit(cursor) {
						if (!cursor) return;
						if (cursor.primaryKey !== own) {
							if (typeof cursor.primaryKey === 'string') occupied?.add(cursor.primaryKey);
							const decoded = decodeDraft(cursor.value, cursor.primaryKey);
							if (decoded.kind === 'record') {
								found.push(recoverable(decoded.record));
								finish();
							}
						}
						cursor.continue();
					}
				);
			});
		},

		async write(record) {
			if (encodedSize(record) > maxDraftBytes) throw new DraftStoreFailure('tooLarge');
			return transact<void>('readwrite', (store, done, fail) => {
				const drafts = store(draftObjectStore);
				request(
					() => drafts.get(record.key),
					fail,
					(existing) => {
						if (existing !== undefined && decodeDraft(existing, record.key).kind === 'newer') {
							fail(new DraftStoreFailure('newer'));
							return;
						}
						request(
							() => drafts.put(record),
							fail,
							() => done(undefined)
						);
					}
				);
			});
		},

		remove(key, revision) {
			return transact<boolean>('readwrite', (store, done, fail) => {
				const drafts = store(draftObjectStore);
				done(false);
				request(
					() => drafts.get(key),
					fail,
					(value: unknown) => {
						const stored =
							typeof value === 'object' && value !== null
								? (value as { revision?: unknown }).revision
								: undefined;
						if (stored !== revision) return;
						request(
							() => drafts.delete(key),
							fail,
							() => done(true)
						);
					}
				);
			});
		}
	};
}

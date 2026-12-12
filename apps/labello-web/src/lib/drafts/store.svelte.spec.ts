import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoxGeometry } from '#lib/api/contract.js';
import { baseFingerprint } from '#lib/work/content.js';
import {
	draftKey,
	draftSchema,
	legacyDraftKey,
	maxDraftBytes,
	type DraftRecord,
	type DraftTarget
} from './record.js';
import {
	DraftStoreFailure,
	draftDatabaseVersion,
	draftObjectStore,
	indexedDbDraftStore,
	type DraftSlot
} from './store.js';

// Real Chromium IndexedDB. Failures are injected on the browser's own
// prototypes, the way the package 02 witnesses did, and restored after each test.

let databases = 0;
function freshName() {
	databases += 1;
	return `labello-drafts-test-${Date.now()}-${databases}`;
}

afterEach(() => vi.restoreAllMocks());

const owner = { origin: 'http://labello.test', userId: 'annotator' };

/** One object's lease: records of different leases have different keys. */
function target(
	options: { image?: string; object?: string; assignmentId?: string; generation?: string } = {}
): DraftTarget {
	return {
		datasetId: 'ds',
		taskId: 'bounding_box:ball',
		imageId: `image-${options.image ?? 'a'}`,
		object: options.object ?? 'annotation:ann-1',
		assignmentId: options.assignmentId ?? 'assignment-1',
		generation: options.generation ?? '1',
		kind: 'annotation',
		variant: 'objects'
	};
}

function record(
	lease: DraftTarget = target(),
	options: { revision?: string; updatedAt?: number; x?: number } = {}
): DraftRecord {
	return {
		schema: draftSchema,
		key: draftKey(owner, lease),
		owner,
		target: lease,
		base: 'base',
		revision: options.revision ?? `${lease.assignmentId}:${lease.generation}:1`,
		updatedAt: options.updatedAt ?? Date.now(),
		payload: {
			kind: 'objectBox',
			geometry: { kind: 'box', x: options.x ?? 0.1, y: 0.1, width: 0.5, height: 0.5 }
		}
	};
}

function slot(lease: DraftTarget = target()): DraftSlot {
	return { owner, target: lease };
}

/** A schema 1 record as the first package 29 build wrote it: keyed by task and image only. */
function legacy(lease: DraftTarget = target(), x = 0.33) {
	const key = legacyDraftKey(owner, lease);
	return {
		schema: 1,
		key,
		owner,
		target: {
			datasetId: lease.datasetId,
			taskId: lease.taskId,
			imageId: lease.imageId,
			assignmentId: 'legacy-assignment',
			kind: lease.kind,
			variant: lease.variant
		},
		generation: '4',
		base: 'base',
		revision: 'legacy:1',
		updatedAt: 1,
		payload: { kind: 'objectBox', geometry: { kind: 'box', x, y: 0.1, width: 0.5, height: 0.5 } }
	};
}

/** A second connection, as another tab has: raw reads and writes, resolved on commit. */
async function rawTab(name: string) {
	const db = await new Promise<IDBDatabase>((resolve, reject) => {
		const open = indexedDB.open(name, draftDatabaseVersion);
		open.onupgradeneeded = () => {
			open.result.createObjectStore(draftObjectStore, { keyPath: 'key' });
		};
		open.onsuccess = () => resolve(open.result);
		open.onerror = () => reject(open.error ?? new Error('open failed'));
	});
	function transact<T>(mode: IDBTransactionMode, body: (store: IDBObjectStore) => IDBRequest<T>) {
		return new Promise<T>((resolve, reject) => {
			const tx = db.transaction(draftObjectStore, mode);
			const request = body(tx.objectStore(draftObjectStore));
			tx.oncomplete = () => resolve(request.result);
			tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
		});
	}
	return {
		get: (key: string) => transact('readonly', (store) => store.get(key)) as Promise<unknown>,
		put: (value: unknown) => transact('readwrite', (store) => store.put(value)),
		keys: () => transact('readonly', (store) => store.getAllKeys()),
		close: () => db.close()
	};
}

describe('IndexedDB draft store', () => {
	it('resolves a write only once a fresh transaction can read it', async () => {
		const name = freshName();
		const store = indexedDbDraftStore({ name });
		const tab = await rawTab(name);
		const draft = record();
		await store.write(draft);
		expect(await tab.get(draft.key)).toEqual(draft);
		expect(await store.read(slot())).toEqual(draft);
		tab.close();
	});

	it('recovers a schema 2 pose with historical edge roundoff and a separate unsynced slot', async () => {
		const name = freshName();
		const store = indexedDbDraftStore({ name });
		const tab = await rawTab(name);
		const draft = record();
		const edge = { state: 'positioned' as const, x: 1 + 2 ** -23, y: -(2 ** -23) };
		const edited = { state: 'occluded' as const, x: 0.3, y: 0.9 };
		const pose = { kind: 'pose' as const, templateRevision: 'rev', slots: [edge, edited] };
		const source = { kind: 'annotation' as const, annotationId: 'ann-1' };
		// baseFingerprint records the canonical server geometry, before the second-slot edit.
		const fingerprint = (x: number, y: number) =>
			JSON.stringify([
				source,
				1,
				JSON.stringify({
					kind: 'pose',
					slots: [{ state: 'positioned', x, y }, { state: 'absent' }],
					templateRevision: 'rev'
				})
			]);
		draft.base = fingerprint(edge.x, edge.y);
		draft.payload = { kind: 'objectPose', geometry: pose };
		await tab.put(draft);
		const normalized = { ...pose, slots: [{ ...edge, x: 1, y: 0 }, edited] };
		expect(await store.read(slot())).toEqual({
			...draft,
			base: baseFingerprint(source, 1, {
				...pose,
				slots: [{ state: 'positioned', x: 1, y: 0 }, { state: 'absent' }]
			}),
			payload: { kind: 'objectPose', geometry: normalized }
		});
		const next = slot(target({ generation: '2' }));
		expect(await store.others(next)).toEqual([
			expect.objectContaining({ key: draft.key, geometry: normalized })
		]);
		expect(await tab.get(draft.key)).toEqual(draft);
		for (const x of [-0.000002, 1.000002]) {
			edge.x = x;
			await tab.put(draft);
			expect(await store.read(slot())).toBeUndefined();
			expect(await store.others(next)).toEqual([]);
			expect(await tab.get(draft.key)).toEqual(draft);
		}
		tab.close();
	});

	it('recovers pose changes nested in historical Overview and review records', async () => {
		const name = freshName();
		const store = indexedDbDraftStore({ name });
		const tab = await rawTab(name);
		const pose = (x: number) => ({
			kind: 'pose' as const,
			slots: [{ state: 'occluded' as const, x, y: 1 }],
			templateRevision: 'rev'
		});
		const before = pose(-(2 ** -23));
		const after = pose(0);
		const edit = (geometry: typeof before) => ({
			kind: 'edit' as const,
			annotationId: 'old',
			expectedVersion: 3,
			geometry
		});
		const changes = (geometry: typeof before) => [
			{ kind: 'annotation', change: edit(geometry) },
			{
				kind: 'disposition',
				objectGroupId: 'group',
				expectedVersion: 4,
				replacement: { kind: 'skeleton', geometry }
			}
		];
		const overview: DraftTarget = { ...target(), variant: 'overview', object: 'image' };
		const review: DraftTarget = { ...overview, kind: 'review' };
		const legacyRecord = {
			...legacy(review),
			payload: { kind: 'review', changes: changes(before), comment: 'pending' }
		};
		await tab.put(legacyRecord);
		expect(await store.others(slot(review))).toEqual([
			expect.objectContaining({
				schema: 1,
				geometry: { kind: 'review', changes: changes(after), comment: 'pending' }
			})
		]);
		expect(await tab.get(legacyRecord.key)).toEqual(legacyRecord);

		const draft = record(overview);
		const server = { kind: 'overview' as const, changes: [edit(before)] };
		// In an Overview the captured version and server content can both contain poses.
		const fingerprint = (geometry: typeof before) =>
			JSON.stringify([
				null,
				JSON.stringify([{ annotationId: 'old', geometry, version: 3 }]),
				JSON.stringify({ ...server, changes: [edit(geometry)] })
			]);
		draft.base = fingerprint(before);
		draft.payload = server;
		await tab.put(draft);
		const restored = await store.read(slot(overview));
		expect(restored?.payload).toEqual({ kind: 'overview', changes: [edit(after)] });
		expect(restored?.base).toBe(fingerprint(after));
		expect(await tab.get(draft.key)).toEqual(draft);
		tab.close();
	});

	it('keys a record by object, assignment and generation, and reads back only its own lease', async () => {
		const store = indexedDbDraftStore({ name: freshName() });
		const mine = record(target({ generation: '2' }), { x: 0.2 });
		await store.write(mine);
		for (const other of [
			target({ generation: '3' }),
			target({ assignmentId: 'assignment-2', generation: '2' }),
			target({ object: 'annotation:ann-2', generation: '2' }),
			target({ image: 'b', generation: '2' })
		]) {
			expect(draftKey(owner, other)).not.toBe(mine.key);
			expect(await store.read(slot(other))).toBeUndefined();
		}
		expect(await store.read(slot(target({ generation: '2' })))).toEqual(mine);
	});

	it('lets two tabs write their own leases at once: neither replaces the other (no device fence)', async () => {
		const name = freshName();
		const holding = indexedDbDraftStore({ name });
		const taking = indexedDbDraftStore({ name });
		const tab = await rawTab(name);
		// A takeover moved the lease from generation 1 to 2; the server is the only fence.
		const stale = record(target({ generation: '1' }), { x: 0.39 });
		const current = record(target({ generation: '2' }), { x: 0.41 });
		await Promise.all([holding.write(stale), taking.write(current)]);
		// However slow the takeover, nothing expires or blocks either tab.
		const later = record(target({ generation: '1' }), { x: 0.4, revision: 'stale:2' });
		await holding.write(later);
		expect(await tab.get(stale.key)).toEqual(later);
		expect(await tab.get(current.key)).toEqual(current);
		// The taking tab never reads the stale record as its own; it is offered for recovery.
		expect(await taking.read(slot(target({ generation: '2' })))).toEqual(current);
		expect(await taking.others(slot(target({ generation: '2' })))).toEqual([
			expect.objectContaining({ key: stale.key, revision: 'stale:2', generation: '1' })
		]);
		tab.close();
	});

	it('offers every other lease of the object for recovery, oldest first, and changes nothing', async () => {
		const name = freshName();
		const store = indexedDbDraftStore({ name });
		const tab = await rawTab(name);
		// A crash between a takeover and its answer: the replaced assignment's record
		// stays, and a later lease two generations on still finds it.
		const replaced = record(target({ assignmentId: 'legacy', generation: '7' }), {
			updatedAt: 100,
			x: 0.35
		});
		const crashed = record(target({ assignmentId: 'tab_1', generation: '2' }), {
			updatedAt: 200,
			x: 0.37
		});
		const elsewhere = record(target({ object: 'annotation:ann-2' }), { x: 0.5 });
		for (const entry of [crashed, replaced, elsewhere]) await tab.put(entry);
		const now = slot(target({ assignmentId: 'tab_1', generation: '3' }));
		const found = await store.others(now);
		expect(found.map((entry) => [entry.key, (entry.geometry as BoxGeometry).x])).toEqual([
			[replaced.key, 0.35],
			[crashed.key, 0.37]
		]);
		expect((await tab.keys()).length).toBe(3);
		tab.close();
	});

	it('keeps schema 1 records: never read as a draft, offered for recovery, never deleted', async () => {
		const name = freshName();
		const store = indexedDbDraftStore({ name });
		const tab = await rawTab(name);
		const old = legacy();
		await tab.put(old);
		await tab.put({ key: 'draft/1/unreadable', schema: 1, payload: 'not a draft' });
		expect(await store.read(slot())).toBeUndefined();
		expect(await store.others(slot())).toEqual([
			expect.objectContaining({ key: old.key, schema: 1, revision: 'legacy:1' })
		]);
		await store.write(record());
		expect(await tab.get(old.key)).toEqual(old);
		expect(await tab.get('draft/1/unreadable')).toBeDefined();
		tab.close();
	});

	it('leaves an undecodable value at its own key alone and refuses to replace a newer build’s', async () => {
		const name = freshName();
		const store = indexedDbDraftStore({ name });
		const tab = await rawTab(name);
		const key = record().key;
		await tab.put({ key, schema: draftSchema, payload: 'not a draft' });
		expect(await store.read(slot())).toBeUndefined();
		expect(await tab.get(key)).toEqual({ key, schema: draftSchema, payload: 'not a draft' });
		await tab.put({ key, schema: 9, updatedAt: Date.now() });
		await expect(store.read(slot())).rejects.toEqual(new DraftStoreFailure('newer'));
		await expect(store.write(record())).rejects.toEqual(new DraftStoreFailure('newer'));
		tab.close();
	});

	it('deletes only the revision it was asked to', async () => {
		const store = indexedDbDraftStore({ name: freshName() });
		const draft = record(target(), { revision: 'one' });
		await store.write(draft);
		await store.write({ ...draft, revision: 'two' });
		expect(await store.remove(draft.key, 'one')).toBe(false);
		expect(await store.read(slot())).toMatchObject({ revision: 'two' });
		expect(await store.remove(draft.key, 'two')).toBe(true);
		expect(await store.read(slot())).toBeUndefined();
	});

	it('upgrades an older layout’s database, keeping its records, and locks older builds out', async () => {
		const name = freshName();
		// The layout the first package 29 builds used: version 2, with a fence store.
		const old = await new Promise<IDBDatabase>((resolve, reject) => {
			const open = indexedDB.open(name, 2);
			open.onupgradeneeded = () => {
				open.result.createObjectStore(draftObjectStore, { keyPath: 'key' });
				open.result.createObjectStore('fences', { keyPath: 'key' });
			};
			open.onsuccess = () => resolve(open.result);
			open.onerror = () => reject(open.error ?? new Error('open failed'));
		});
		await new Promise<void>((resolve) => {
			const tx = old.transaction(draftObjectStore, 'readwrite');
			tx.objectStore(draftObjectStore).put({ key: 'draft/2/old-layout', schema: 2 });
			tx.oncomplete = () => resolve();
		});
		old.close();
		expect(draftDatabaseVersion).toBeGreaterThan(2);
		const store = indexedDbDraftStore({ name });
		await store.write(record());
		const tab = await rawTab(name);
		expect(await tab.get('draft/2/old-layout')).toEqual({ key: 'draft/2/old-layout', schema: 2 });
		tab.close();
		// An older build can no longer open the database, so its cleanup never runs here.
		const refused = await new Promise<string>((resolve) => {
			const open = indexedDB.open(name, 2);
			open.onsuccess = () => {
				open.result.close();
				resolve('opened');
			};
			open.onerror = () => resolve(open.error?.name ?? 'error');
		});
		expect(refused).toBe('VersionError');
	});

	describe('failure injection', () => {
		it('rejects a read that throws, then reads again on retry (D12)', async () => {
			const store = indexedDbDraftStore({ name: freshName() });
			const draft = record();
			await store.write(draft);
			vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementationOnce(() => {
				throw new DOMException('fixture read failure', 'UnknownError');
			});
			await expect(store.read(slot())).rejects.toEqual(new DraftStoreFailure('failed'));
			expect(await store.read(slot())).toEqual(draft);
		});

		it('reports a read whose request errors, without retrying silently', async () => {
			const store = indexedDbDraftStore({ name: freshName() });
			// eslint-disable-next-line @typescript-eslint/unbound-method -- called with its store below
			const real = IDBObjectStore.prototype.get;
			vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementationOnce(function (
				this: IDBObjectStore,
				key: IDBValidKey | IDBKeyRange
			) {
				const request = real.call(this, key);
				this.transaction.abort();
				return request;
			});
			await expect(store.read(slot())).rejects.toBeInstanceOf(DraftStoreFailure);
		});

		it('reports a full disk as quota and keeps nothing half-written', async () => {
			const name = freshName();
			const store = indexedDbDraftStore({ name });
			const tab = await rawTab(name);
			const draft = record();
			vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
				throw new DOMException('fixture quota', 'QuotaExceededError');
			});
			await expect(store.write(draft)).rejects.toEqual(new DraftStoreFailure('quota'));
			expect(await tab.get(draft.key)).toBeUndefined();
			await store.write(draft);
			expect(await tab.get(draft.key)).toEqual(draft);
			tab.close();
		});

		it('refuses a record over the size bound before touching the database', async () => {
			const store = indexedDbDraftStore({ name: freshName() });
			const huge = record();
			huge.base = 'x'.repeat(maxDraftBytes);
			await expect(store.write(huge)).rejects.toEqual(new DraftStoreFailure('tooLarge'));
		});

		it('reports a missing or failing IndexedDB as unavailable and reopens later', async () => {
			let available = false;
			const store = indexedDbDraftStore({
				name: freshName(),
				factory: () => (available ? indexedDB : undefined)
			});
			await expect(store.read(slot())).rejects.toEqual(new DraftStoreFailure('unavailable'));
			available = true;
			expect(await store.read(slot())).toBeUndefined();
		});
	});
});

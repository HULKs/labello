import {
	decodeDraft,
	decodeLegacy,
	draftKey,
	legacyDraftKey,
	objectKeyBounds,
	recoverable,
	type DraftRecord,
	type RecoverableDraft
} from '#lib/drafts/record.js';
import {
	DraftStoreFailure,
	type DraftSlot,
	type DraftStore,
	type DraftFailureReason
} from '#lib/drafts/store.js';

type Operation = 'read' | 'others' | 'write' | 'remove';

/**
 * An in-memory draft store with the IndexedDB store's semantics, for node
 * unit tests: each operation is atomic, and a test can make the next ones
 * fail or hold their commit until it releases them.
 */
export class MemoryDrafts implements DraftStore {
	readonly records = new Map<string, unknown>();
	readonly calls: Operation[] = [];
	#failures: { operation: Operation; reason: DraftFailureReason }[] = [];
	#holding = false;
	#held: (() => void)[] = [];

	/** Make the next `count` calls of `operation` fail with `reason`. */
	fail(operation: Operation, reason: DraftFailureReason = 'failed', count = 1): void {
		for (let index = 0; index < count; index += 1) this.#failures.push({ operation, reason });
	}

	/** Hold every commit until `release()`, as a slow disk would. */
	hold(): void {
		this.#holding = true;
	}

	release(): void {
		this.#holding = false;
		const held = this.#held;
		this.#held = [];
		for (const commit of held) commit();
	}

	get(key: string): DraftRecord | undefined {
		const decoded = decodeDraft(this.records.get(key), key);
		return decoded.kind === 'record' ? decoded.record : undefined;
	}

	async #run<T>(operation: Operation, body: () => T): Promise<T> {
		this.calls.push(operation);
		const failure = this.#failures.findIndex((entry) => entry.operation === operation);
		if (failure >= 0) {
			const reason: DraftFailureReason = this.#failures.splice(failure, 1)[0]?.reason ?? 'failed';
			await Promise.resolve();
			throw new DraftStoreFailure(reason);
		}
		if (this.#holding) await new Promise<void>((commit) => this.#held.push(commit));
		else await Promise.resolve();
		return body();
	}

	read(slot: DraftSlot) {
		return this.#run('read', () => {
			const key = draftKey(slot.owner, slot.target);
			const value = this.records.get(key);
			if (value === undefined) return undefined;
			const decoded = decodeDraft(value, key);
			if (decoded.kind === 'newer') throw new DraftStoreFailure('newer');
			return decoded.kind === 'record' ? structuredClone(decoded.record) : undefined;
		});
	}

	others(slot: DraftSlot, occupied?: Set<string>) {
		return this.#run('others', () => {
			const own = draftKey(slot.owner, slot.target);
			const [lower, upper] = objectKeyBounds(slot.owner, slot.target);
			const legacy = legacyDraftKey(slot.owner, slot.target);
			const found: RecoverableDraft[] = [];
			const old = this.records.get(legacy);
			if (old !== undefined) occupied?.add(legacy);
			const decodedLegacy = old === undefined ? undefined : decodeLegacy(old, legacy);
			if (decodedLegacy) found.push(decodedLegacy);
			for (const [key, value] of this.records) {
				if (key === own || key < lower || key > upper) continue;
				occupied?.add(key);
				const decoded = decodeDraft(value, key);
				if (decoded.kind === 'record') found.push(recoverable(decoded.record));
			}
			return found.sort((a, b) => a.updatedAt - b.updatedAt || (a.key < b.key ? -1 : 1));
		});
	}

	write(record: DraftRecord) {
		return this.#run('write', () => {
			if (decodeDraft(this.records.get(record.key), record.key).kind === 'newer') {
				throw new DraftStoreFailure('newer');
			}
			this.records.set(record.key, structuredClone(record));
		});
	}

	remove(key: string, revision: string) {
		return this.#run('remove', () => {
			const value = this.records.get(key) as { revision?: unknown } | undefined;
			if (value?.revision !== revision) return false;
			this.records.delete(key);
			return true;
		});
	}
}

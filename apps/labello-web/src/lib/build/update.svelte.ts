import type { BuildIdentity } from '#lib/api/contract.js';
import {
	guardCleared,
	settleGuard,
	stallAfter,
	type GuardFailure,
	type BarrierState,
	type GuardResult,
	type SessionGuard
} from '#lib/work/session-guard.js';
import { buildKey, buildsDiffer } from './identity.js';

/**
 * Whether reloading now would lose work (see `SessionGuard`). Draft storage
 * and every command coordinator report here; the reload waits until all are
 * clear.
 */
export type { BarrierState };

export interface BarrierParticipant {
	/** Read reactive state here, so the barrier re-evaluates when it changes. */
	state(): BarrierState;
}

const weight: Record<BarrierState, number> = { clear: 0, saving: 1, unsaved: 2 };

/**
 * Everything a reload must wait for. Participants report a reactive state
 * for the notice; guards are awaited right before any reload, managed or
 * manual, so a write sent a moment ago still lands first. Session mutations
 * (sign-in, sign-out, an account switch) are tracked here too: unloading the
 * page in the middle of one would leave the session in an unknown state.
 */
export class SaveBarrier {
	#participants = $state<BarrierParticipant[]>([]);
	#guards: SessionGuard[] = [];
	#mutations = $state(0);
	#mutationsSettled: (() => void)[] = [];

	/**
	 * Hold every reload until `pending` settles, whatever its outcome. Returns
	 * `pending` unchanged.
	 */
	track<T>(pending: Promise<T>): Promise<T> {
		this.#mutations += 1;
		return pending.finally(() => {
			this.#mutations -= 1;
			if (this.#mutations > 0) return;
			const waiting = this.#mutationsSettled;
			this.#mutationsSettled = [];
			for (const resolve of waiting) resolve();
		});
	}

	register(participant: BarrierParticipant): () => void {
		this.#participants = [...this.#participants, participant];
		return () => {
			this.#participants = this.#participants.filter((entry) => entry !== participant);
		};
	}

	/**
	 * A coordinator whose writes must land before the page unloads. Its
	 * `state()` counts as a participant's.
	 */
	guard(guard: SessionGuard): () => void {
		this.#guards = [...this.#guards, guard];
		const unregister = this.register(guard);
		return () => {
			this.#guards = this.#guards.filter((entry) => entry !== guard);
			unregister();
		};
	}

	/**
	 * Wait for every guard's writes and every tracked session mutation. A
	 * guard's failure (or rejection) and input not yet saved come back as an
	 * explicit result; it never resolves `ok` over them.
	 */
	async drain(): Promise<GuardResult> {
		for (;;) {
			const [results] = await Promise.all([
				Promise.all(this.#guards.map((guard) => settleGuard(() => guard.saveBarrier()))),
				this.#settled()
			]);
			const failure = results.find((result) => !result.ok);
			if (failure) return failure;
			const state = this.state;
			if (state === 'unsaved') return { ok: false, reason: 'unsaved' };
			if (state === 'clear') return guardCleared;
			// A write began while draining: wait for it too.
			await this.#leaves('saving');
		}
	}

	async #settled(): Promise<void> {
		while (this.#mutations > 0) {
			await new Promise<void>((resolve) => this.#mutationsSettled.push(resolve));
		}
	}

	/** Resolves once `state` is no longer `from`. */
	#leaves(from: BarrierState): Promise<void> {
		return new Promise((resolve) => {
			const stop = $effect.root(() => {
				$effect(() => {
					if (this.state !== from) {
						queueMicrotask(() => stop());
						resolve();
					}
				});
			});
		});
	}

	/** The most restrictive participant's state; `saving` while a session mutation runs. */
	get state(): BarrierState {
		let state: BarrierState = this.#mutations > 0 ? 'saving' : 'clear';
		for (const participant of this.#participants) {
			const next = participant.state();
			if (weight[next] > weight[state]) state = next;
		}
		return state;
	}
}

export type UpdateState =
	| { kind: 'current' }
	/** A newer build is out; this tab reloads once nothing would be lost. */
	| { kind: 'waiting'; reason: BarrierState | 'navigating' }
	| { kind: 'reloading' }
	/** This tab already reloaded for this build and still runs another one. */
	| { kind: 'blocked' }
	/**
	 * The reload is held and the user chooses: wait longer, or reload anyway.
	 * `stalled`: a save has not settled for `stallAfter`. `unsaved`, `failed`:
	 * the user asked to reload, and a guard reported unsaved or unknown work.
	 */
	| { kind: 'held'; reason: HoldReason };

export type HoldReason = 'stalled' | GuardFailure;

export interface UpdateInputs {
	client: BuildIdentity;
	server: BuildIdentity | undefined;
	/** The build this tab last reloaded for, if any. */
	attempted: string | undefined;
	barrier: BarrierState;
	navigating: boolean;
}

/** The managed reload decision (AUTH-32), as a pure function of its inputs. */
export function decideUpdate(inputs: UpdateInputs): UpdateState {
	const { client, server } = inputs;
	if (!server || !buildsDiffer(client, server)) return { kind: 'current' };
	if (inputs.attempted === buildKey(server)) return { kind: 'blocked' };
	if (inputs.navigating) return { kind: 'waiting', reason: 'navigating' };
	if (inputs.barrier !== 'clear') return { kind: 'waiting', reason: inputs.barrier };
	return { kind: 'reloading' };
}

export interface KeyValueStore {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

export interface UpdateEnvironment {
	client: BuildIdentity;
	barrier: SaveBarrier;
	/** Per tab, so one tab's failed attempt does not stop another (sessionStorage). */
	storage?: KeyValueStore;
	reload: () => void;
	after?: (ms: number, run: () => void) => () => void;
	/** The timer that offers the choice after `stallAfter`; real time by default. */
	stall?: (ms: number, run: () => void) => () => void;
}

const attemptKey = 'labello.build.reloadTarget';

/** How long the barrier must stay clear before the reload, and is then checked again. */
export const settleDelay = 750;

/**
 * Coordinates the managed reload when the server reports a different build.
 * `observe` takes each server answer. Once the save barrier is clear and no
 * navigation is in progress, it waits `settleDelay`, checks every blocker
 * again, remembers the target for this tab and reloads. A tab that already
 * reloaded for the same target does not loop: it shows a manual reload.
 */
export class BuildUpdate {
	server = $state.raw<BuildIdentity | undefined>();
	navigating = $state(false);
	#attempted = $state<string | undefined>();
	#reloading = $state(false);
	/** The user asked to reload; it happens once the barrier drains. */
	#requested = $state(false);
	/** A managed reload is waiting for the guards. */
	#draining = $state(false);
	/** A save has held the reload for `stallAfter`; the user is offered a choice. */
	#stalled = $state(false);
	/** The user asked to reload and a guard refused. */
	#refused = $state<GuardFailure | undefined>();
	#env: UpdateEnvironment;
	#cancel: (() => void) | undefined;
	#cancelStall: (() => void) | undefined;

	constructor(env: UpdateEnvironment) {
		this.#env = env;
		this.#attempted = read(env.storage);
	}

	get state(): UpdateState {
		if (this.#reloading) return { kind: 'reloading' };
		if (this.#refused) return { kind: 'held', reason: this.#refused };
		if (this.#stalled) return { kind: 'held', reason: 'stalled' };
		if (this.#requested) {
			const barrier = this.#env.barrier.state;
			return { kind: 'waiting', reason: barrier === 'clear' ? 'saving' : barrier };
		}
		const decided = decideUpdate({
			client: this.#env.client,
			server: this.server,
			attempted: this.#attempted,
			barrier: this.#env.barrier.state,
			navigating: this.navigating
		});
		// Settling still counts as waiting: work may start during the delay.
		return decided.kind === 'reloading' ? { kind: 'waiting', reason: 'clear' } : decided;
	}

	observe(server: BuildIdentity): void {
		this.server = server;
	}

	/** Re-evaluate. The shell calls this from an effect that reads `state`. */
	evaluate(): void {
		const decided = decideUpdate({
			client: this.#env.client,
			server: this.server,
			attempted: this.#attempted,
			barrier: this.#env.barrier.state,
			navigating: this.navigating
		});
		this.#watchStall(
			this.#requested ||
				this.#draining ||
				(decided.kind === 'waiting' && decided.reason === 'saving')
		);
		// A guard refused: the user chooses (`keepWaiting` or `reloadAnyway`);
		// the managed reload never retries on its own.
		const ready = decided.kind === 'reloading' && !this.#refused;
		if (!ready) {
			this.#cancel?.();
			this.#cancel = undefined;
			return;
		}
		if (this.#cancel || this.#reloading) return;
		const after = this.#env.after ?? defaultAfter;
		this.#cancel = after(settleDelay, () => {
			this.#cancel = undefined;
			// Check every blocker again: an edit or a save may have begun meanwhile.
			const decided = decideUpdate({
				client: this.#env.client,
				server: this.server,
				attempted: this.#attempted,
				barrier: this.#env.barrier.state,
				navigating: this.navigating
			});
			if (decided.kind !== 'reloading' || this.#draining) return;
			this.#draining = true;
			// The shell re-evaluates only when `state` changes, and draining
			// does not change it: arm the choice here, or a guard that never
			// settles would hold the reload without one.
			this.#watchStall(true);
			void this.#env.barrier
				.drain()
				.then((result) => {
					if (!result.ok) {
						this.#refused = result.reason;
						return;
					}
					// Writes may have started or the navigation moved while draining.
					const settled = decideUpdate({
						client: this.#env.client,
						server: this.server,
						attempted: this.#attempted,
						barrier: this.#env.barrier.state,
						navigating: this.navigating
					});
					if (settled.kind === 'reloading' && this.server) this.#reload(this.server);
				})
				.finally(() => {
					this.#draining = false;
					this.evaluate();
				});
		});
	}

	/**
	 * The user chose to reload now, from the notice or About. It still waits
	 * for writes and session changes on their way, and does not unload over
	 * unsaved input: a guard's refusal is shown as a choice instead.
	 */
	async reloadNow(): Promise<void> {
		if (this.#requested || this.#reloading) return;
		this.#refused = undefined;
		this.#requested = true;
		this.#watchStall(true);
		try {
			const result = await this.#env.barrier.drain();
			if (this.#reloading) return;
			if (!result.ok) {
				this.#refused = result.reason;
				return;
			}
			this.#unload();
		} finally {
			this.#requested = false;
			this.#watchStall(this.#draining);
		}
	}

	/** The user chose to keep waiting; the choice comes back after another `stallAfter`. */
	keepWaiting(): void {
		this.#stalled = false;
		this.#refused = undefined;
		this.#cancelStall?.();
		this.#cancelStall = undefined;
		if (this.#requested || this.#draining) this.#watchStall(true);
	}

	/** The user accepted that work not yet saved may be lost. */
	reloadAnyway(): void {
		if (this.#reloading) return;
		this.#refused = undefined;
		this.#stalled = false;
		this.#unload();
	}

	dispose(): void {
		this.#cancel?.();
		this.#cancelStall?.();
	}

	#unload(): void {
		if (this.server && buildsDiffer(this.#env.client, this.server)) {
			this.#remember(buildKey(this.server));
		}
		this.#reloading = true;
		this.#env.reload();
	}

	/** While a save holds the reload, offer the choice once it has held for `stallAfter`. */
	#watchStall(holding: boolean): void {
		if (!holding) {
			this.#cancelStall?.();
			this.#cancelStall = undefined;
			if (this.#stalled) this.#stalled = false;
			return;
		}
		if (this.#stalled || this.#cancelStall) return;
		this.#cancelStall = (this.#env.stall ?? defaultAfter)(stallAfter, () => {
			this.#cancelStall = undefined;
			this.#stalled = true;
		});
	}

	#reload(target: BuildIdentity): void {
		if (this.#reloading) return;
		const key = buildKey(target);
		this.#attempted = key;
		// Without a record of this attempt the next load could not tell it had
		// already tried, and might loop. Leave the reload to the user instead.
		if (!this.#remember(key)) return;
		this.#reloading = true;
		this.#env.reload();
	}

	#remember(key: string): boolean {
		try {
			if (!this.#env.storage) return false;
			this.#env.storage.setItem(attemptKey, key);
			return this.#env.storage.getItem(attemptKey) === key;
		} catch {
			return false;
		}
	}
}

function read(storage: KeyValueStore | undefined): string | undefined {
	try {
		return storage?.getItem(attemptKey) ?? undefined;
	} catch {
		return undefined;
	}
}

function defaultAfter(ms: number, run: () => void): () => void {
	const handle = setTimeout(run, ms);
	return () => clearTimeout(handle);
}

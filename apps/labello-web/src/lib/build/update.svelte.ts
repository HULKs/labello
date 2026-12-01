import type { BuildIdentity } from '#lib/api/contract.js';
import type { SessionGuard } from '#lib/work/session-guard.js';
import { buildKey, buildsDiffer } from './identity.js';

/**
 * Whether reloading now would lose work. `saving`: a write is on its way to
 * the server or to device storage. `unsaved`: input exists that is not yet
 * saved on this device. Draft storage (package 29) and every command
 * coordinator report here; the reload waits until all are clear.
 */
export type BarrierState = 'clear' | 'saving' | 'unsaved';

export interface BarrierParticipant {
	/** Read reactive state here, so the barrier re-evaluates when it changes. */
	state(): BarrierState;
}

const weight: Record<BarrierState, number> = { clear: 0, saving: 1, unsaved: 2 };

/**
 * Everything a reload must wait for. Participants report a reactive state
 * for the notice; guards are awaited right before any reload, managed or
 * manual, so a write sent a moment ago still lands first.
 */
export class SaveBarrier {
	#participants = $state<BarrierParticipant[]>([]);
	#guards: SessionGuard[] = [];

	register(participant: BarrierParticipant): () => void {
		this.#participants = [...this.#participants, participant];
		return () => {
			this.#participants = this.#participants.filter((entry) => entry !== participant);
		};
	}

	/** A coordinator whose writes must land before the page unloads. */
	guard(guard: SessionGuard): () => void {
		this.#guards = [...this.#guards, guard];
		return () => {
			this.#guards = this.#guards.filter((entry) => entry !== guard);
		};
	}

	/** Wait for every guard's writes. `false` when one holds input not yet saved. */
	async drain(): Promise<boolean> {
		const results = await Promise.all(this.#guards.map((guard) => guard.saveBarrier()));
		return results.every(Boolean) && this.state === 'clear';
	}

	/** The most restrictive participant's state. */
	get state(): BarrierState {
		let state: BarrierState = 'clear';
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
	| { kind: 'blocked' };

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
	#draining = false;
	#env: UpdateEnvironment;
	#cancel: (() => void) | undefined;

	constructor(env: UpdateEnvironment) {
		this.#env = env;
		this.#attempted = read(env.storage);
	}

	get state(): UpdateState {
		if (this.#reloading) return { kind: 'reloading' };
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
		const ready =
			decideUpdate({
				client: this.#env.client,
				server: this.server,
				attempted: this.#attempted,
				barrier: this.#env.barrier.state,
				navigating: this.navigating
			}).kind === 'reloading';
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
			void this.#env.barrier
				.drain()
				.then((clear) => {
					// Writes may have started or the navigation moved while draining.
					const settled = decideUpdate({
						client: this.#env.client,
						server: this.server,
						attempted: this.#attempted,
						barrier: this.#env.barrier.state,
						navigating: this.navigating
					});
					if (clear && settled.kind === 'reloading' && this.server) this.#reload(this.server);
				})
				.finally(() => (this.#draining = false));
		});
	}

	/**
	 * The user chose to reload now, from the notice or About. It still waits
	 * for writes on their way, and does not unload over unsaved input.
	 */
	async reloadNow(): Promise<void> {
		if (this.#requested || this.#reloading) return;
		this.#requested = true;
		try {
			if (!(await this.#env.barrier.drain()) || this.#reloading) return;
			if (this.server && buildsDiffer(this.#env.client, this.server)) {
				this.#remember(buildKey(this.server));
			}
			this.#reloading = true;
			this.#env.reload();
		} finally {
			this.#requested = false;
		}
	}

	dispose(): void {
		this.#cancel?.();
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

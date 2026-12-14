import { describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { buildsDiffer } from './identity.js';
import {
	BuildUpdate,
	decideUpdate,
	SaveBarrier,
	settleDelay,
	type BarrierState,
	type KeyValueStore
} from './update.svelte.js';
import { guardCleared, stallAfter, type GuardResult } from '#lib/work/session-guard.js';

const client = { releaseTag: 'v1', sourceCommit: 'a'.repeat(40) };
const next = { releaseTag: 'v2', sourceCommit: 'b'.repeat(40) };
const development = { releaseTag: null, sourceCommit: null };

describe('build identity', () => {
	it('never asks a development build to reload', () => {
		expect(buildsDiffer(development, next)).toBe(false);
		expect(buildsDiffer(client, development)).toBe(false);
		expect(buildsDiffer(client, { ...client })).toBe(false);
		expect(buildsDiffer(client, next)).toBe(true);
	});
});

describe('the managed reload decision', () => {
	const base = {
		client,
		server: next,
		attempted: undefined,
		barrier: 'clear' as BarrierState,
		navigating: false
	};
	it('reloads only when nothing would be lost', () => {
		expect(decideUpdate(base)).toEqual({ kind: 'reloading' });
		expect(decideUpdate({ ...base, barrier: 'saving' })).toEqual({
			kind: 'waiting',
			reason: 'saving'
		});
		expect(decideUpdate({ ...base, barrier: 'unsaved' })).toEqual({
			kind: 'waiting',
			reason: 'unsaved'
		});
		expect(decideUpdate({ ...base, navigating: true })).toEqual({
			kind: 'waiting',
			reason: 'navigating'
		});
		expect(decideUpdate({ ...base, server: client })).toEqual({ kind: 'current' });
		expect(decideUpdate({ ...base, server: undefined })).toEqual({ kind: 'current' });
	});

	it('does not loop on a target it already reloaded for', () => {
		expect(decideUpdate({ ...base, attempted: 'v2@' + 'b'.repeat(40) })).toEqual({
			kind: 'blocked'
		});
	});
});

function memory(): KeyValueStore & { values: Map<string, string> } {
	const values = new Map<string, string>();
	return {
		values,
		getItem: (key) => values.get(key) ?? null,
		setItem: (key, value) => void values.set(key, value)
	};
}

describe('the save barrier', () => {
	it('waits for every participant, then reloads once after settling', async () => {
		const barrier = new SaveBarrier();
		let saving = $state<BarrierState>('saving');
		barrier.register({ state: () => saving });
		const timers: (() => void)[] = [];
		let reloads = 0;
		const storage = memory();
		const update = new BuildUpdate({
			client,
			barrier,
			storage,
			reload: () => (reloads += 1),
			after: (ms, run) => {
				expect(ms).toBe(settleDelay);
				timers.push(run);
				return () => timers.splice(timers.indexOf(run), 1);
			}
		});
		update.observe(next);
		update.evaluate();
		expect(update.state).toEqual({ kind: 'waiting', reason: 'saving' });
		expect(timers).toHaveLength(0);

		saving = 'clear';
		flushSync();
		update.evaluate();
		expect(timers).toHaveLength(1);
		// A save that starts while settling cancels this attempt.
		saving = 'unsaved';
		timers[0]!();
		expect(reloads).toBe(0);

		saving = 'clear';
		update.evaluate();
		timers.at(-1)!();
		await vi.waitFor(() => expect(reloads).toBe(1));
		expect(storage.values.get('labello.build.reloadTarget')).toBe('v2@' + 'b'.repeat(40));

		// After the reload, the same target is remembered: no second automatic reload.
		const after = new BuildUpdate({ client, barrier, storage, reload: () => (reloads += 1) });
		after.observe(next);
		after.evaluate();
		expect(after.state).toEqual({ kind: 'blocked' });
		expect(reloads).toBe(1);
	});

	it('leaves the reload to the user when the attempt cannot be remembered', async () => {
		const barrier = new SaveBarrier();
		let reloads = 0;
		const update = new BuildUpdate({
			client,
			barrier,
			reload: () => (reloads += 1),
			after: (_ms, run) => {
				run();
				return () => {};
			}
		});
		update.observe(next);
		update.evaluate();
		await vi.waitFor(() => expect(update.state).toEqual({ kind: 'blocked' }));
		expect(reloads).toBe(0);
		await update.reloadNow();
		expect(reloads).toBe(1);
	});

	it('holds every reload, managed or manual, until a sent write is answered', async () => {
		const barrier = new SaveBarrier();
		let answer = () => {};
		let pending = false;
		barrier.guard({
			saveBarrier: () =>
				pending
					? new Promise<GuardResult>((resolve) => (answer = () => resolve(guardCleared)))
					: Promise.resolve(guardCleared),
			prepareSessionChange: () => Promise.resolve(guardCleared),
			state: () => 'clear'
		});
		let reloads = 0;
		const update = new BuildUpdate({
			client,
			barrier,
			storage: memory(),
			reload: () => (reloads += 1),
			after: (_ms, run) => {
				run();
				return () => {};
			}
		});
		update.observe(next);
		pending = true;
		update.evaluate();
		const manual = update.reloadNow();
		expect(update.state).toEqual({ kind: 'waiting', reason: 'saving' });
		await Promise.resolve();
		expect(reloads).toBe(0);
		answer();
		await manual;
		await vi.waitFor(() => expect(reloads).toBe(1));
	});

	it('does not reload by hand over unsaved input, and lets the user choose', async () => {
		const barrier = new SaveBarrier();
		const unsaved: GuardResult = { ok: false, reason: 'unsaved' };
		barrier.guard({
			saveBarrier: () => Promise.resolve(unsaved),
			prepareSessionChange: () => Promise.resolve(unsaved),
			state: () => 'clear'
		});
		let reloads = 0;
		const update = new BuildUpdate({ client, barrier, reload: () => (reloads += 1) });
		update.observe(next);
		await update.reloadNow();
		expect(reloads).toBe(0);
		expect(update.state).toEqual({ kind: 'held', reason: 'unsaved' });
		update.keepWaiting();
		expect(update.state.kind).not.toBe('held');
		expect(reloads).toBe(0);
		await update.reloadNow();
		update.reloadAnyway();
		expect(reloads).toBe(1);
	});

	it('reads a guard that throws as unknown work, never as clear', async () => {
		const barrier = new SaveBarrier();
		barrier.guard({
			saveBarrier: () => Promise.reject(new Error('storage closed')),
			prepareSessionChange: () => Promise.resolve(guardCleared),
			state: () => 'clear'
		});
		let reloads = 0;
		const update = new BuildUpdate({ client, barrier, reload: () => (reloads += 1) });
		update.observe(next);
		await update.reloadNow();
		expect(reloads).toBe(0);
		expect(update.state).toEqual({ kind: 'held', reason: 'failed' });
	});

	it('holds a reload by hand until a session change settles', async () => {
		const barrier = new SaveBarrier();
		let settle = () => {};
		const logout = barrier.track(new Promise<void>((resolve) => (settle = resolve)));
		expect(barrier.state).toBe('saving');
		let reloads = 0;
		const update = new BuildUpdate({ client, barrier, reload: () => (reloads += 1) });
		update.observe(next);
		const manual = update.reloadNow();
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(reloads).toBe(0);
		settle();
		await logout;
		await manual;
		expect(reloads).toBe(1);
		expect(barrier.state).toBe('clear');
	});

	it('shows the choice when a managed reload is refused, and never retries by itself', async () => {
		const barrier = new SaveBarrier();
		let barriers = 0;
		barrier.guard({
			state: () => 'clear',
			saveBarrier: () => {
				barriers += 1;
				return Promise.resolve({ ok: false, reason: 'failed' });
			},
			prepareSessionChange: () => Promise.resolve(guardCleared)
		});
		const settles: (() => void)[] = [];
		let reloads = 0;
		const update = new BuildUpdate({
			client,
			barrier,
			storage: memory(),
			reload: () => (reloads += 1),
			after: (_ms, run) => {
				settles.push(run);
				return () => settles.splice(settles.indexOf(run), 1);
			},
			stall: () => () => {}
		});
		update.observe(next);
		update.evaluate();
		settles.shift()!();
		await vi.waitFor(() => expect(update.state).toEqual({ kind: 'held', reason: 'failed' }));
		// Every later evaluation, as the shell's effect makes them, stays put.
		for (let round = 0; round < 3; round += 1) update.evaluate();
		expect(settles).toHaveLength(0);
		expect(barriers).toBe(1);
		expect(reloads).toBe(0);

		// Waiting is the user's choice: one more attempt, refused again, asks again.
		update.keepWaiting();
		update.evaluate();
		settles.shift()!();
		await vi.waitFor(() => expect(update.state).toEqual({ kind: 'held', reason: 'failed' }));
		expect(barriers).toBe(2);
		update.reloadAnyway();
		expect(reloads).toBe(1);
	});

	it('offers the choice when a managed reload’s guard never settles', async () => {
		const barrier = new SaveBarrier();
		// The guard reports clear, but its final barrier never answers.
		barrier.guard({
			state: () => 'clear',
			saveBarrier: () => new Promise<GuardResult>(() => {}),
			prepareSessionChange: () => Promise.resolve(guardCleared)
		});
		const stalls: (() => void)[] = [];
		let reloads = 0;
		const update = new BuildUpdate({
			client,
			barrier,
			storage: memory(),
			reload: () => (reloads += 1),
			after: (_ms, run) => {
				run();
				return () => {};
			},
			stall: (_ms, run) => {
				stalls.push(run);
				return () => {};
			}
		});
		update.observe(next);
		// One evaluation, as the shell's effect makes: the settle timer starts draining.
		update.evaluate();
		expect(stalls).toHaveLength(1);
		stalls[0]!();
		expect(update.state).toEqual({ kind: 'held', reason: 'stalled' });
		await Promise.resolve();
		expect(reloads).toBe(0);
		update.reloadAnyway();
		expect(reloads).toBe(1);
	});

	it('offers a choice when a save never settles, and keeps waiting if asked', () => {
		const barrier = new SaveBarrier();
		void barrier.track(new Promise<void>(() => {}));
		const stalls: (() => void)[] = [];
		let reloads = 0;
		const update = new BuildUpdate({
			client,
			barrier,
			reload: () => (reloads += 1),
			stall: (ms, run) => {
				expect(ms).toBe(stallAfter);
				stalls.push(run);
				return () => {};
			}
		});
		update.observe(next);
		void update.reloadNow();
		update.evaluate();
		expect(update.state).toEqual({ kind: 'waiting', reason: 'saving' });
		expect(stalls).toHaveLength(1);
		stalls[0]!();
		expect(update.state).toEqual({ kind: 'held', reason: 'stalled' });

		// Waiting asks again after another interval; nothing reloads by itself.
		update.keepWaiting();
		update.evaluate();
		expect(update.state).toEqual({ kind: 'waiting', reason: 'saving' });
		expect(stalls).toHaveLength(2);
		stalls[1]!();
		expect(update.state).toEqual({ kind: 'held', reason: 'stalled' });
		expect(reloads).toBe(0);
		update.reloadAnyway();
		expect(reloads).toBe(1);
	});
});

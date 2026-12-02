import { describe, expect, it } from 'vitest';
import { isGuardResult, type SessionGuard } from './session-guard.js';

/** One coordinator under test, idle, with a way to put a write on its way. */
export interface GuardHarness {
	guard: SessionGuard;
	/**
	 * Send one write that stays unanswered until the returned function is
	 * called. Resolves once the guard has sent it.
	 */
	startWrite(): Promise<() => void>;
}

const pending = Symbol('pending');

/** Whether `promise` is still pending after the current tasks have run. */
async function stillPending(promise: Promise<unknown>): Promise<boolean> {
	const raced = await Promise.race([
		promise,
		new Promise((resolve) => setTimeout(() => resolve(pending), 20))
	]);
	return raced === pending;
}

/**
 * The `SessionGuard` contract as tests. Every implementation runs it:
 * `sessionGuardContract('MyCoordinator', () => harness)` in its own spec.
 */
export function sessionGuardContract(
	name: string,
	create: () => GuardHarness | Promise<GuardHarness>
): void {
	describe(`${name} as a SessionGuard`, () => {
		it('is clear when idle and answers both hooks with { ok: true }', async () => {
			const { guard } = await create();
			expect(guard.state()).toBe('clear');
			const barrier: unknown = await guard.saveBarrier();
			expect(isGuardResult(barrier) && barrier).toEqual({ ok: true });
			const prepared: unknown = await guard.prepareSessionChange();
			expect(isGuardResult(prepared) && prepared).toEqual({ ok: true });
		});

		it('reports saving and holds saveBarrier until a sent write is answered', async () => {
			const harness = await create();
			const { guard } = harness;
			const release = await harness.startWrite();
			expect(guard.state()).toBe('saving');
			const barrier = guard.saveBarrier();
			expect(await stillPending(barrier)).toBe(true);
			release();
			const result: unknown = await barrier;
			expect(isGuardResult(result) && result).toEqual({ ok: true });
			expect(guard.state()).toBe('clear');
		});

		it('holds prepareSessionChange until a sent write is answered', async () => {
			const harness = await create();
			const { guard } = harness;
			const release = await harness.startWrite();
			const prepared = guard.prepareSessionChange();
			expect(await stillPending(prepared)).toBe(true);
			release();
			// The write succeeded: nothing stands in the way of the session change.
			const result: unknown = await prepared;
			expect(isGuardResult(result) && result).toEqual({ ok: true });
		});
	});
}

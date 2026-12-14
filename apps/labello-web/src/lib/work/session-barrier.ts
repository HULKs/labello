import type { WorkCoordinator } from './coordinator.svelte.js';
import { settleGuard, type SessionGuard } from './session-guard.js';

/**
 * The work coordinator as package 28's shell `SessionGuard`. The coordinator
 * answers every hook with an explicit `GuardResult` and never throws for
 * unsaved work; `settleGuard` only fails closed on an unexpected rejection.
 * Registered with the shell as `barrier.guard(workSessionGuard(work))`.
 *
 * The hooks wait until the queue is drained, without the coordinator's own
 * 8 s bound: the shell bounds the wait itself (`stallAfter`) and then offers
 * the user to keep waiting, so a slow save is never reported as failed
 * while it may still land.
 */
export function workSessionGuard(work: WorkCoordinator): SessionGuard {
	return {
		state: () => work.state(),
		saveBarrier: () => settleGuard(() => work.saveBarrier(Infinity)),
		prepareSessionChange: () => settleGuard(() => work.prepareSessionChange(Infinity))
	};
}

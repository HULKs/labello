import { describe, expect, it } from 'vitest';
import { isGuardResult, settleGuard, type GuardResult } from './session-guard.js';

describe('settling a guard call', () => {
	it('passes a well-formed result through', async () => {
		await expect(settleGuard(() => Promise.resolve({ ok: true }))).resolves.toEqual({ ok: true });
		const unsaved: GuardResult = { ok: false, reason: 'unsaved' };
		await expect(settleGuard(() => Promise.resolve(unsaved))).resolves.toEqual(unsaved);
	});

	it('fails closed on a rejection, undefined or a malformed answer', async () => {
		const failed = { ok: false, reason: 'failed' };
		await expect(settleGuard(() => Promise.reject(new Error('closed')))).resolves.toEqual(failed);
		const answers: unknown[] = [undefined, true, { ok: false }, { ok: false, reason: 'other' }];
		for (const answer of answers) {
			await expect(settleGuard(() => Promise.resolve(answer as GuardResult))).resolves.toEqual(
				failed
			);
		}
		expect(isGuardResult({ ok: true })).toBe(true);
	});
});

// The work coordinator runs `sessionGuardContract` through `workSessionGuard`
// in coordinator.spec.ts.

import { describe, expect, it, vi } from 'vitest';
import { createLabelloApi } from '#lib/api/client.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken, scenarioSelection } from '#lib/dev/scenarios.js';
import { BoxObjectsWork } from './box-objects.svelte.js';
import { sessionGuardContract } from './session-guard.contract.js';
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

sessionGuardContract('BoxObjectsWork', () => {
	const gates: (() => void)[] = [];
	let holdConfirm = false;
	const fetch = scenarioFetch('claimed');
	const api = createLabelloApi({
		baseUrl: 'http://labello.test/api',
		csrfToken: () => scenarioCsrfToken,
		fetch: async (request) => {
			if (holdConfirm && request.url.endsWith('/confirm')) {
				await new Promise<void>((resolve) => gates.push(resolve));
			}
			return fetch(request);
		}
	});
	const work = new BoxObjectsWork(api, { operationId: () => 'op-contract' });
	return {
		guard: work,
		async startWrite() {
			work.follow(scenarioSelection);
			work.start(scenarioSelection);
			await vi.waitFor(() => {
				expect(work.view.kind === 'claimed' && work.view.displayed).toBe(true);
			});
			const view = work.view;
			if (view.kind !== 'claimed') throw new Error('No object to confirm');
			holdConfirm = true;
			work.confirm({
				selection: scenarioSelection,
				imageId: view.item.imageId,
				assignmentId: view.item.assignmentId
			});
			await vi.waitFor(() => expect(gates).toHaveLength(1));
			return () => gates.shift()?.();
		}
	};
});

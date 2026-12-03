import type { ComponentProps } from 'svelte';
import { it, expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import { createLabelloApi } from '#lib/api/client.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import DataHarness from '#lib/test/DataHarness.svelte';
import ScopePanel from './ScopePanel.svelte';

it('requires fresh consent after a stale reset, discloses whole runs, and rereads the matching pause before Resume', async () => {
	const api = createLabelloApi({ fetch: scenarioFetch('dataAdmin') });
	let revision = 1,
		stale = true,
		paused = false;
	api.predictions.scope = (_id, body) =>
		Promise.resolve({
			ok: true,
			value: {
				revision: String(revision),
				retainedResults: body.action === 'reset' && !paused ? revision : 0,
				affectedRuns: body.action === 'reset' && !paused ? 2 : 0,
				scopes: [{ configId: 'model-a', workflowId: 'robots', paused }]
			}
		});
	const applied = vi.spyOn(api.predictions, 'changeScope').mockImplementation((_id, body) => {
		revision++;
		if (stale) {
			stale = false;
			return Promise.resolve({ ok: false, failure: { kind: 'unexpected', status: 409 } });
		}
		paused = body.action === 'reset';
		return Promise.resolve({ ok: true, value: undefined });
	});
	const onchanged = vi.fn();
	await render(DataHarness<ComponentProps<typeof ScopePanel>>, {
		api,
		userId: 'viewer',
		catalog: [],
		component: ScopePanel,
		inner: { userId: 'viewer', datasetId: 'league', workflows: [], onchanged }
	});
	const reset = page.getByRole('button', { name: 'Reset and pause', exact: true });
	const consent = page.getByRole('checkbox', { name: 'I confirm this reset and pause.' });
	await expect
		.poll(() => document.body.innerText.replace(/\s+/g, ' '))
		.toContain('Cancel 2 whole matching runs');
	await expect.element(reset).toHaveAttribute('aria-disabled', 'true');
	await consent.click();
	await page.getByLabelText('Applies to').selectOptions('model');
	await expect.element(reset).toHaveAttribute('aria-disabled', 'true');
	await consent.click();
	await reset.click();
	await expect
		.poll(() => document.body.innerText.replace(/\s+/g, ' '))
		.toContain('Remove 2 unused prediction results');
	await expect.element(reset).toHaveAttribute('aria-disabled', 'true');
	expect(applied).toHaveBeenCalledTimes(1);
	await consent.click();
	await reset.click();
	await expect.element(page.getByText('Paused scopes', { exact: true })).toBeVisible();
	await page.getByLabelText('Action', { exact: true }).selectOptions('resume');
	await page.getByRole('button', { name: 'Resume preparation', exact: true }).click();
	await expect.element(page.getByText('Prediction preparation resumed.')).toBeVisible();
	expect(applied.mock.calls.map(([, body]) => body)).toEqual([
		{ action: 'reset', scope: { kind: 'model', configId: 'model-a' }, revision: '1' },
		{ action: 'reset', scope: { kind: 'model', configId: 'model-a' }, revision: '2' },
		{ action: 'resume', scope: { kind: 'model', configId: 'model-a' }, revision: '3' }
	]);
	expect(onchanged).toHaveBeenCalledTimes(3);
});

it('retires a pending reset on close and starts a different account without consent', async () => {
	const api = createLabelloApi({ fetch: scenarioFetch('dataAdmin') });
	const reads = vi.spyOn(api.predictions, 'scope').mockResolvedValue({
		ok: true,
		value: {
			revision: '1',
			scopes: [{ configId: 'model', workflowId: 'robots', paused: false }],
			affectedRuns: 1,
			retainedResults: 4
		}
	});
	const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.predictions.changeScope>>>();
	const write = vi.spyOn(api.predictions, 'changeScope').mockReturnValue(pending.promise);
	const onchanged = vi.fn();
	const mount = (userId: string) =>
		render(DataHarness<ComponentProps<typeof ScopePanel>>, {
			api,
			userId,
			catalog: [],
			component: ScopePanel,
			inner: { userId, datasetId: 'league', workflows: [], onchanged }
		});
	const first = await mount('first');
	const consent = page.getByRole('checkbox', { name: 'I confirm this reset and pause.' });
	const reset = page.getByRole('button', { name: 'Reset and pause', exact: true });
	await consent.click();
	await reset.click();
	await expect.element(page.getByLabelText('Applies to')).toBeDisabled();
	expect(write).toHaveBeenCalledTimes(1);
	await first.unmount();
	const readCount = reads.mock.calls.length;
	pending.resolve({ ok: false, failure: { kind: 'unexpected', status: 409 } });
	await pending.promise;
	expect(reads).toHaveBeenCalledTimes(readCount);
	expect(onchanged).not.toHaveBeenCalled();
	await mount('second');
	await expect.element(consent).not.toBeChecked();
	await expect.element(reset).toHaveAttribute('aria-disabled', 'true');
	expect(write).toHaveBeenCalledTimes(1);
});

it('keeps the identity and update time of a historical pause and resumes the exact pair', async () => {
	const api = createLabelloApi({ fetch: scenarioFetch('dataAdmin') });
	const pause = {
		workflowId: 'retired-workflow',
		configId: 'retired-model',
		paused: true,
		runId: 'past-run',
		updatedAt: '2026-03-08T09:30:00Z'
	};
	const reads = vi.spyOn(api.predictions, 'scope').mockResolvedValue({
		ok: true,
		value: { revision: 'history', retainedResults: 0, affectedRuns: 0, scopes: [pause] }
	});
	const write = vi
		.spyOn(api.predictions, 'changeScope')
		.mockResolvedValue({ ok: true, value: undefined });
	await render(DataHarness<ComponentProps<typeof ScopePanel>>, {
		api,
		userId: 'viewer',
		catalog: [],
		component: ScopePanel,
		inner: { userId: 'viewer', datasetId: 'league', workflows: [], onchanged: vi.fn() }
	});
	const row = page.getByRole('listitem');
	for (const text of ['retired-workflow', 'retired-model', 'Run past-run', '09:30 UTC']) {
		await expect.poll(() => row.query()?.textContent?.replace(/\s+/g, ' ')).toContain(text);
	}
	await page.getByLabelText('Action', { exact: true }).selectOptions('resume');
	await page.getByLabelText('Applies to').selectOptions('dataset');
	await expect
		.poll(() =>
			reads.mock.calls.some(([, body]) => body.action === 'resume' && body.scope.kind === 'dataset')
		)
		.toBe(true);
	await page.getByLabelText('Applies to').selectOptions('intersection');
	await page.getByRole('button', { name: 'Resume preparation', exact: true }).click();
	expect(write.mock.calls.map(([, body]) => body)).toEqual([
		{
			action: 'resume',
			revision: 'history',
			scope: { kind: 'intersection', workflowId: pause.workflowId, configId: pause.configId }
		}
	]);
});

import { activateControl } from '#lib/test/activate-control.js';
import { createQueryClient, queryKeys } from '#lib/query.js';
import { tick, type ComponentProps } from 'svelte';
import { it, expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import { createLabelloApi } from '#lib/api/client.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import DataHarness from '#lib/test/DataHarness.svelte';
import ScopePanel from './ScopePanel.svelte';

async function select(label: string, value: string) {
	const control = page.getByLabelText(label, { exact: true });
	await expect.element(control).toBeEnabled();
	const element = control.element();
	if (!(element instanceof HTMLSelectElement)) throw new Error('Expected a select');
	element.value = value;
	element.dispatchEvent(new Event('change', { bubbles: true }));
	await tick();
}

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
	await activateControl(consent);
	await select('Applies to', 'model');
	await expect.element(reset).toHaveAttribute('aria-disabled', 'true');
	await activateControl(consent);
	await activateControl(reset);
	await expect
		.poll(() => document.body.innerText.replace(/\s+/g, ' '))
		.toContain('Remove 2 unused prediction results');
	await expect.element(reset).toHaveAttribute('aria-disabled', 'true');
	expect(applied).toHaveBeenCalledTimes(1);
	await activateControl(consent);
	await activateControl(reset);
	await expect.element(page.getByText('Paused scopes', { exact: true })).toBeVisible();
	await select('Action', 'resume');
	await activateControl(page.getByRole('button', { name: 'Resume preparation', exact: true }));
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
	await activateControl(consent);
	await activateControl(reset);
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
	await select('Action', 'resume');
	await select('Applies to', 'dataset');
	await expect
		.poll(() =>
			reads.mock.calls.some(([, body]) => body.action === 'resume' && body.scope.kind === 'dataset')
		)
		.toBe(true);
	await select('Applies to', 'intersection');
	await activateControl(page.getByRole('button', { name: 'Resume preparation', exact: true }));
	expect(write.mock.calls.map(([, body]) => body)).toEqual([
		{
			action: 'resume',
			revision: 'history',
			scope: { kind: 'intersection', workflowId: pause.workflowId, configId: pause.configId }
		}
	]);
});

it('offers a new dataset reset when the last binding disappears but its runs and hints remain', async () => {
	const api = createLabelloApi({ fetch: scenarioFetch('dataAdmin') });
	const client = createQueryClient();
	let bound = true,
		outstanding = true;
	vi.spyOn(api.predictions, 'scope').mockImplementation((_id, body) =>
		Promise.resolve({
			ok: true,
			value: {
				revision: bound ? 'configured' : outstanding ? 'unbound' : 'empty',
				retainedResults: outstanding && body.action === 'reset' ? 1 : 0,
				affectedRuns: outstanding && body.action === 'reset' ? 1 : 0,
				scopes: bound ? [{ configId: 'old-model', workflowId: 'robots', paused: false }] : []
			}
		})
	);
	const applied = vi.spyOn(api.predictions, 'changeScope').mockImplementation(() => {
		outstanding = false;
		return Promise.resolve({ ok: true, value: undefined });
	});
	await render(DataHarness<ComponentProps<typeof ScopePanel>>, {
		api,
		client,
		userId: 'viewer',
		catalog: [],
		component: ScopePanel,
		inner: { userId: 'viewer', datasetId: 'league', workflows: [], onchanged: vi.fn() }
	});
	const target = page.getByLabelText('Applies to', { exact: true });
	const consent = page.getByRole('checkbox', { name: 'I confirm this reset and pause.' });
	const reset = page.getByRole('button', { name: 'Reset and pause', exact: true });
	await select('Applies to', 'intersection');
	await activateControl(consent);
	await expect.element(reset).toHaveAttribute('aria-disabled', 'false');
	bound = false;
	await client.invalidateQueries({ queryKey: queryKeys.dataset('viewer', 'league') });
	await expect.element(target).toHaveValue('dataset');
	await expect
		.element(
			page.getByText(
				/Remove 1 unused prediction result\. Cancel 1 whole matching run.*Pause preparation for 0 workflow/
			)
		)
		.toBeVisible();
	await expect.element(reset).toHaveAttribute('aria-disabled', 'true');
	await expect.element(consent).not.toBeChecked();
	await activateControl(consent);
	await activateControl(reset);
	await expect
		.element(page.getByText(/Remove 0 unused prediction results\. Cancel 0 whole matching runs/))
		.toBeVisible();
	await expect.element(reset).toHaveAttribute('aria-disabled', 'true');
	await expect.element(consent).not.toBeInTheDocument();
	expect(applied.mock.calls).toEqual([
		['league', { action: 'reset', scope: { kind: 'dataset' }, revision: 'unbound' }]
	]);
	await select('Action', 'resume');
	await expect
		.element(page.getByRole('button', { name: 'Resume preparation', exact: true }))
		.toHaveAttribute('aria-disabled', 'true');
});

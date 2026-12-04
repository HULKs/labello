import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi } from '#lib/api/client.js';
import DataHarness from '#lib/test/DataHarness.svelte';
import ReviewSubmitter from './ReviewSubmitter.svelte';

it('clears attribution across display and account changes, including late reads and missing rows', async () => {
	const api = createLabelloApi();
	let finish!: () => void;
	let oldSignal: AbortSignal | undefined;
	let refuse = true;
	api.reviewSubmitters = async (_dataset, image, signal) => {
		if (image === 'old') {
			oldSignal = signal;
			await new Promise<void>((done) => {
				finish = done;
			});
			return { ok: true, value: [{ imageId: image, taskId: 'ball', userId: 'old-author' }] };
		}
		if (refuse) return { ok: false, failure: { kind: 'unreachable' } };
		return { ok: true, value: [{ imageId: image, taskId: 'other-task', userId: 'other-author' }] };
	};
	const inner = {
		datasetId: 'ds',
		imageId: 'old',
		taskId: 'ball',
		assignmentId: 'one',
		revision: '1'
	};
	const mounted = await render(DataHarness<typeof inner>, {
		component: ReviewSubmitter,
		api,
		inner,
		userId: 'first',
		catalog: []
	});
	await expect.element(page.getByText('Loading submitter…')).toBeVisible();
	await mounted.rerender({
		inner: { ...inner, imageId: 'new', assignmentId: 'two' },
		userId: 'second'
	});
	await expect.element(page.getByText('Submitter unavailable.')).toBeVisible();
	expect(oldSignal?.aborted).toBe(true);
	finish();
	refuse = false;
	await page.getByRole('button', { name: 'Retry' }).click();
	await expect.element(page.getByText('No submitter recorded.')).toBeVisible();
	await expect.element(page.getByText(/old-author|other-author/)).not.toBeInTheDocument();
});

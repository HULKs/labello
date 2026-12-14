import { describe, expect, it } from 'vitest';
import {
	predictionSelectionFixture,
	recordedDeliveryActivity,
	type JobResource,
	type PredictionDryRun
} from '#lib/api/contract.js';
import {
	blockerCount,
	blockerKey,
	PredictionForm,
	type PredictionRoutes
} from './prediction-form.svelte.js';

const job = { ...(recordedDeliveryActivity.job as JobResource), kind: 'prelabel' as const };
const stale = {
	ok: false as const,
	failure: {
		kind: 'rejected' as const,
		status: 409,
		envelope: {
			code: 'conflict' as const,
			message: 'stale',
			requestId: 'r',
			fieldErrors: [{ path: 'revision', code: 'staleRevision', params: {} }]
		}
	}
};

function server(options: { stale?: number; totals?: number[] } = {}) {
	let revision = 0;
	let stales = options.stale ?? 0;
	const generated: string[] = [];
	const routes: PredictionRoutes = {
		dryRun: (_dataset, workflowIds) => {
			revision += 1;
			const value: PredictionDryRun = {
				revision: `rev-${revision}`,
				workflows: workflowIds.map((workflowId) => ({
					workflowId,
					total: options.totals?.[revision - 1] ?? 40,
					reusable: 4,
					blockers: []
				}))
			};
			return Promise.resolve({ ok: true, value });
		},
		generate: (_dataset, body) => {
			generated.push(body.revision);
			if (stales-- > 0) return Promise.resolve(stale);
			return Promise.resolve({ ok: true, value: job });
		}
	};
	return { routes, generated };
}

describe('PredictionForm', () => {
	it('estimates the selection and generates with its revision', async () => {
		const { routes, generated } = server();
		const form = new PredictionForm('robots', routes);
		expect(form.blockedBy).toBe('noSelection');
		form.toggle('bounding_box:robot', true);
		expect(form.blockedBy).toBe('estimating');
		await form.refresh();
		expect(form.totals).toEqual({ total: 40, reusable: 4 });
		expect(await form.submit()).toEqual(job);
		expect(generated).toEqual(['rev-1']);
	});

	it('re-estimates a stale revision silently when the outcome is unchanged', async () => {
		const { routes, generated } = server({ stale: 1 });
		const form = new PredictionForm('robots', routes);
		form.toggle('bounding_box:robot', true);
		await form.refresh();
		expect(await form.submit()).toEqual(job);
		expect(generated).toEqual(['rev-1', 'rev-2']);
	});

	it('asks again when the new estimate differs', async () => {
		const { routes } = server({ stale: 1, totals: [40, 38] });
		const form = new PredictionForm('robots', routes);
		form.toggle('bounding_box:robot', true);
		await form.refresh();
		expect(await form.submit()).toBeNull();
		expect(form.submission.state).toBe('changed');
		expect(form.totals.total).toBe(38);
	});

	it('holds one submission while the selection is edited', async () => {
		const { routes, generated } = server();
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		const sent: string[][] = [];
		const form = new PredictionForm('robots', {
			...routes,
			generate: async (dataset, body) => {
				sent.push(body.selection.workflowIds);
				await held;
				return routes.generate(dataset, body);
			}
		});
		form.toggle('bounding_box:robot', true);
		await form.refresh();
		const first = form.submit();
		form.toggle('bounding_box:ball', true);
		await form.refresh();
		expect(await form.submit()).toBeNull();
		release();
		expect(await first).toEqual(job);
		expect(sent).toEqual([['bounding_box:robot']]);
		expect(generated).toHaveLength(1);
	});

	it('reads the recorded paused blocker', () => {
		const [estimate] = predictionSelectionFixture.dryRun.workflows as PredictionDryRun['workflows'];
		expect(blockerKey(estimate!.blockers[0]!)).toBe('paused');
		expect(blockerCount({ imagesUnavailable: { count: 3 } })).toBe(3);
	});
});

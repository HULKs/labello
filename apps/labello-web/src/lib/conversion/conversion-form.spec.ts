import { describe, expect, it } from 'vitest';
import type { ApiResult } from '#lib/api/client.js';
import {
	recordedCapabilities,
	type CapabilityManifest,
	type ConversionPreview,
	type JobResource,
	type StartConversion
} from '#lib/api/contract.js';
import { decodeDatasetSchema } from '#lib/api/dataset-schema.js';
import { workbenchSchema } from '#lib/dev/workbench.js';
import { ConversionForm, newWorkflow, validId } from './conversion-form.svelte.js';

const manifest = recordedCapabilities as unknown as CapabilityManifest;
const schema = decodeDatasetSchema(workbenchSchema);
const preview = (revision: string, pending = 3): ConversionPreview => ({
	images: 2,
	pending,
	annotated: 0,
	excluded: 0,
	outstanding: pending,
	conflicts: 0,
	blockers: [],
	revision
});
const stale: ApiResult<never> = {
	ok: false,
	failure: {
		kind: 'rejected',
		status: 409,
		envelope: {
			code: 'conflict',
			fieldErrors: [{ path: 'revision', code: 'staleRevision', params: {} }]
		} as never
	}
};

function form(
	previews: ConversionPreview[],
	starts: ApiResult<JobResource>[],
	sent: StartConversion[] = []
) {
	const created = new ConversionForm(
		'robots',
		{
			dryRun: () =>
				Promise.resolve({
					ok: true,
					value: previews.length > 1 ? previews.shift()! : previews[0]!
				}),
			start: (body) => {
				sent.push(body);
				return Promise.resolve(starts.shift()!);
			}
		},
		() => schema,
		() => manifest
	);
	created.autofill();
	return created;
}

describe('conversion form', () => {
	it('fills in the box workflow under conversion and its pose workflow', () => {
		const filled = form([preview('1')], []);
		expect(filled.source).toBe('robot-boxes');
		expect(filled.destination).toBe('robot-pose');
		// A class without a pose workflow has nowhere to go.
		filled.chooseSource('ball-boxes');
		expect(filled.destination).toBe('');
		expect(filled.blockedBy).toBe('noDestination');
	});

	it('offers a free ID for a new workflow and rejects taken and unsafe ones', () => {
		const filled = form([preview('1')], []);
		filled.destination = newWorkflow;
		expect(filled.newId).toBe('robot-boxes-poses');
		expect(filled.task).toEqual({
			datasetId: 'robots',
			sourceTask: 'robot-boxes',
			destinationTask: 'robot-boxes-poses',
			copyWorkflow: 'robot-pose'
		});
		filled.newId = 'robot-pose';
		expect(filled.idError).toBe('taken');
		expect(validId('a/b')).toBe(false);
		expect(validId('é'.repeat(65))).toBe(false);
	});

	it('counts again and starts when a stale revision changed nothing', async () => {
		const sent: StartConversion[] = [];
		const job = { id: 'job' } as JobResource;
		const filled = form([preview('1'), preview('2')], [stale, { ok: true, value: job }], sent);
		await filled.refresh();
		expect(await filled.submit()).toBe(job);
		expect(sent.map((body) => body.revision)).toEqual(['1', '2']);
		expect(sent[0]!.operationId).not.toBe(sent[1]!.operationId);
	});

	it.each(['start', 'recheck'] as const)(
		'closing during %s prevents further requests',
		async (stage) => {
			const revisions: string[] = [];
			let checks = 0;
			const filled = new ConversionForm(
				'robots',
				{
					dryRun: () => {
						checks++;
						if (stage === 'recheck' && checks === 2) filled.stop();
						return Promise.resolve({ ok: true, value: preview(String(checks)) });
					},
					start: (body) => {
						revisions.push(body.revision);
						return Promise.resolve(stale);
					}
				},
				() => schema,
				() => manifest
			);
			filled.autofill();
			await filled.refresh();
			const result = filled.submit();
			if (stage === 'start') filled.stop();
			expect(await result).toBeNull();
			expect(await filled.submit()).toBeNull();
			expect(revisions).toEqual(['1']);
			expect(checks).toBe(stage === 'start' ? 1 : 2);
		}
	);

	it('shows the new count instead of starting when the boxes changed', async () => {
		const filled = form([preview('1'), preview('2', 4)], [stale]);
		await filled.refresh();
		expect(await filled.submit()).toBeNull();
		expect(filled.submission.state).toBe('changed');
		expect(filled.preview?.pending).toBe(4);
	});

	it('starts once, and what was on screen, whatever is chosen meanwhile', async () => {
		const sent: StartConversion[] = [];
		const job = { id: 'job' } as JobResource;
		const filled = form([preview('1'), preview('2')], [stale, { ok: true, value: job }], sent);
		await filled.refresh();
		const starting = filled.submit();
		filled.chooseSource('ball-boxes');
		expect(filled.submission.state).toBe('submitting');
		expect(await filled.submit()).toBeNull();
		expect(await starting).toBe(job);
		expect(sent.map((body) => body.task.destinationTask)).toEqual(['robot-pose', 'robot-pose']);
	});

	it('retries a lost start as the same operation', async () => {
		const sent: StartConversion[] = [];
		const job = { id: 'job' } as JobResource;
		const filled = form(
			[preview('1')],
			[
				{ ok: false, failure: { kind: 'unreachable' } },
				{ ok: true, value: job }
			],
			sent
		);
		await filled.refresh();
		expect(await filled.submit()).toBeNull();
		expect(filled.submission.state).toBe('failed');
		expect(await filled.submit()).toBe(job);
		expect(sent[1]!.operationId).toBe(sent[0]!.operationId);
	});

	const job = (id: string, outcome: JobResource['outcome'] = null) =>
		({ id, outcome }) as JobResource;
	const lost: ApiResult<never> = { ok: false, failure: { kind: 'unreachable' } };
	function counted(starts: ApiResult<JobResource>[]) {
		const sent: StartConversion[] = [];
		let count = 0;
		const created = new ConversionForm(
			'robots',
			{
				// Every count is new: the dataset keeps changing.
				dryRun: () => Promise.resolve({ ok: true, value: preview(String((count += 1))) }),
				start: (body) => {
					sent.push(body);
					return Promise.resolve(starts.shift()!);
				}
			},
			() => schema,
			() => manifest
		);
		created.autofill();
		return { form: created, sent };
	}

	it('does not know how an unanswered start ended, and repeats that operation', async () => {
		const refusal: ApiResult<never> = {
			ok: false,
			failure: { kind: 'rejected', status: 401, envelope: { code: 'unauthorized' } as never }
		};
		const { form: filled, sent } = counted([lost, refusal, { ok: true, value: job('new') }]);
		await filled.refresh();
		await filled.submit();
		expect(filled.unanswered?.destinationTask).toBe('robot-pose');
		// Neither a refused sign-in nor a new count makes it another operation.
		await filled.refresh(true);
		await filled.submit();
		expect(filled.unanswered?.destinationTask).toBe('robot-pose');
		await filled.refresh(true);
		expect((await filled.submit())?.id).toBe('new');
		expect(filled.unanswered).toBeUndefined();
		expect(sent).toEqual([sent[0], sent[0], sent[0]]);
	});

	it('settles an unanswered start only by its own operation, not by starting another', async () => {
		const { form: filled, sent } = counted([
			lost,
			{ ok: true, value: job('b') },
			{ ok: true, value: job('a') }
		]);
		await filled.refresh();
		await filled.submit();
		const first = filled.task;
		filled.destination = newWorkflow;
		await filled.refresh();
		expect((await filled.submit())?.id).toBe('b');
		expect(sent[1]!.operationId).not.toBe(sent[0]!.operationId);
		expect(filled.unanswered).toEqual(first);
		expect((await filled.ask())?.id).toBe('a');
		expect(sent[2]).toEqual(sent[0]);
		expect(filled.unanswered).toBeUndefined();
		// What became of it is no longer told as a failure beside that selection.
		filled.destination = 'robot-pose';
		expect(filled.submission.state).toBe('idle');
	});

	it('starts anew once the server says the unanswered start never arrived', async () => {
		const { form: filled, sent } = counted([lost, stale, { ok: true, value: job('new') }]);
		await filled.refresh();
		await filled.submit();
		expect((await filled.submit())?.id).toBe('new');
		expect(sent[1]).toEqual(sent[0]);
		expect(sent[2]!.operationId).not.toBe(sent[0]!.operationId);
		expect(filled.unanswered).toBeUndefined();
	});

	it('resumes a conversion that created its workflow under its original request', async () => {
		const resumed = {
			...schema,
			tasks: [
				...schema.tasks.map((task) => ({ ...task, guideTaskId: null })),
				{
					...schema.tasks.find((task) => task.taskId === 'robot-pose')!,
					taskId: 'posed',
					guideTaskId: 'robot-boxes',
					enabled: false
				}
			]
		};
		const filled = new ConversionForm(
			'robots',
			{
				dryRun: (task) =>
					Promise.resolve({
						ok: true,
						value:
							task.copyWorkflow === 'robot-pose'
								? preview('original')
								: { ...preview('other', 0), images: 0, blockers: [{ ineligible: 'taken' }] }
					}),
				start: () => Promise.reject(new Error('not started'))
			},
			() => resumed,
			() => manifest
		);
		filled.autofill();
		expect(filled.destination).toBe('posed');
		await filled.refresh();
		expect(filled.preview?.revision).toBe('original');
		expect(filled.task?.copyWorkflow).toBe('robot-pose');
		expect(filled.blockedBy).toBeNull();
	});
});

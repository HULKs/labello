import { describe, expect, it } from 'vitest';
import type { ApiResult } from '#lib/api/client.js';
import {
	recordedDeliveryActivity,
	type ExportPreview,
	type JobResource,
	type SubmitExport
} from '#lib/api/contract.js';
import { ExportForm, type ExportRoutes } from './export-form.svelte.js';

const job = recordedDeliveryActivity.job as JobResource;
const robot = { taskId: 'bounding_box:robot', classId: 'robot' };
const ball = { taskId: 'bounding_box:ball', classId: 'ball' };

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

function server(options: { stale?: number; included?: number[] } = {}) {
	let revision = 0;
	let stales = options.stale ?? 0;
	const submits: SubmitExport[] = [];
	const routes: ExportRoutes = {
		preview: (_dataset, selection) => {
			revision += 1;
			const preview: ExportPreview = {
				...(recordedDeliveryActivity.preview as ExportPreview),
				revision: `rev-${revision}`,
				includedImages: options.included?.[revision - 1] ?? 10,
				objects: selection.classes.length * 5
			};
			return Promise.resolve({ ok: true, value: preview } satisfies ApiResult<ExportPreview>);
		},
		submit: (body) => {
			submits.push(body);
			if (stales > 0) {
				stales -= 1;
				return Promise.resolve(stale);
			}
			return Promise.resolve({ ok: true, value: job });
		}
	};
	return { routes, submits };
}

describe('ExportForm', () => {
	it('names what is missing, then previews the options on screen', async () => {
		const form = new ExportForm('robots', server().routes);
		expect(form.blockedBy).toBe('noClasses');
		form.setProfile('ultralytics_yolo_detect_v1', [robot, ball]);
		expect(form.blockedBy).toBe('previewing');
		await form.refresh();
		expect(form.current).toBe(true);
		expect(form.preview?.objects).toBe(10);
		form.toggleClass(ball, false);
		expect(form.current).toBe(false);
		await form.refresh();
		expect(form.preview?.objects).toBe(5);
		form.toggleSplit('val', false);
		form.toggleSplit('val', true);
		expect(form.splits).toEqual(['train', 'val', 'test']);
	});

	it('submits the revision of the preview on screen', async () => {
		const { routes, submits } = server();
		const form = new ExportForm('robots', routes);
		form.setProfile('ultralytics_yolo_detect_v1', [robot]);
		await form.refresh();
		expect(await form.submit()).toEqual(job);
		expect(submits[0]).toMatchObject({ datasetId: 'robots', revision: 'rev-1' });
	});

	it('re-previews a stale revision silently when the outcome is the same', async () => {
		const { routes, submits } = server({ stale: 1 });
		const form = new ExportForm('robots', routes);
		form.setProfile('ultralytics_yolo_detect_v1', [robot]);
		await form.refresh();
		expect(await form.submit()).toEqual(job);
		expect(submits.map((entry) => entry.revision)).toEqual(['rev-1', 'rev-2']);
		expect(form.submitState).toBe('idle');
	});

	it('asks again when the re-preview changes the outcome', async () => {
		const { routes, submits } = server({ stale: 1, included: [10, 9] });
		const form = new ExportForm('robots', routes);
		form.setProfile('ultralytics_yolo_detect_v1', [robot]);
		await form.refresh();
		expect(await form.submit()).toBeNull();
		expect(form.submitState).toBe('changed');
		expect(form.preview?.includedImages).toBe(9);
		expect(submits).toHaveLength(1);
	});

	it('does not export with blockers or nothing to include', async () => {
		const routes: ExportRoutes = {
			...server().routes,
			preview: () =>
				Promise.resolve({
					ok: true,
					value: {
						...(recordedDeliveryActivity.preview as ExportPreview),
						blockingImages: 1,
						blockers: [{ reason: 'split_conflict', target: 'img', memberships: ['train', 'val'] }]
					}
				})
		};
		const form = new ExportForm('robots', routes);
		form.setProfile('ultralytics_yolo_detect_v1', [robot]);
		await form.refresh();
		expect(form.blockedBy).toBe('blockers');
		expect(await form.submit()).toBeNull();
	});
});

/**
 * The admin sections' server for the workbench scenario: in-place conversion
 * with live counts, a stale revision on demand and a job that advances with
 * every read. Everything is synthetic.
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import type {
	ConversionPreview,
	ConvertTask,
	ErrorEnvelope,
	JobResource,
	StartConversion
} from '#lib/api/contract.js';
import { recorded } from './fixtures.js';

const api = (path: string) => `*/api${path}`;

export interface AdministrationControls {
	/** The next start finds the boxes changed: `same` keeps the counts, `different` does not. */
	staleNext?: 'same' | 'different';
	/** Every accepted start. */
	started: StartConversion[];
}

export const administrationControls = (): AdministrationControls => ({ started: [] });

const stale: ErrorEnvelope = {
	...recorded.conflict,
	fieldErrors: [{ path: 'revision', code: 'staleRevision', params: {} }]
};

export function administrationHandlers(
	datasetId: string,
	controls: AdministrationControls
): HttpHandler[] {
	let revision = 1;
	let moved = 0;
	let job: JobResource | undefined;

	function preview(task: ConvertTask): ConversionPreview {
		const fresh = !!task.copyWorkflow;
		const blockers: ConversionPreview['blockers'] = [];
		if (task.sourceTask !== 'robot-boxes' && !fresh)
			blockers.push({ ineligible: 'Source and destination must use the same single class' });
		if (task.destinationTask === 'robot-pose' && !job)
			blockers.push({ ineligible: 'Destination already has annotation work' });
		return {
			images: 96,
			pending: (fresh ? 210 : 164) + moved,
			annotated: fresh ? 0 : 40,
			excluded: fresh ? 0 : 6,
			outstanding: (fresh ? 210 : 164) + moved,
			conflicts: fresh ? 0 : 2,
			blockers,
			revision: `conversion-${revision}`
		};
	}

	function advance() {
		if (!job || job.phase === 'finished') return;
		if (job.phase === 'cancelPending')
			job = { ...job, phase: 'finished', outcome: 'cancelled', cancelable: false };
		else if (job.phase === 'queued')
			job = { ...job, phase: 'publishing', progress: { processed: 38, total: 96 } };
	}

	return [
		http.post(api('/jobs/conversion/dry-run'), async ({ request }) =>
			HttpResponse.json(preview((await request.json()) as ConvertTask))
		),
		http.post(api('/jobs/conversion'), async ({ request }) => {
			const body = (await request.json()) as StartConversion;
			if (controls.staleNext) {
				if (controls.staleNext === 'different') moved += 4;
				controls.staleNext = undefined;
				revision += 1;
			}
			if (body.revision !== `conversion-${revision}`)
				return HttpResponse.json(stale, { status: 409 });
			controls.started.push(body);
			const { revision: _, ...counts } = preview(body.task);
			void _;
			job = {
				id: `conversion-job-${controls.started.length}`,
				kind: 'conversion',
				dataset: datasetId,
				creator: 'scenario-admin',
				phase: 'queued',
				outcome: null,
				cancelable: true,
				diagnosticsLink: '',
				payload: { conversion: { ...counts, blockers: [] } },
				progress: { processed: 0, total: 96 }
			};
			return HttpResponse.json(job);
		}),
		http.get(api('/jobs'), ({ request }) => {
			const kind = new URL(request.url).searchParams.get('kind');
			advance();
			return HttpResponse.json(job && (!kind || kind === 'conversion') ? [job] : []);
		}),
		http.post(api('/jobs/:id/cancel'), () => {
			if (!job) return new HttpResponse(null, { status: 404 });
			job = { ...job, phase: 'cancelPending', cancelable: false };
			return HttpResponse.json(job);
		})
	];
}

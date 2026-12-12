/**
 * The admin sections' server for the workbench scenario: in-place conversion
 * with live counts, a stale revision on demand and a job that advances with
 * every read. Everything is synthetic.
 */
import { http, HttpResponse, type HttpHandler } from 'msw';
import type {
	Configuration,
	ConversionPreview,
	ConvertTask,
	ErrorEnvelope,
	JobResource,
	QueueDiagnostics,
	StartConversion
} from '#lib/api/contract.js';
import { recorded } from './fixtures.js';
import { workbenchSchema } from './workbench.js';

const api = (path: string) => `*/api${path}`;

export interface AdministrationControls {
	/** The next start finds the boxes changed: `same` keeps the counts, `different` does not. */
	staleNext?: 'same' | 'different';
	/** The next start gets no answer, `sent` after it took effect. */
	loseNext?: 'unsent' | 'sent';
	/** Every accepted start. */
	started: StartConversion[];
	/** Someone else saves the dataset's settings before the next save arrives. */
	otherAdminSaves?: (configuration: Configuration) => void;
	/** Every accepted save. */
	saved: Configuration[];
	/** Conversion and scan jobs, advanced by every read of the jobs list. */
	jobs: () => JobResource[];
	scans: JobResource[];
	/** The files of every upload request. */
	uploaded: string[][];
}

export const administrationControls = (): AdministrationControls => ({
	started: [],
	saved: [],
	jobs: () => [],
	scans: [],
	uploaded: []
});

const stale: ErrorEnvelope = {
	...recorded.conflict,
	fieldErrors: [{ path: 'revision', code: 'staleRevision', params: {} }]
};

const people = [
	['scenario-admin', 'Ada Admin', null],
	['kim', 'Kim Lee', 'kimlee'],
	['rafael', 'Rafael Sousa', 'rsousa'],
	['mira', 'Mira Holm', null]
] as const;

/** The configuration behind `workbenchSchema`. */
function configuration(): Configuration {
	return {
		expectedRevision: 'configuration-1',
		name: workbenchSchema.name,
		imageRoots: ['images'],
		labelClasses: structuredClone(workbenchSchema.labelClasses),
		tasks: workbenchSchema.tasks.map(({ review, ...task }) => ({
			manualBoxGuideMigration: null,
			...structuredClone(task),
			reviewWorkflow: review.workflow
		})) as unknown as Configuration['tasks'],
		members: {
			'scenario-admin': ['data_admin', 'annotator', 'reviewer'],
			kim: ['annotator'],
			rafael: ['reviewer']
		},
		preloadQueueSize: 2,
		historyDepth: 5,
		maxPendingOverviews: null,
		switchDwell: 8,
		boundingBoxVisibility: { iouThreshold: 0.9 },
		prelabelConfigs: []
	};
}

const rejectedColor = (path: string): ErrorEnvelope => ({
	code: 'validation',
	message: 'Invalid configuration',
	requestId: 'scenario-color',
	fieldErrors: [{ path, code: 'classColor.grassHue', params: { nearest: '#0dcaa9' } }]
});

/** One detection model, `robots.onnx`; every other name is missing. */
const inspection = {
	modelDigest: 'b3:robots',
	inputSize: 640,
	problem: null,
	outputs: [
		{
			tensor: { name: 'output0', dataType: 'float32', shape: [1, 6, 8400] },
			profile: { classCount: 2, classNames: ['robot', 'goal post'], keypointCount: 0 },
			problem: null
		}
	]
};

function configurationHandlers(datasetId: string, controls: AdministrationControls): HttpHandler[] {
	let current = configuration();
	let saves = 1;
	const next = () => `configuration-${(saves += 1)}`;
	const at = (path: string) => api(`/datasets/${datasetId}${path}`);
	return [
		http.get(at('/configuration'), () => HttpResponse.json(current)),
		http.get(at('/queue-diagnostics'), () => {
			const configuredReviewers = Object.values(current.members).filter((roles) =>
				roles.includes('reviewer')
			).length;
			const enabled = current.tasks.filter((task) => task.enabled);
			const approvalWorkflows = enabled.filter((task) => task.reviewWorkflow === 'approval').length;
			const lastReviewImages = approvalWorkflows ? 6 : 0;
			return HttpResponse.json({
				status: 'ready',
				sample: {
					sampledAt: '2026-01-01T12:00:00Z',
					configuredReviewers,
					approvalWorkflows,
					enabledWorkflows: enabled.length,
					indexedImages: 96,
					completeImages: 31,
					reviewOnlyImages: approvalWorkflows ? 9 : 0,
					oneWorkflowRemaining: 28,
					repairImages: 0,
					outsideFullCoverage: 6,
					unknownImages: 0,
					lastReviewImages,
					noIndependentReviewerImages:
						configuredReviewers < 2 ? lastReviewImages : Math.min(lastReviewImages, 2),
					unassessedReviewImages: 0,
					timedCompletions: 24,
					meanCompletionSeconds: 4230,
					medianAssignmentToCompletionSeconds: 2760,
					awaitingReviewImages: approvalWorkflows ? 17 : 0,
					reviewCapacityBlockedImages: approvalWorkflows ? (configuredReviewers < 2 ? 17 : 4) : 0,
					awaitingOverviewImages: 13,
					oldestEligibleSeconds: 12420,
					observedCompletions: 9,
					meanAfterSwitchSeconds: 38,
					completedTodayUtc: 4,
					oldestReviewSeconds: approvalWorkflows ? 3810 : null,
					oldestOverviewSeconds: 240,
					observedDisplays: 200,
					observedSwitches: 3,
					observedActiveMillis: 7200000,
					suggestionsFollowed: 7,
					suggestionsDeclined: 3,
					displacedReservations: 4
				}
			} satisfies QueueDiagnostics);
		}),
		http.put(at('/configuration'), async ({ request }) => {
			const body = (await request.json()) as Configuration;
			if (controls.otherAdminSaves) {
				current = structuredClone(current);
				controls.otherAdminSaves(current);
				current.expectedRevision = next();
				controls.otherAdminSaves = undefined;
			}
			if (body.expectedRevision !== current.expectedRevision)
				return HttpResponse.json(recorded.conflict, { status: 409 });
			const green = body.labelClasses.findIndex((entry) => entry.color === '#00ff00');
			if (green >= 0)
				return HttpResponse.json(rejectedColor(`labelClasses[${green}].color`), { status: 400 });
			current = { ...body, expectedRevision: next() };
			controls.saved.push(current);
			return HttpResponse.json(current);
		}),
		http.get(at('/users'), () =>
			HttpResponse.json(
				people.map(([userId, displayName, githubLogin]) => ({
					account: { userId, displayName, githubLogin },
					roles: current.members[userId] ?? []
				}))
			)
		),
		http.post(at('/prelabel-model-check'), async ({ request }) => {
			const { location } = (await request.json()) as { location: string };
			return location === 'robots.onnx'
				? HttpResponse.json(inspection)
				: HttpResponse.json(recorded.errorEnvelope, { status: 404 });
		}),
		http.post(at('/uploads'), async ({ request }) => {
			const files = (await request.formData()).getAll('files') as File[];
			controls.uploaded.push(files.map((file) => file.name));
			return HttpResponse.json({});
		}),
		http.post(api('/jobs/ingest'), () => {
			const scan = {
				id: 'ingest-job',
				kind: 'ingest',
				dataset: datasetId,
				creator: 'scenario-admin',
				phase: 'finished',
				outcome: 'completed',
				cancelable: false,
				diagnosticsLink: '',
				payload: {
					ingest: { newImages: 2, duplicateFiles: 1, detachedImages: 0, unreadable: 0 }
				},
				progress: { processed: 3, total: 3 }
			} as unknown as JobResource;
			controls.scans = [scan];
			return HttpResponse.json(scan);
		}),
		// The second example is missing on purpose.
		http.get(at('/tasks/:taskId/tutorial-images/:index'), ({ params }) =>
			params.index === '0'
				? new HttpResponse(
						'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240"><path fill="#4b5563" d="M0 0h400v240H0z"/><path fill="#d1d5db" d="M150 50h100v150H150z"/><path fill="none" stroke="#ff5fd2" stroke-width="4" d="M146 46h108v158H146z"/></svg>',
						{ headers: { 'content-type': 'image/svg+xml' } }
					)
				: new HttpResponse(null, { status: 404 })
		)
	];
}

export function administrationHandlers(
	datasetId: string,
	controls: AdministrationControls
): HttpHandler[] {
	let revision = 1;
	let moved = 0;
	let job: JobResource | undefined;
	/** By operation: a repeated start is answered with the conversion it began. */
	const jobs = new Map<string, JobResource>();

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

	controls.jobs = () => {
		advance();
		return [...(job ? [job] : []), ...controls.scans];
	};
	return [
		http.get(api(`/datasets/${datasetId}`), () => HttpResponse.json(workbenchSchema)),
		...configurationHandlers(datasetId, controls),
		http.post(api('/jobs/conversion/dry-run'), async ({ request }) =>
			HttpResponse.json(preview((await request.json()) as ConvertTask))
		),
		http.post(api('/jobs/conversion'), async ({ request }) => {
			const body = (await request.json()) as StartConversion;
			const lose = controls.loseNext;
			controls.loseNext = undefined;
			if (lose === 'unsent') return HttpResponse.error();
			const known = jobs.get(body.operationId);
			if (known) return HttpResponse.json(known.id === job?.id ? job : known);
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
			jobs.set(body.operationId, job);
			return lose ? HttpResponse.error() : HttpResponse.json(job);
		}),
		http.post(api('/jobs/:id/cancel'), ({ params }) => {
			if (!job || job.id !== params.id) return undefined;
			job = { ...job, phase: 'cancelPending', cancelable: false };
			return HttpResponse.json(job);
		})
	];
}

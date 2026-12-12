import { delay, http, HttpResponse, type HttpHandler } from 'msw';
import type {
	ExportDiagnostics,
	PredictionDryRun,
	PredictionWorkflow,
	ExportOptions,
	ExportPreview,
	JobResource,
	SnapshotCatalog,
	SubmitExport
} from '#lib/api/contract.js';
import { running } from '#lib/delivery/jobs.js';
import { imageId, statusOf, worldWorkflows, type WorldDataset } from './data-world.js';

/**
 * Synthetic exports and snapshots for the scenarios. Export previews follow
 * the same workflow status Inspect and Statistics show: an image is exported
 * when every chosen workflow is complete on it and its split is chosen. Jobs
 * advance on every read. Every value is invented.
 */

const api = (path: string) => `*/api${path}`;

export interface DeliveryOptions {
	/** Jobs of other mock servers, listed before this one's. */
	otherJobs?: () => JobResource[];
	datasets: WorldDataset[];
	creator: string;
	/** The first export meets a moved revision; the new preview has the same outcome. */
	staleOnce?: boolean;
	/** The first export meets a moved revision and one more image is unfinished. */
	changedOnce?: boolean;
	/** The archive would exceed the server's size limit. */
	overQuota?: boolean;
	/** The first generation meets a moved revision; the new estimate is the same. */
	predictionStaleOnce?: boolean;
}

type Omitted = Extract<ExportDiagnostics['rows'][number], { omitted: unknown }>['omitted'];

const splitOf = (index: number) => (index % 10 < 7 ? 'train' : index % 10 < 9 ? 'val' : 'test');

function envelope(status: number, code: string, fieldErrors: { path: string; code: string }[]) {
	const requestId = `scenario-delivery-${status}`;
	return HttpResponse.json(
		{
			code,
			message: 'Scenario rejection',
			requestId,
			fieldErrors: fieldErrors.map((entry) => ({ ...entry, params: {} }))
		},
		{ status, headers: { 'x-request-id': requestId } }
	);
}

function revisionOf(text: string): string {
	let hash = 0x811c9dc5;
	for (let index = 0; index < text.length; index += 1) {
		hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
	}
	return hash.toString(16).padStart(8, '0').repeat(8);
}

const later = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

interface Built {
	preview: ExportPreview;
	omitted: Omitted[];
}

export class DeliveryWorld {
	#jobs: JobResource[] = [];
	#omitted = new Map<string, Omitted[]>();
	#version = 0;
	#stale = 0;
	/** Images someone reopened since the first preview. */
	#reopened = 0;
	#next = 0;
	#snapshots = new Map<string, SnapshotCatalog['snapshots']>();
	#predictionVersion = 0;
	#predictionStale = 0;

	constructor(private readonly options: DeliveryOptions) {
		const robots = options.datasets.find((dataset) => dataset.datasetId === 'robots');
		if (robots) {
			const base = {
				kind: 'export' as const,
				creator: options.creator,
				dataset: robots.datasetId,
				cancelable: false,
				phase: 'finished' as const,
				recoverableAction: null,
				progress: { processed: 12, total: 12 }
			};
			this.#jobs.push(
				{
					...base,
					id: 'export-ready',
					outcome: 'completed',
					diagnosticsLink: 'datasets/robots/exports/export-ready/diagnostics',
					payload: { export: { expiresAt: later(3), images: 12, objects: 30, omitted: 84 } }
				},
				{
					...base,
					id: 'export-old',
					outcome: 'completed',
					diagnosticsLink: 'datasets/robots/exports/export-old/diagnostics',
					payload: {
						export: { expiresAt: '2026-01-02T00:00:00Z', images: 9, objects: 21, omitted: 87 }
					}
				}
			);
			this.#omitted.set(
				'export-ready',
				Array.from({ length: 84 }, (_, index) => ({
					imageId: imageId(index + 12),
					reason: index < 70 ? 'unfinished' : 'unselected_split'
				}))
			);
			this.#snapshots.set(robots.datasetId, [
				{
					snapshotId: 'snapshot-2026-11-02',
					createdAt: '2026-11-02T08:30:00Z',
					files: 212,
					totalBytes: '4718592'
				},
				{
					snapshotId: 'snapshot-2026-10-01',
					createdAt: '2026-10-01T17:05:00Z',
					files: 180,
					totalBytes: '3932160'
				}
			]);
		}
	}

	#build(dataset: WorldDataset, options: ExportOptions): Built {
		const tasks = new Set(options.classes.map((entry) => entry.taskId));
		const positions = worldWorkflows
			.map((workflow, position) => ({ workflow, position }))
			.filter((entry) => tasks.has(entry.workflow.taskId));
		const splits = options.splits ?? ['train', 'val', 'test'];
		const omitted: Omitted[] = [];
		let included = 0;
		let objects = 0;
		let empty = 0;
		let reopened = this.#reopened;
		for (let index = 0; index < dataset.images; index += 1) {
			const done = positions.every((entry) => statusOf(index, entry.position) === 'completed');
			if (!done || (done && reopened-- > 0)) {
				omitted.push({ imageId: imageId(index), reason: 'unfinished' });
				continue;
			}
			if (!splits.includes(splitOf(index))) {
				omitted.push({ imageId: imageId(index), reason: 'unselected_split' });
				continue;
			}
			included += 1;
			const count = options.classes.reduce(
				(sum, entry) => sum + (entry.classId === 'robot' ? (index % 3) + 1 : index % 2),
				0
			);
			objects += count;
			if (!count) empty += 1;
		}
		const omissionCounts: Record<string, number> = {};
		for (const row of omitted) omissionCounts[row.reason] = (omissionCounts[row.reason] ?? 0) + 1;
		const sourceBytes = included * 48_000;
		const blockers: ExportPreview['blockers'] = this.options.overQuota
			? [
					{
						reason: 'archiveQuota',
						target: 'archive',
						memberships: [],
						projectedBytes: String(sourceBytes + 2_000_000_000),
						limitBytes: '2000000000'
					}
				]
			: [];
		return {
			omitted,
			preview: {
				revision: revisionOf(JSON.stringify([dataset.datasetId, options, this.#version])),
				includedImages: included,
				omittedImages: omitted.length,
				blockingImages: 0,
				emptyImages: empty,
				objects,
				omissionCounts,
				omittedSamples: omitted.slice(0, 5),
				blockers,
				classes: options.classes.map((entry, index) => ({
					index,
					name: entry.classId === 'robot' ? 'Robot' : 'Ball',
					selection: entry,
					skeleton: null
				})),
				sourceBytes: String(sourceBytes)
			}
		};
	}

	#dataset(id: unknown) {
		return this.options.datasets.find((dataset) => dataset.datasetId === id);
	}

	/** Jobs move on every time someone looks. */
	#advance(job: JobResource): JobResource {
		if (job.phase === 'finished') return job;
		let next: JobResource;
		if (job.phase === 'cancelPending') {
			next = { ...job, phase: 'finished', outcome: 'cancelled', cancelable: false };
		} else {
			const total = job.progress.total ?? 1;
			const processed = Math.min(total, job.progress.processed + Math.max(1, Math.ceil(total / 3)));
			next = { ...job, phase: 'scanning', progress: { processed, total } };
			if (processed >= total && job.progress.processed >= total) {
				next = { ...next, phase: 'finished', outcome: 'completed', cancelable: false };
				if (job.kind === 'prelabel') {
					next.payload = {
						prelabel: { generated: total - 2, empty: 2, skipped: 0, failed: 0 }
					};
				}
				if (job.kind === 'snapshot' && job.dataset) {
					const rows = this.#snapshots.get(job.dataset) ?? [];
					const createdAt = new Date().toISOString();
					this.#snapshots.set(job.dataset, [
						{ snapshotId: `snapshot-${job.id}`, createdAt, files: 214, totalBytes: '4784128' },
						...rows
					]);
				}
			}
		}
		this.#jobs = this.#jobs.map((entry) => (entry.id === job.id ? next : entry));
		return next;
	}

	#predictionWorkflows(dataset: WorldDataset): PredictionWorkflow[] {
		return worldWorkflows.map((workflow) => ({
			workflowId: workflow.taskId,
			name: workflow.name,
			kind: workflow.type,
			configId: workflow.type === 'skeleton' ? 'pose-small' : 'boxes-small',
			runId: workflow.type === 'skeleton' ? null : `run-${dataset.datasetId}-1`,
			updatedAt: workflow.type === 'skeleton' ? null : '2026-11-30T10:00:00Z',
			preparation:
				workflow.type === 'skeleton'
					? { status: 'paused', scope: { workflowId: workflow.taskId, configId: 'pose-small' } }
					: { status: 'prepared' }
		}));
	}

	#estimate(dataset: WorldDataset, workflowIds: string[]): PredictionDryRun {
		const busy = this.#jobs.some(
			(job) => job.kind === 'prelabel' && job.dataset === dataset.datasetId && running(job)
		);
		const workflows = worldWorkflows
			.map((workflow, position) => ({ workflow, position }))
			.filter((entry) => workflowIds.includes(entry.workflow.taskId))
			.map(({ workflow, position }) => {
				let total = 0;
				for (let index = 0; index < dataset.images; index += 1) {
					if (statusOf(index, position) === 'pending') total += 1;
				}
				const paused = workflow.type === 'skeleton';
				return {
					workflowId: workflow.taskId,
					total,
					reusable: Math.floor(total / 4),
					blockers: [
						...(paused ? (['paused'] as const) : []),
						...(busy ? (['jobActive'] as const) : [])
					],
					pausedScope: paused ? { workflowId: workflow.taskId, configId: 'pose-small' } : null,
					runId: null
				};
			});
		return {
			revision: revisionOf(
				JSON.stringify([dataset.datasetId, workflowIds, this.#predictionVersion])
			),
			workflows
		};
	}

	handlers(): HttpHandler[] {
		return [
			http.post(api('/datasets/:datasetId/exports/dry-run'), async ({ params, request }) => {
				const dataset = this.#dataset(params.datasetId);
				if (!dataset) return envelope(404, 'notFound', []);
				const { options } = (await request.json()) as { options: ExportOptions };
				await delay(150);
				return HttpResponse.json(this.#build(dataset, options).preview);
			}),
			http.get(api('/datasets/:datasetId/predictions'), ({ params }) => {
				const dataset = this.#dataset(params.datasetId);
				return dataset
					? HttpResponse.json(this.#predictionWorkflows(dataset))
					: envelope(404, 'notFound', []);
			}),
			http.post(api('/datasets/:datasetId/predictions/dry-run'), async ({ params, request }) => {
				const dataset = this.#dataset(params.datasetId);
				if (!dataset) return envelope(404, 'notFound', []);
				const { workflowIds } = (await request.json()) as { workflowIds: string[] };
				await delay(120);
				return HttpResponse.json(this.#estimate(dataset, workflowIds));
			}),
			http.post(api('/datasets/:datasetId/predictions/generate'), async ({ params, request }) => {
				const dataset = this.#dataset(params.datasetId);
				if (!dataset) return envelope(404, 'notFound', []);
				const body = (await request.json()) as {
					revision: string;
					selection: { workflowIds: string[] };
				};
				await delay(120);
				if (this.options.predictionStaleOnce && this.#predictionStale === 0) {
					this.#predictionStale += 1;
					this.#predictionVersion += 1;
				}
				const estimate = this.#estimate(dataset, body.selection.workflowIds);
				if (estimate.revision !== body.revision) {
					return envelope(409, 'conflict', [{ path: 'revision', code: 'staleRevision' }]);
				}
				this.#next += 1;
				const total = estimate.workflows.reduce(
					(sum, entry) => sum + entry.total - entry.reusable,
					0
				);
				const job: JobResource = {
					id: `prelabel-${this.#next}`,
					kind: 'prelabel',
					creator: this.options.creator,
					dataset: dataset.datasetId,
					cancelable: true,
					phase: 'queued',
					outcome: null,
					recoverableAction: null,
					diagnosticsLink: '',
					progress: { processed: 0, total },
					payload: { prelabel: { generated: 0, empty: 0, skipped: 0, failed: 0 } }
				};
				this.#jobs.unshift(job);
				return HttpResponse.json(job);
			}),
			http.post(api('/jobs/export'), async ({ request }) => {
				const body = (await request.json()) as SubmitExport;
				const dataset = this.#dataset(body.datasetId);
				if (!dataset) return envelope(404, 'notFound', []);
				await delay(150);
				if ((this.options.staleOnce || this.options.changedOnce) && this.#stale === 0) {
					this.#stale += 1;
					this.#version += 1;
					if (this.options.changedOnce) this.#reopened += 1;
				}
				const built = this.#build(dataset, body.options);
				if (built.preview.revision !== body.revision) {
					return envelope(409, 'conflict', [{ path: 'revision', code: 'staleRevision' }]);
				}
				this.#next += 1;
				const id = `export-${this.#next}`;
				this.#omitted.set(id, built.omitted);
				const job: JobResource = {
					id,
					kind: 'export',
					creator: this.options.creator,
					dataset: dataset.datasetId,
					cancelable: true,
					phase: 'queued',
					outcome: null,
					recoverableAction: null,
					diagnosticsLink: `datasets/${dataset.datasetId}/exports/${id}/diagnostics`,
					progress: { processed: 0, total: built.preview.includedImages },
					payload: {
						export: {
							expiresAt: later(1),
							images: built.preview.includedImages,
							objects: built.preview.objects,
							omitted: built.preview.omittedImages
						}
					}
				};
				this.#jobs.unshift(job);
				return HttpResponse.json(job);
			}),
			http.post(api('/jobs/snapshot'), async ({ request }) => {
				const body = (await request.json()) as { datasetId: string; idempotencyKey: string };
				if (!this.#dataset(body.datasetId)) return envelope(404, 'notFound', []);
				const known = this.#jobs.find((job) => job.id === `snapshot-${body.idempotencyKey}`);
				if (known) return HttpResponse.json(known);
				const job: JobResource = {
					id: `snapshot-${body.idempotencyKey}`,
					kind: 'snapshot',
					creator: this.options.creator,
					dataset: body.datasetId,
					cancelable: false,
					phase: 'queued',
					outcome: null,
					recoverableAction: null,
					diagnosticsLink: '',
					progress: { processed: 0, total: 3 },
					payload: { snapshot: { snapshotId: `snapshot-${body.idempotencyKey}` } }
				};
				this.#jobs.unshift(job);
				return HttpResponse.json(job);
			}),
			http.get(api('/jobs'), ({ request }) => {
				const kind = new URL(request.url).searchParams.get('kind');
				const listed = [
					...(this.options.otherJobs?.() ?? []),
					...this.#jobs.map((job) => this.#advance(job))
				];
				return HttpResponse.json(listed.filter((job) => !kind || job.kind === kind));
			}),
			http.get(api('/jobs/:id'), ({ params }) => {
				const job = this.#jobs.find((entry) => entry.id === params.id);
				return job ? HttpResponse.json(this.#advance(job)) : undefined;
			}),
			http.post(api('/jobs/:id/cancel'), ({ params }) => {
				const job = this.#jobs.find((entry) => entry.id === params.id);
				if (!job) return undefined;
				const next: JobResource =
					job.phase === 'finished' ? job : { ...job, phase: 'cancelPending', cancelable: false };
				this.#jobs = this.#jobs.map((entry) => (entry.id === job.id ? next : entry));
				return HttpResponse.json(next, { status: 202 });
			}),
			http.get(api('/datasets/:datasetId/exports/:jobId/diagnostics'), ({ params, request }) => {
				const rows = this.#omitted.get(String(params.jobId));
				if (!rows) return envelope(404, 'notFound', []);
				const query = new URL(request.url).searchParams;
				const offset = Number(query.get('offset') ?? 0);
				const limit = Number(query.get('limit') ?? 50);
				const page = rows.slice(offset, offset + limit).map((omitted) => ({ omitted }));
				const answer: ExportDiagnostics = {
					rows: page,
					nextOffset: offset + limit < rows.length ? offset + limit : null
				};
				return HttpResponse.json(answer);
			}),
			http.get(api('/datasets/:datasetId/snapshots/:snapshotId/manifest'), ({ params }) => {
				const dataset = this.#dataset(params.datasetId);
				const row = this.#snapshots
					.get(String(params.datasetId))
					?.find((entry) => entry.snapshotId === params.snapshotId);
				if (!dataset || !row) return envelope(404, 'notFound', []);
				const named = ['labello.dataset.toml', 'images-index.json', 'notes/first round #1.json'];
				const files = Array.from({ length: row.files }, (_, index) => ({
					path: named[index] ?? `images/${imageId(index - named.length)}/events.jsonl`,
					byteSize: 2048 + index * 64,
					blake3: revisionOf(String(index))
				}));
				return HttpResponse.json({ snapshotId: row.snapshotId, files });
			}),
			http.get(api('/datasets/:datasetId/snapshots/catalog'), ({ params }) => {
				const dataset = this.#dataset(params.datasetId);
				if (!dataset) return envelope(404, 'notFound', []);
				const catalog: SnapshotCatalog = {
					label: dataset.name,
					included: ['datasetConfiguration', 'imageIndex', 'eventLogs', 'stateCaches'],
					omitted: ['images', 'authenticationState', 'userKeybindings', 'importExportControlState'],
					snapshots: this.#snapshots.get(dataset.datasetId) ?? []
				};
				return HttpResponse.json(catalog);
			})
		];
	}
}

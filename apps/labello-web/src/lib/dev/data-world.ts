import { delay, http, HttpResponse, type HttpHandler } from 'msw';
import type {
	Configuration,
	ErrorEnvelope,
	InspectionReturn,
	InspectionTile,
	TimelineRow
} from '#lib/api/contract.js';

/**
 * Synthetic dataset content for the feature screens' scenarios: images,
 * workflow status, history and configuration. Deterministic, so Playwright
 * and component tests can name what they expect. Every value is invented;
 * nothing here comes from a real dataset or account.
 */

const api = (path: string) => `*/api${path}`;

export interface WorldDataset {
	datasetId: string;
	name: string;
	images: number;
}

export interface WorldOptions {
	datasets: WorldDataset[];
	/** The first return to review finds the image changed by someone else. */
	staleFirstReturn?: boolean;
	/** The first return to review is saved, but its answer never arrives. */
	loseFirstReturn?: boolean;
	/** The image list changes after the first page: the next cursor is stale. */
	staleCursorOnce?: boolean;
}

export const worldWorkflows = [
	{ taskId: 'bounding_box:robot', name: 'Robot boxes', classId: 'robot', type: 'bounding_box' },
	{ taskId: 'bounding_box:ball', name: 'Ball boxes', classId: 'ball', type: 'bounding_box' },
	{ taskId: 'skeleton:robot', name: 'Robot pose', classId: 'robot', type: 'skeleton' }
] as const;

const classes = [
	{ classId: 'robot', name: 'Robot', color: '#ff9a2e', description: null },
	{ classId: 'ball', name: 'Ball', color: '#1cd1b1', description: null }
];

const statuses = [
	'completed',
	'completed',
	'submitted',
	'in_progress',
	'pending',
	'needs_correction'
];

export function imageId(index: number): string {
	return `img-${String(index + 1).padStart(4, '0')}`;
}
export function fileName(index: number): string {
	return `frame_${String(index + 1).padStart(4, '0')}.png`;
}

/** Workflow status of image `index`: most images are done, a spread is not. */
export function statusOf(index: number, workflow: number): string {
	if (index % 7 === 0) return 'completed';
	return statuses[(index + workflow * 3) % statuses.length] ?? 'pending';
}

function envelope(status: number, body: ErrorEnvelope) {
	return HttpResponse.json(body, { status, headers: { 'x-request-id': body.requestId } });
}

const notFound: ErrorEnvelope = {
	code: 'notFound',
	message: 'Not found',
	fieldErrors: [],
	requestId: 'scenario-not-found'
};

export function configurationFor(dataset: WorldDataset, adminUserId: string): Configuration {
	return {
		expectedRevision: `revision-${dataset.datasetId}`,
		name: dataset.name,
		imageRoots: ['images'],
		labelClasses: classes,
		tasks: worldWorkflows.map((workflow) => ({
			taskId: workflow.taskId,
			name: workflow.name,
			annotationType: workflow.type,
			classIds: [workflow.classId],
			enabled: true,
			instructions: { title: workflow.name, exampleImages: [], exampleText: '' },
			prelabelConfigIds: workflow.type === 'bounding_box' ? ['detector'] : [],
			reviewWorkflow: 'approval',
			skeleton:
				workflow.type === 'skeleton'
					? {
							allowAbsent: true,
							allowHidden: true,
							keypoints: [
								{ name: 'head', required: true },
								{ name: 'left_foot', required: false },
								{ name: 'right_foot', required: false }
							],
							edges: [
								{ from: 'head', to: 'left_foot' },
								{ from: 'head', to: 'right_foot' }
							]
						}
					: null,
			manualBoxGuideMigration: null
		})),
		members: { [adminUserId]: ['data_admin', 'annotator', 'reviewer'] },
		preloadQueueSize: 2,
		historyDepth: 5,
		maxPendingOverviews: '32',
		switchDwell: 8,
		boundingBoxVisibility: { iouThreshold: 0.9 },
		prelabelConfigs: []
	};
}

interface ImageState {
	sequence: number;
	statuses: string[];
	returns: number;
}

/** Shared synthetic content behind the scenario server. */
export class DataWorld {
	readonly options: WorldOptions;
	#images = new Map<string, ImageState>();
	#returns = 0;
	/** Return requests already applied, by request ID: an identical retry replays. */
	#applied = new Map<string, { body: string; sequence: number }>();
	#staleCursorServed = false;
	#progressChanged = false;

	constructor(options: WorldOptions) {
		this.options = options;
	}

	dataset(datasetId: string | readonly string[] | undefined): WorldDataset | undefined {
		return this.options.datasets.find((dataset) => dataset.datasetId === datasetId);
	}

	state(dataset: WorldDataset, index: number): ImageState {
		const key = `${dataset.datasetId}/${index}`;
		let state = this.#images.get(key);
		if (!state) {
			state = {
				sequence: 4 + (index % 9),
				statuses: worldWorkflows.map((_, workflow) => statusOf(index, workflow)),
				returns: 0
			};
			this.#images.set(key, state);
		}
		return state;
	}

	indexOf(dataset: WorldDataset, id: string): number {
		const match = /^img-(\d{4})$/.exec(id);
		if (!match) return -1;
		const index = Number(match[1]) - 1;
		return index >= 0 && index < dataset.images ? index : -1;
	}

	#matches(dataset: WorldDataset, index: number, query: URLSearchParams): boolean {
		const search = (query.get('search') ?? '').toLowerCase();
		if (
			search &&
			!`${fileName(index)} ${imageId(index)} images/${fileName(index)}`.includes(search)
		)
			return false;
		const workflow = query.get('workflow');
		const status = query.get('status');
		const position = worldWorkflows.findIndex((entry) => entry.taskId === workflow);
		const state = this.state(dataset, index);
		if (workflow && position < 0) return false;
		if (status) {
			const values = position >= 0 ? [state.statuses[position]] : state.statuses;
			if (status === 'completed' && position < 0) return values.every((value) => value === status);
			if (!values.includes(status)) return false;
		}
		const actor = query.get('actor');
		if (actor && actor !== 'scenario-annotator') return false;
		return true;
	}

	handlers(adminUserId = 'scenario-admin'): HttpHandler[] {
		return [
			http.get(api('/datasets/:datasetId/configuration'), ({ params }) => {
				const dataset = this.dataset(params.datasetId);
				if (!dataset) return envelope(404, notFound);
				return HttpResponse.json(configurationFor(dataset, adminUserId));
			}),
			http.get(api('/datasets/:datasetId/inspect'), async ({ params, request }) => {
				const dataset = this.dataset(params.datasetId);
				if (!dataset) return envelope(404, notFound);
				const query = new URL(request.url).searchParams;
				const limit = Math.min(100, Math.max(1, Number(query.get('limit') ?? 50)));
				const key = JSON.stringify(
					[
						'search',
						'workflow',
						'status',
						'class',
						'actor',
						'action',
						'from',
						'until',
						'sort',
						'descending'
					].map((name) => query.get(name) ?? '')
				);
				let indexes = Array.from({ length: dataset.images }, (_, index) => index).filter((index) =>
					this.#matches(dataset, index, query)
				);
				const sort = query.get('sort') ?? 'path';
				if (sort === 'status')
					indexes = indexes.toSorted(
						(a, b) =>
							(this.state(dataset, a).statuses[0] ?? '').localeCompare(
								this.state(dataset, b).statuses[0] ?? ''
							) || a - b
					);
				if (sort === 'lastChange') indexes.sort((a, b) => lastChange(a) - lastChange(b));
				if (query.get('descending') === 'true') indexes.reverse();
				let offset = Number(query.get('offset') ?? 0);
				const groups: { start: number; label: string }[] = [];
				if (query.has('navigator') && sort === 'lastChange')
					indexes.forEach((index, start) => {
						const label = new Date(lastChange(index)).toISOString().slice(0, 10);
						if (groups.at(-1)?.label !== label) groups.push({ start, label });
					});
				const position = indexes.findIndex((index) => imageId(index) === query.get('locate'));
				const cursor = query.get('cursor');
				if (cursor) {
					const [cursorKey, cursorOffset] = JSON.parse(atob(cursor)) as [string, number];
					const stale =
						cursorKey !== key || (this.options.staleCursorOnce && !this.#staleCursorServed);
					if (stale) {
						this.#staleCursorServed = true;
						return envelope(409, {
							code: 'staleInspectionCursor',
							message: 'The inspection cursor is stale',
							fieldErrors: [],
							requestId: 'scenario-stale-cursor'
						});
					}
					offset = cursorOffset;
				}
				await delay(60);
				const page = indexes.slice(offset, offset + limit);
				const items: InspectionTile[] = page.map((index) => ({
					imageId: imageId(index),
					fileName: fileName(index),
					// Mirror the committed robot box and pose from the detail route.
					preview:
						query.get('previews') === 'true' && dataset.datasetId === 'robots'
							? {
									count: 2,
									marks: [
										{ kind: 'box', classId: 'robot', bounds: [0.2, 0.25, 0.38, 0.42] },
										{
											kind: 'pose',
											classId: 'robot',
											points: [
												[0.38, 0.3, true],
												[0.45, 0.6, false]
											],
											edges: [[0, 1]]
										}
									]
								}
							: undefined,
					...(dataset.datasetId === 'robots'
						? {
								admin: {
									width: 1600,
									height: 1200,
									bytes: String(180000 + index * 731),
									canonicalPath: 'images/day2/' + fileName(index),
									completedWorkflows: this.state(dataset, index).statuses.filter(
										(status) => status === 'completed'
									).length
								}
							}
						: {})
				}));
				const next = offset + limit < indexes.length ? offset + limit : undefined;
				return HttpResponse.json({
					generation: 'generation-1',
					navigator: query.has('navigator')
						? { seek: 'scenario', position: position < 0 ? null : position, groups }
						: undefined,
					workflowNames: Object.fromEntries(
						worldWorkflows.map((workflow) => [workflow.taskId, workflow.name])
					),
					total: String(indexes.length),
					items,
					nextCursor: next === undefined ? null : btoa(JSON.stringify([key, next]))
				});
			}),
			http.get(api('/datasets/:datasetId/inspect/:imageId/annotations'), ({ params }) => {
				const ds = this.dataset(params.datasetId);
				if (!ds || this.indexOf(ds, String(params.imageId)) < 0) return envelope(404, notFound);
				const state = this.state(ds, this.indexOf(ds, String(params.imageId)));
				return HttpResponse.json({
					revision: 'geometry-1',
					sequence: String(state.sequence),
					workflowStatus: Object.fromEntries(
						worldWorkflows.map((w, i) => [w.taskId, state.statuses[i]])
					),
					items: [
						{
							annotationId: 'box-1',
							objectGroupId: 'robot-1',
							classId: 'robot',
							workflowId: worldWorkflows[0].taskId,
							geometry: {
								type: 'bounding_box',
								geometry: { x: 0.2, y: 0.25, width: 0.38, height: 0.42 }
							}
						},
						{
							annotationId: 'pose-1',
							classId: 'robot',
							objectGroupId: 'robot-1',
							workflowId: worldWorkflows[2].taskId,
							edges: [{ from: 'head', to: 'foot' }],
							geometry: {
								type: 'skeleton',
								geometry: {
									keypoints: [
										{ name: 'head', state: 'visible', point: { x: 0.38, y: 0.3 } },
										{ name: 'foot', state: 'hidden', point: { x: 0.45, y: 0.6 } }
									]
								}
							}
						}
					]
				});
			}),
			http.get(api('/datasets/:datasetId/progress/images'), ({ params, request }) => {
				const ds = this.dataset(params.datasetId);
				if (!ds) return envelope(404, notFound);
				const query = new URL(request.url).searchParams;
				if (
					this.options.staleFirstReturn &&
					query.has('after') &&
					query.get('revision') !== 'sample-2'
				) {
					this.#progressChanged = true;
					return envelope(409, {
						code: 'staleInspectionCursor',
						message: 'Image set changed',
						fieldErrors: [],
						requestId: 'scenario-progress'
					});
				}
				const start = query.has('after') ? this.indexOf(ds, query.get('after')!) + 1 : 0;
				const items = Array.from({ length: Math.min(50, ds.images - start) }, (_, offset) => {
					const i = start + offset,
						open = this.state(ds, i).statuses.filter((s) => s !== 'completed'),
						outside = i % 40 === 39;
					return {
						imageId: imageId(i),
						remaining: outside ? null : open.length,
						reviewOnly: !outside && !!open.length && open.every((s) => s === 'submitted'),
						outsideFullCoverage: outside,
						needsRepair: false,
						unknown: false
					};
				});
				return HttpResponse.json({
					status: 'ready',
					items,
					revision: this.#progressChanged ? 'sample-2' : 'sample-1',
					nextAfter: start + items.length < ds.images ? items.at(-1)?.imageId : null
				});
			}),
			http.get(
				api('/datasets/:datasetId/inspect/:imageId/timeline'),
				async ({ params, request }) => {
					const dataset = this.dataset(params.datasetId);
					const index = dataset ? this.indexOf(dataset, String(params.imageId)) : -1;
					if (!dataset || index < 0) return envelope(404, notFound);
					const query = new URL(request.url).searchParams;
					const state = this.state(dataset, index);
					const pinned = Number(query.get('pinnedSequence') ?? state.sequence);
					const before = Number(query.get('before') ?? pinned + 1);
					const limit = Number(query.get('limit') ?? 25);
					const items: TimelineRow[] = [];
					for (
						let sequence = Math.min(pinned, before - 1);
						sequence >= 1 && items.length < limit;
						sequence -= 1
					) {
						items.push(timelineRow(index, sequence, state));
					}
					const last = items.at(-1);
					await delay(40);
					return HttpResponse.json({
						items,
						pinnedSequence: String(pinned),
						nextBefore: last && Number(last.sequence) > 1 ? last.sequence : null
					});
				}
			),
			http.get(api('/datasets/:datasetId/inspect/:imageId/metadata'), ({ params }) => {
				const dataset = this.dataset(params.datasetId);
				const index = dataset ? this.indexOf(dataset, String(params.imageId)) : -1;
				if (!dataset || index < 0) return envelope(404, notFound);
				const state = this.state(dataset, index);
				return HttpResponse.json({
					width: 1600,
					height: 1200,
					bytes: String(180_000 + index * 731),
					canonicalPath: `images/day2/${fileName(index)}`,
					knownPaths: [`images/day2/${fileName(index)}`],
					duplicatePaths: index % 11 === 0 ? [`images/copies/${fileName(index)}`] : [],
					workflowStatus: Object.fromEntries(
						worldWorkflows.map((workflow, position) => [workflow.taskId, state.statuses[position]])
					)
				});
			}),
			http.post(
				api('/datasets/:datasetId/inspect/:imageId/return'),
				async ({ params, request }) => {
					const dataset = this.dataset(params.datasetId);
					const index = dataset ? this.indexOf(dataset, String(params.imageId)) : -1;
					if (!dataset || index < 0) return envelope(404, notFound);
					const body = (await request.json()) as InspectionReturn;
					const state = this.state(dataset, index);
					const replay = this.#applied.get(`${dataset.datasetId}/${index}/${body.requestId}`);
					if (replay) {
						return replay.body === JSON.stringify(body)
							? HttpResponse.json({ sequence: String(state.sequence) })
							: envelope(409, {
									code: 'conflict',
									message: 'Request conflicts with current state',
									fieldErrors: [],
									requestId: 'scenario-request-reuse'
								});
					}
					this.#returns += 1;
					if (this.options.staleFirstReturn && this.#returns === 1) {
						// Someone else reviewed another workflow meanwhile.
						state.sequence += 1;
						const other = state.statuses.findIndex((status) => status !== 'completed');
						if (other >= 0) state.statuses[other] = 'completed';
					}
					if (body.expectedSequence !== String(state.sequence)) {
						return envelope(409, {
							code: 'staleInspectionSequence',
							message: 'The image changed',
							fieldErrors: [],
							requestId: 'scenario-stale-sequence'
						});
					}
					for (const taskId of body.taskIds) {
						const position = worldWorkflows.findIndex((workflow) => workflow.taskId === taskId);
						if (position < 0 || state.statuses[position] !== 'completed')
							return envelope(409, {
								code: 'conflict',
								message: 'Request conflicts with current state',
								fieldErrors: [],
								requestId: 'scenario-ineligible'
							});
						state.statuses[position] = 'submitted';
					}
					state.sequence += 1;
					state.returns += 1;
					this.#applied.set(`${dataset.datasetId}/${index}/${body.requestId}`, {
						body: JSON.stringify(body),
						sequence: state.sequence
					});
					if (this.options.loseFirstReturn && state.returns === 1) return HttpResponse.error();
					return HttpResponse.json({ sequence: String(state.sequence) });
				}
			)
		];
	}
}

// Synthetic images are one minute apart, newest first.
const lastChange = (index: number) => Date.UTC(2026, 10, 3, 18) - index * 60_000;

function timelineRow(index: number, sequence: number, state: ImageState): TimelineRow {
	const workflow = worldWorkflows[sequence % worldWorkflows.length]!;
	const kinds = ['image_imported', 'assignment_created', 'task_submitted', 'review_recorded'];
	const action =
		sequence === 1 ? 'image_imported' : (kinds[sequence % kinds.length] ?? 'task_submitted');
	const returned = sequence > state.sequence - state.returns;
	return {
		sequence: String(sequence),
		timestamp: new Date(lastChange(index) - (state.sequence - sequence) * 3_600_000).toISOString(),
		actor: sequence % 2 ? 'scenario-annotator' : 'scenario-reviewer',
		action: returned ? 'return_to_review' : action,
		workflows: sequence === 1 ? [] : [workflow.taskId],
		decision: action === 'review_recorded' && !returned ? 'approved' : null,
		reason: returned ? 'Left foot placed on the shadow.' : null,
		exclusionCategory: null,
		reviews: []
	};
}

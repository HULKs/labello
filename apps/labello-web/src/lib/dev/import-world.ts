import { delay, http, HttpResponse, type HttpHandler, type HttpResponseResolver } from 'msw';
import type {
	DraftDiagnostic,
	ErrorEnvelope,
	ImportDetection,
	ImportDraft,
	ImportEdit,
	ImportFileRegistration,
	JobResource,
	SchemaPreview
} from '#lib/api/contract.js';
import { recordedImportDraft } from '#lib/api/contract.js';
import { slugify } from '#lib/import/folder.js';
import { worldWorkflows, type WorldDataset } from './data-world.js';

/**
 * A synthetic import and schema-copy server for the scenarios: it accepts
 * uploads, detects YOLO and COCO folders by their descriptor files, answers
 * dry runs with revisions, findings and an accepted hash, and publishes.
 * Revisions follow docs/api.md: a dry run or commit on an older revision is
 * a 409 conflict. Every value is invented.
 */

const api = (path: string) => `*/api${path}`;
const storeKey = 'labello.dev.importWorld';

export interface ImportOptions {
	datasets: WorldDataset[];
	creator: string;
	/** The first dry run after the first one meets a revision moved on by another tab. */
	conflictOnce?: boolean;
	/** The first commit meets a moved revision; the re-check gives the same outcome. */
	staleCommitOnce?: boolean;
	/** The first commit meets a moved revision, and the re-check gives a different one. */
	changedOnCommit?: boolean;
	/** The first schema copy meets a source revision that moved without changing the schema. */
	staleCopyOnce?: boolean;
	/** Chunks are answered without moving the offset. */
	stallUpload?: boolean;
	/** Milliseconds each chunk takes, so the upload can be watched. */
	chunkDelayMs?: number;
}

function envelope(status: number, body: Omit<ErrorEnvelope, 'requestId'>) {
	const requestId = `scenario-import-${status}`;
	return HttpResponse.json(
		{ ...body, requestId },
		{ status, headers: { 'x-request-id': requestId } }
	);
}

const conflict = () =>
	envelope(409, { code: 'conflict', message: 'The import changed', fieldErrors: [] });
const notFound = () => envelope(404, { code: 'notFound', message: 'Not found', fieldErrors: [] });

interface Upload {
	clientFileId: string;
	fileId: string;
	relativePath: string;
	byteSize: number;
	accepted: number;
	complete: boolean;
	blake3?: string | null;
}

interface Job {
	resource: JobResource;
	folderName: string;
	name: string;
	datasetId: string;
	files: Upload[];
	draft: ImportDraft | null;
	revision: number;
	commits: number;
}

const sourceClasses = [
	{ key: '0', name: 'robot', color: '#2f6fde', objects: 18 },
	{ key: '1', name: 'ball', color: '#e0662f', objects: 9 }
];

function taskFor(row: ImportDraft['mappings']['categoryMappings'][number]) {
	const task = (recordedImportDraft.draft as ImportDraft).mappings.taskMappings[0]!;
	return {
		...task,
		sourceCategoryKey: row.sourceCategoryKey,
		task: {
			...task.task,
			taskId: `bounding_box:${row.classId}`,
			name: `${row.className} boxes`,
			classIds: [row.classId]
		}
	};
}

function hashOf(text: string): string {
	let hash = 0x811c9dc5;
	for (let index = 0; index < text.length; index += 1) {
		hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
	}
	return `sha-${hash.toString(16).padStart(8, '0')}`;
}

function titleOf(name: string): string {
	const words = name.replace(/[_-]+/g, ' ').trim();
	return words ? words[0]!.toUpperCase() + words.slice(1) : 'Imported';
}

export class ImportWorld {
	#jobs = new Map<string, Job>();
	#next = 0;
	#copies = 0;
	#conflicts = 0;
	#staleCommits = 0;
	/** Something outside the import changed: every later check counts one image fewer. */
	#shrunk = false;
	#sourceRevisions = new Map<string, number>();

	constructor(private readonly options: ImportOptions) {
		this.#load();
	}

	// Jobs outlive a reload within the tab, as the server's do.
	#load() {
		try {
			const saved = sessionStorage.getItem(storeKey);
			if (!saved) return;
			const state = JSON.parse(saved) as { next: number; jobs: [string, Job][] };
			this.#next = state.next;
			this.#jobs = new Map(state.jobs);
		} catch {
			// No storage outside the browser: the world starts empty.
		}
	}

	#save() {
		try {
			sessionStorage.setItem(
				storeKey,
				JSON.stringify({ next: this.#next, jobs: [...this.#jobs.entries()] })
			);
		} catch {
			// As above.
		}
	}

	#persist(resolver: HttpResponseResolver): HttpResponseResolver {
		return async (info) => {
			const answer = await resolver(info);
			this.#save();
			return answer;
		};
	}

	#taken(id: string): boolean {
		return (
			this.options.datasets.some((dataset) => dataset.datasetId === id) ||
			[...this.#jobs.values()].some((job) => job.resource.dataset === id)
		);
	}

	#detect(job: Job): ImportDetection {
		const paths = job.files.map((file) => file.relativePath);
		const descriptors: ImportDetection['descriptors'] = [];
		for (const yaml of job.files.filter((file) => /\.ya?ml$/i.test(file.relativePath))) {
			const splits = ['train', 'val', 'test'].filter((split) =>
				paths.some((path) => path.startsWith(`images/${split}/`))
			);
			const pose = paths.some((path) => path.includes('pose'));
			descriptors.push({
				fileId: yaml.fileId,
				profile: pose ? 'ultralytics_yolo_pose_v1' : 'ultralytics_yolo_detect_v1',
				splits: splits.length ? splits : ['train']
			});
		}
		for (const file of job.files.filter((entry) => entry.relativePath.endsWith('.json'))) {
			const split = /val/.test(file.relativePath) ? 'val' : 'train';
			descriptors.push({ fileId: file.fileId, profile: 'coco_instances_gt_v1', splits: [split] });
		}
		const name = job.name === job.folderName ? titleOf(job.folderName) : job.name;
		return {
			descriptors,
			suggestedName: name,
			suggestedDatasetId: name
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, '-')
				.replace(/^-|-$/g, '')
		};
	}

	#draft(job: Job, edit: ImportEdit): ImportDraft {
		const base = recordedImportDraft.draft as ImportDraft;
		const mappings = edit.mappings?.categoryMappings.length
			? edit.mappings.categoryMappings
			: sourceClasses.map((entry) => ({
					classId: entry.name,
					className: titleOf(entry.name),
					color: entry.color,
					selected: true,
					sourceCategoryId: entry.key,
					sourceCategoryKey: entry.key
				}));
		const compatibility = {
			...base.mappings.compatibility,
			...edit.mappings?.compatibility,
			...edit.compatibility
		};
		const acknowledged = (edit.mappings?.acknowledgements ?? []).some(
			(entry) => entry.diagnosticCode === 'yolo_label_missing' && entry.acknowledged
		);
		const policy = compatibility.yoloMissingLabels ?? 'block';
		const yolo = (edit.profile ?? '').startsWith('ultralytics_yolo');
		const diagnostics: DraftDiagnostic[] = yolo
			? [
					{
						acknowledged,
						blocking: policy === 'block' || !acknowledged,
						consequence: 'images have no matching label file',
						count: 2,
						id: 'yolo_label_missing',
						option: {
							field: 'yoloMissingLabels',
							choices: ['block', 'incomplete', 'missing_is_background']
						},
						requiresAcknowledgement: true
					}
				]
			: [];
		const selected = mappings.filter((row) => row.selected);
		const objects = selected.reduce(
			(sum, row) =>
				sum + (sourceClasses.find((entry) => entry.key === row.sourceCategoryKey)?.objects ?? 0),
			0
		);
		const images = 12 - (yolo && policy === 'incomplete' ? 2 : 0) - (this.#shrunk ? 1 : 0);
		job.revision += 1;
		const blocking = diagnostics.some((entry) => entry.blocking);
		const draft: ImportDraft = {
			...base,
			acceptedHash: null,
			attestations: edit.attestations,
			authority: edit.authority,
			classAuthority: edit.classAuthority ?? {},
			datasetId: edit.datasetId ?? '',
			name: edit.name ?? '',
			profile: edit.profile ?? 'unknown',
			revision: `revision-${job.revision}`,
			source: edit.source,
			diagnostics,
			mappings: {
				...base.mappings,
				acknowledgements: edit.mappings?.acknowledgements ?? [],
				categoryMappings: mappings,
				compatibility,
				geometryMappings:
					edit.mappings?.geometryMappings ??
					mappings.map((row) => ({
						...base.mappings.geometryMappings[0]!,
						sourceCategoryKey: row.sourceCategoryKey
					})),
				skeletonMappings: edit.mappings?.skeletonMappings ?? [],
				taskMappings: edit.mappings?.taskMappings ?? mappings.map(taskFor)
			},
			transformations: Object.fromEntries(
				sourceClasses.map((entry) => [entry.key, base.transformations['0']!])
			),
			summary: {
				images,
				objects,
				annotations: objects,
				tasks: selected.length,
				skipped: 0,
				clipped: objects ? 1 : 0
			}
		};
		if (!blocking) {
			const { revision: _revision, ...content } = draft;
			draft.acceptedHash = hashOf(JSON.stringify(content));
		}
		return draft;
	}

	#job(id: string | readonly string[] | undefined): Job | undefined {
		return typeof id === 'string' ? this.#jobs.get(id) : undefined;
	}

	#sourceRevision(id: string): string {
		return `source-${this.#sourceRevisions.get(id) ?? 1}`;
	}

	handlers(): HttpHandler[] {
		const { options } = this;
		return [
			http.get(api('/jobs/import/capabilities'), () =>
				HttpResponse.json({
					available: true,
					uploadChunkBytes: '8388608',
					serverRoots: [{ rootId: 'training', displayName: 'Training frames' }]
				})
			),
			http.post(api('/datasets'), async ({ request }) => {
				const body = (await request.json()) as { datasetId: string };
				return this.#taken(body.datasetId)
					? conflict()
					: HttpResponse.json({ datasetId: body.datasetId });
			}),
			http.post(
				api('/jobs/import'),
				this.#persist(async ({ request }) => {
					const body = (await request.json()) as {
						folderName: string;
						source?: { transport: string };
						name?: string;
						datasetId?: string;
					};
					const name = body.name ?? body.folderName;
					const datasetId = body.datasetId ?? slugify(body.folderName);
					// Prefixes the server keeps for its own directories.
					if (/^(\.|tmp-|import-)/.test(datasetId)) {
						return envelope(422, { code: 'validation', message: 'Reserved ID', fieldErrors: [] });
					}
					const reserved = [...this.#jobs.values()].find(
						(job) => job.datasetId === datasetId && !job.resource.outcome
					);
					// As the server does: the same destination answers with the import already open.
					if (reserved?.name === name) return HttpResponse.json(reserved.resource);
					if (reserved || this.#taken(datasetId)) return conflict();
					this.#next += 1;
					const id = `import-${this.#next}`;
					const resource: JobResource = {
						id,
						kind: 'import',
						phase: 'queued',
						cancelable: true,
						creator: options.creator,
						dataset: null,
						diagnosticsLink: '',
						outcome: null,
						payload: {
							import: {
								acceptedBytes: '0',
								acceptedFiles: body.source?.transport === 'server_directory' ? 1 : 0,
								detailUrl: ''
							}
						},
						progress: { processed: 0, total: null },
						recoverableAction:
							body.source?.transport === 'server_directory' ? null : 'reselectFolder'
					};
					this.#jobs.set(id, {
						resource,
						folderName: body.folderName,
						name,
						datasetId,
						files: [],
						draft: null,
						revision: 0,
						commits: 0
					});
					return HttpResponse.json(resource, { status: 201 });
				})
			),
			http.get(
				api('/jobs/:id'),
				this.#persist(({ params }) => {
					const job = this.#job(params.id);
					if (!job) return notFound();
					// A cancellation is acknowledged on the next read.
					if (job.resource.phase === 'cancelPending') {
						job.resource = {
							...job.resource,
							phase: 'finished',
							outcome: 'cancelled',
							cancelable: false
						};
					}
					return HttpResponse.json(job.resource);
				})
			),
			http.post(
				api('/jobs/:id/cancel'),
				this.#persist(({ params }) => {
					const job = this.#job(params.id);
					if (!job) return notFound();
					// Before publication an import is cancelled at once.
					job.resource = {
						...job.resource,
						phase: 'finished',
						outcome: 'cancelled',
						cancelable: false
					};
					return HttpResponse.json(job.resource, { status: 202 });
				})
			),
			http.post(
				api('/jobs/import/:id/files/register'),
				this.#persist(async ({ params, request }) => {
					const job = this.#job(params.id);
					if (!job) return notFound();
					const { files } = (await request.json()) as { files: ImportFileRegistration[] };
					const registered = files.map((file) => {
						const known = job.files.find((entry) => entry.relativePath === file.relativePath);
						if (known) return known;
						const upload: Upload = {
							clientFileId: file.clientFileId,
							fileId: `file-${job.files.length + 1}`,
							relativePath: file.relativePath,
							byteSize: file.byteSize,
							accepted: 0,
							complete: false,
							blake3: file.blake3
						};
						job.files.push(upload);
						return upload;
					});
					return HttpResponse.json({
						files: registered.map((file) => ({
							clientFileId: file.clientFileId,
							fileId: file.fileId,
							byteSize: file.byteSize,
							acceptedBytes: file.accepted,
							complete: file.complete
						})),
						registeredFiles: job.files.length,
						registeredBytes: job.files.reduce((sum, file) => sum + file.byteSize, 0)
					});
				})
			),
			http.post(
				api('/jobs/import/:id/files/resume'),
				this.#persist(async ({ params, request }) => {
					const job = this.#job(params.id);
					if (!job) return notFound();
					const { files } = (await request.json()) as { files: ImportFileRegistration[] };
					return HttpResponse.json(
						files.map((file) => {
							const known = job.files.find(
								(entry) => entry.relativePath === file.relativePath && entry.blake3 === file.blake3
							);
							return known
								? {
										clientFileId: file.clientFileId,
										fileId: known.fileId,
										byteSize: known.byteSize,
										acceptedBytes: known.accepted,
										complete: known.complete
									}
								: null;
						})
					);
				})
			),
			http.post(
				api('/jobs/import/:id/files/:fileId/chunks'),
				this.#persist(async ({ params, request }) => {
					const job = this.#job(params.id);
					const file = job?.files.find((entry) => entry.fileId === params.fileId);
					if (!job || !file) return notFound();
					const offset = Number(request.headers.get('upload-offset'));
					const bytes = (await request.arrayBuffer()).byteLength;
					if (options.chunkDelayMs) await delay(options.chunkDelayMs);
					// Only an empty file takes a chunk without bytes.
					if (!bytes && file.byteSize) {
						return envelope(413, {
							code: 'payloadTooLarge',
							message: 'Empty chunk',
							fieldErrors: []
						});
					}
					if (!options.stallUpload && offset === file.accepted) file.accepted += bytes;
					file.complete = file.accepted === file.byteSize;
					job.resource = {
						...job.resource,
						payload: {
							import: {
								acceptedBytes: String(job.files.reduce((sum, entry) => sum + entry.accepted, 0)),
								acceptedFiles: job.files.filter((entry) => entry.complete).length,
								detailUrl: ''
							}
						}
					};
					return HttpResponse.json({
						fileId: file.fileId,
						acceptedOffset: String(file.accepted),
						complete: file.complete
					});
				})
			),
			http.get(
				api('/jobs/import/:id/detection'),
				this.#persist(({ params }) => {
					const job = this.#job(params.id);
					return job ? HttpResponse.json(this.#detect(job)) : notFound();
				})
			),
			http.get(
				api('/jobs/import/:id/draft'),
				this.#persist(({ params }) => {
					const job = this.#job(params.id);
					return job?.draft ? HttpResponse.json(job.draft) : notFound();
				})
			),
			http.post(
				api('/jobs/import/:id/dry-run'),
				this.#persist(async ({ params, request }) => {
					const job = this.#job(params.id);
					if (!job) return notFound();
					const edit = (await request.json()) as ImportEdit;
					await delay(120);
					if ((edit.revision ?? null) !== (job.draft?.revision ?? null)) return conflict();
					if (options.conflictOnce && job.draft && this.#conflicts === 0) {
						// Another tab checked the import meanwhile.
						this.#conflicts += 1;
						job.draft = { ...job.draft, revision: `revision-${(job.revision += 1)}` };
						return conflict();
					}
					if (edit.datasetId && this.#taken(edit.datasetId)) {
						return envelope(422, {
							code: 'validation',
							message: 'The destination is taken',
							fieldErrors: [{ path: 'datasetId', code: 'destination_exists', params: {} }]
						});
					}
					const unnamed = (edit.mappings?.categoryMappings ?? []).findIndex(
						(row) => !row.className.trim()
					);
					if (unnamed >= 0) {
						return envelope(400, {
							code: 'validation',
							message: 'Invalid mapping',
							fieldErrors: [
								{
									path: `mappings.categoryMappings[${unnamed}].className`,
									code: 'invalidValue',
									params: {}
								}
							]
						});
					}
					job.draft = this.#draft(job, edit);
					job.name = job.draft.name;
					job.datasetId = job.draft.datasetId;
					return HttpResponse.json(job.draft);
				})
			),
			http.post(
				api('/jobs/import/:id/commit'),
				this.#persist(async ({ params, request }) => {
					const job = this.#job(params.id);
					if (!job?.draft) return notFound();
					const body = (await request.json()) as { revision: string; acceptedHash: string };
					await delay(200);
					job.commits += 1;
					if ((options.staleCommitOnce || options.changedOnCommit) && this.#staleCommits === 0) {
						this.#staleCommits += 1;
						const moved = { ...job.draft, revision: `revision-${(job.revision += 1)}` };
						if (options.changedOnCommit) this.#shrunk = true;
						job.draft = moved;
						return conflict();
					}
					if (body.revision !== job.draft.revision || body.acceptedHash !== job.draft.acceptedHash)
						return conflict();
					job.resource = {
						...job.resource,
						phase: 'finished',
						outcome: 'completed',
						cancelable: false,
						dataset: job.draft.datasetId
					};
					return HttpResponse.json({
						jobId: job.resource.id,
						datasetId: job.draft.datasetId,
						revision: job.draft.revision,
						acceptedHash: job.draft.acceptedHash,
						recovered: false
					});
				})
			),
			http.get(
				api('/datasets/:datasetId/schema-preview'),
				this.#persist(({ params }) => {
					const id = String(params.datasetId);
					if (!options.datasets.some((dataset) => dataset.datasetId === id)) return notFound();
					const preview: SchemaPreview = {
						sourceRevision: this.#sourceRevision(id),
						labelClasses: [
							{ classId: 'robot', name: 'Robot', color: '#2f6fde' },
							{ classId: 'ball', name: 'Ball', color: '#e0662f' }
						],
						tasks: worldWorkflows.map((workflow) => ({
							taskId: workflow.taskId,
							name: workflow.name,
							annotationType: workflow.type,
							classIds: [workflow.classId],
							enabled: true,
							instructions: { title: workflow.name, exampleImages: [], exampleText: '' },
							prelabelConfigIds: [],
							reviewWorkflow: 'approval'
						}))
					};
					return HttpResponse.json(preview);
				})
			),
			http.post(
				api('/dataset-schema-copies'),
				this.#persist(async ({ request }) => {
					const body = (await request.json()) as {
						datasetId: string;
						sourceDatasetId: string;
						sourceRevision: string;
					};
					await delay(120);
					if (options.staleCopyOnce && this.#copies === 0) {
						this.#copies += 1;
						const id = body.sourceDatasetId;
						this.#sourceRevisions.set(id, (this.#sourceRevisions.get(id) ?? 1) + 1);
					}
					if (body.sourceRevision !== this.#sourceRevision(body.sourceDatasetId)) {
						return envelope(409, {
							code: 'conflict',
							message: 'The source changed',
							fieldErrors: [{ path: 'sourceRevision', code: 'sourceChanged', params: {} }]
						});
					}
					if (this.#taken(body.datasetId)) {
						return envelope(422, {
							code: 'validation',
							message: 'The destination is taken',
							fieldErrors: [{ path: 'datasetId', code: 'destination_exists', params: {} }]
						});
					}
					return HttpResponse.json(body.datasetId, { status: 201 });
				})
			)
		];
	}
}

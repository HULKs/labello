import type { Client } from 'openapi-fetch';
import type {
	ScopeRequest,
	ScopePreview,
	ScopeChange,
	BrowsePage,
	BrowseRoot,
	BrowseSource,
	ServerPresence,
	WorkspaceHeader,
	ChartQuery,
	InspectionAnnotations,
	ProgressImagePage,
	ImportSourceCapabilities,
	CreateDatasetRequest,
	CreatedDataset,
	ChunkProgress,
	ExportDiagnostics,
	GeneratePredictions,
	PredictionDryRun,
	PredictionWorkflow,
	ExportOptions,
	ExportPreview,
	SnapshotCatalog,
	SnapshotManifest,
	SubmitExport,
	ImportDiagnosticsPage,
	ImportSeverity,
	ImportDetection,
	ImportDraft,
	ImportEdit,
	ImportFileRegistration,
	JobResource,
	PublishedImport,
	PublishImport,
	RegisteredImportFile,
	RegisterImportFilesResult,
	SchemaCopyRequest,
	SchemaPreview,
	StartImport,
	DatasetProgress,
	RankingQuery,
	StatisticsChart,
	StatisticsRanking,
	StatisticsSummary,
	InspectionMetadata,
	InspectionPage,
	InspectionQuery,
	InspectionReturn,
	InspectionReturnResult,
	LabelloPaths,
	TimelinePage,
	TimelineQuery
} from './contract.js';
import { ContractMismatch, decodeProgress } from './decode.js';
import { listOf, shaped } from './shape.js';
import { settle, type ApiResult } from './settle.js';

export type RevisionQuery = { after?: string; revision?: string; limit?: number };
type Watch = <T>(
	pending: Promise<ApiResult<T>>,
	datasetId?: string | null,
	signal?: AbortSignal
) => Promise<ApiResult<T>>;

const decodeInspectionPage = shaped<InspectionPage>('inspection page', {
	generation: 'string',
	items: 'array',
	nextCursor: 'string?',
	total: 'string'
});
const decodeTimeline = shaped<TimelinePage>('timeline page', {
	items: 'array',
	nextBefore: 'string?',
	pinnedSequence: 'string'
});
const decodeMetadata = shaped<InspectionMetadata>('inspection metadata', {
	bytes: 'string',
	canonicalPath: 'string',
	duplicatePaths: 'array',
	knownPaths: 'array',
	width: 'number',
	height: 'number',
	workflowStatus: 'object'
});
const decodeReturn = shaped<InspectionReturnResult>('inspection return', { sequence: 'string' });
const scoped = {
	policyVersion: 'number',
	sampledAt: 'string',
	scope: 'string',
	scoringStatus: 'string',
	serverDay: 'string',
	unit: 'string'
} as const;
const decodeSummary = shaped<StatisticsSummary>('statistics summary', {
	...scoped,
	data: 'object'
});
const decodeRanking = shaped<StatisticsRanking>('statistics ranking', {
	...scoped,
	data: 'object?'
});
const decodeChart = shaped<StatisticsChart>('statistics chart', { ...scoped, data: 'object' });
const decodeJob = shaped<JobResource>('job', {
	id: 'string',
	kind: 'string',
	phase: 'string',
	cancelable: 'boolean',
	payload: 'object',
	progress: 'object'
});
const decodeJobs = listOf('job list', decodeJob);
const decodeRegistered = shaped<RegisterImportFilesResult>('registered files', {
	files: 'array?'
});
const decodeResumedFile = shaped<RegisteredImportFile>('resumed file', {
	fileId: 'string',
	clientFileId: 'string'
});
const decodeResumed = listOf('resumed files', (value) =>
	value === null ? null : decodeResumedFile(value)
);
const decodeChunk = shaped<ChunkProgress>('chunk progress', {
	acceptedOffset: 'string',
	complete: 'boolean',
	fileId: 'string'
});
const decodeDetection = shaped<ImportDetection>('import detection', {
	descriptors: 'array',
	suggestedDatasetId: 'string',
	suggestedName: 'string'
});
const decodeDraft = shaped<ImportDraft>('import draft', {
	revision: 'string',
	acceptedHash: 'string?',
	datasetId: 'string',
	name: 'string',
	diagnostics: 'array',
	mappings: 'object',
	summary: 'object'
});
const decodePublished = shaped<PublishedImport>('published import', {
	datasetId: 'string',
	revision: 'string'
});
const decodePreview = shaped<SchemaPreview>('schema preview', {
	labelClasses: 'array',
	tasks: 'array',
	sourceRevision: 'string'
});
const decodeExportPreview = shaped<ExportPreview>('export preview', {
	revision: 'string',
	includedImages: 'number',
	omittedImages: 'number',
	blockingImages: 'number',
	objects: 'number',
	blockers: 'array',
	classes: 'array',
	omissionCounts: 'object',
	sourceBytes: 'string'
});
const decodeExportDiagnostics = shaped<ExportDiagnostics>('export diagnostics', {
	rows: 'array',
	nextOffset: 'number?'
});
const decodeSnapshotCatalog = shaped<SnapshotCatalog>('snapshot catalog', {
	label: 'string',
	included: 'array',
	omitted: 'array',
	snapshots: 'array'
});
const decodeSnapshotManifest = shaped<SnapshotManifest>('snapshot manifest', { files: 'array' });
const decodePredictionWorkflow = shaped<PredictionWorkflow>('prediction workflow', {
	workflowId: 'string',
	name: 'string',
	kind: 'string',
	configId: 'string',
	preparation: 'object'
});
const browsePage = shaped<BrowsePage>('import browser', {
	relativePath: 'string',
	nextOffset: 'number?',
	entries: 'array'
});
const scopeResponse = shaped<ScopePreview>('prediction scope', {
	revision: 'string',
	retainedResults: 'number',
	affectedRuns: 'number',
	scopes: 'array'
});
const scopePair = shaped<ScopePreview['scopes'][number]>('workflow and model scope', {
	workflowId: 'string',
	configId: 'string',
	paused: 'boolean',
	runId: 'string?',
	updatedAt: 'string?'
});
const browseEntry = shaped<BrowsePage['entries'][number]>('source entry', {
	name: 'string',
	relativePath: 'string',
	kind: 'string',
	fileId: 'string?'
});
const unsigned32 = (value: number) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
function decodeScope(value: unknown, { action, scope: selection }: ScopeRequest): ScopePreview {
	const preview = scopeResponse(value);
	if (
		!preview.revision ||
		!unsigned32(preview.retainedResults) ||
		!unsigned32(preview.affectedRuns) ||
		(action === 'resume' && (preview.retainedResults !== 0 || preview.affectedRuns !== 0))
	)
		throw new ContractMismatch('prediction scope counts');
	const pairs = new Set<string>();
	for (const entry of preview.scopes) {
		const pair = scopePair(entry);
		const key = JSON.stringify([pair.workflowId, pair.configId]);
		if (
			!pair.workflowId ||
			!pair.configId ||
			pairs.has(key) ||
			('workflowId' in selection && selection.workflowId !== pair.workflowId) ||
			('configId' in selection && selection.configId !== pair.configId)
		)
			throw new ContractMismatch('workflow and model scope');
		pairs.add(key);
	}
	return preview;
}
const exampleLimit = 10;
function decodeImportExamples(
	raw: unknown,
	code: string,
	cursor?: string,
	severity?: ImportSeverity
): ImportDiagnosticsPage {
	const page = shaped<ImportDiagnosticsPage>('import examples', {
		diagnostics: 'array?',
		total: 'number?',
		nextCursor: 'string?'
	})(raw);
	const entries = page.diagnostics ?? [];
	if (
		entries.length > exampleLimit ||
		!Number.isSafeInteger(page.total ?? 0) ||
		(page.total ?? 0) < entries.length ||
		(page.nextCursor != null && (!page.nextCursor || cursor === page.nextCursor || !entries.length))
	)
		throw new ContractMismatch('import example page');
	const ids = new Set<string>();
	for (const entry of entries) {
		shaped('import occurrence', {
			diagnosticId: 'string',
			code: 'string',
			severity: 'string',
			safeSummary: 'string?',
			source: 'object?',
			impact: 'object?'
		})(entry);
		if (
			(severity && entry.severity !== severity) ||
			entry.code !== code ||
			!entry.diagnosticId ||
			ids.has(entry.diagnosticId)
		)
			throw new ContractMismatch('import occurrence identity');
		if (entry.source)
			shaped('import occurrence source', { relativePath: 'string?', line: 'number?' })(
				entry.source
			);
		if (entry.impact)
			shaped('import occurrence impact', {
				changesCoverage: 'boolean?',
				discardsMetadata: 'boolean?'
			})(entry.impact);
		ids.add(entry.diagnosticId);
	}
	return page;
}

function decodeBrowse(value: unknown): BrowsePage {
	const page = browsePage(value);
	if (page.entries.length > 200 || (page.nextOffset !== null && !unsigned32(page.nextOffset)))
		throw new ContractMismatch('source page offset');
	const paths = new Set<string>();
	for (const entry of page.entries) {
		const item = browseEntry(entry);
		if (
			!['directory', 'file'].includes(item.kind) ||
			(item.kind === 'file' ? !item.fileId : item.fileId !== null) ||
			!item.name ||
			['.', '..'].includes(item.name) ||
			item.name.includes('/') ||
			item.name.includes('\\') ||
			paths.has(item.relativePath) ||
			item.relativePath !== (page.relativePath ? page.relativePath + '/' : '') + item.name
		)
			throw new ContractMismatch('source entry');
		paths.add(item.relativePath);
	}
	return page;
}
const decodePredictionWorkflows = listOf('prediction workflows', decodePredictionWorkflow);
const decodePredictionDryRun = shaped<PredictionDryRun>('prediction dry run', {
	revision: 'string',
	workflows: 'array'
});
const decodeCopied = (value: unknown): string => {
	if (typeof value !== 'string') throw new TypeError('schema copy: expected the new dataset ID');
	return value;
};
/** Dataset reads and commands of the feature screens, typed by the generated contract. */
export interface Resources {
	presence(signal?: AbortSignal): Promise<ApiResult<ServerPresence>>;
	inspect: {
		annotations(
			dataset: string,
			image: string,
			query: RevisionQuery,
			signal?: AbortSignal
		): Promise<ApiResult<InspectionAnnotations>>;
		list(
			datasetId: string,
			query: InspectionQuery,
			signal?: AbortSignal
		): Promise<ApiResult<InspectionPage>>;
		timeline(
			datasetId: string,
			imageId: string,
			query: TimelineQuery
		): Promise<ApiResult<TimelinePage>>;
		/** Data admins only: dimensions, bytes, paths and workflow status. */
		metadata(datasetId: string, imageId: string): Promise<ApiResult<InspectionMetadata>>;
		returnToReview(
			datasetId: string,
			imageId: string,
			body: InspectionReturn
		): Promise<ApiResult<InspectionReturnResult>>;
	};
	stats: {
		header(dataset: string, signal?: AbortSignal): Promise<ApiResult<WorkspaceHeader>>;
		images(
			dataset_id: string,
			query: RevisionQuery,
			signal?: AbortSignal
		): Promise<ApiResult<ProgressImagePage>>;
		/** Whole-image completeness of one dataset, sampled by a background scan. */
		progress(datasetId: string, signal?: AbortSignal): Promise<ApiResult<DatasetProgress>>;
		/** Eligible pair completion; without a dataset, across every accessible one. */
		summary(datasetId: string | null, signal?: AbortSignal): Promise<ApiResult<StatisticsSummary>>;
		rankings(query: RankingQuery, signal?: AbortSignal): Promise<ApiResult<StatisticsRanking>>;
		chart(query: ChartQuery, signal?: AbortSignal): Promise<ApiResult<StatisticsChart>>;
	};
	jobs: {
		get(jobId: string): Promise<ApiResult<JobResource>>;
		/** The account's jobs, newest first; the server filters by authorization. */
		list(query: {
			kind?: JobResource['kind'];
			limit?: number;
			before?: string;
		}): Promise<ApiResult<JobResource[]>>;
		cancel(jobId: string): Promise<ApiResult<JobResource>>;
	};
	imports: {
		diagnostics(
			jobId: string,
			code: string,
			cursor: string | undefined,
			signal: AbortSignal,
			severity?: ImportSeverity
		): Promise<ApiResult<ImportDiagnosticsPage>>;
		browseRoot(
			rootId: string,
			body: BrowseRoot,
			signal: AbortSignal
		): Promise<ApiResult<BrowsePage>>;
		browseSource(
			jobId: string,
			body: BrowseSource,
			signal: AbortSignal
		): Promise<ApiResult<BrowsePage>>;
		capabilities(): Promise<ApiResult<ImportSourceCapabilities>>;
		start(body: StartImport, key: string): Promise<ApiResult<JobResource>>;
		/** At most 256 files per call, each with its full-file BLAKE3. */
		register(
			jobId: string,
			files: ImportFileRegistration[],
			key: string
		): Promise<ApiResult<RegisterImportFilesResult>>;
		/** After a reload: the recorded offset for each file that matches exactly, else null. */
		resume(
			jobId: string,
			files: ImportFileRegistration[]
		): Promise<ApiResult<(RegisteredImportFile | null)[]>>;
		chunk(
			jobId: string,
			fileId: string,
			chunk: { body: Blob; offset: number; digest: string; key: string }
		): Promise<ApiResult<ChunkProgress>>;
		detection(jobId: string): Promise<ApiResult<ImportDetection>>;
		dryRun(jobId: string, edit: ImportEdit): Promise<ApiResult<ImportDraft>>;
		draft(jobId: string, signal?: AbortSignal): Promise<ApiResult<ImportDraft>>;
		commit(jobId: string, body: PublishImport): Promise<ApiResult<PublishedImport>>;
	};
	exports: {
		/** Counts, omissions and blockers for these options, with the revision to export. */
		preview(datasetId: string, options: ExportOptions): Promise<ApiResult<ExportPreview>>;
		/** 409 `staleRevision` when the selection or dataset changed since the preview. */
		submit(body: SubmitExport): Promise<ApiResult<JobResource>>;
		diagnostics(
			datasetId: string,
			jobId: string,
			page: { offset: number; limit: number }
		): Promise<ApiResult<ExportDiagnostics>>;
	};
	predictions: {
		scope(
			datasetId: string,
			body: ScopeRequest,
			signal: AbortSignal
		): Promise<ApiResult<ScopePreview>>;
		changeScope(datasetId: string, body: ScopeChange): Promise<ApiResult<void>>;
		/** Data admins: workflows bound to a prediction model, with preparation and latest run. */
		list(datasetId: string): Promise<ApiResult<PredictionWorkflow[]>>;
		/** Per-workflow counts, reusable predictions and blockers, with the revision to generate. */
		dryRun(datasetId: string, workflowIds: string[]): Promise<ApiResult<PredictionDryRun>>;
		/** 409 `staleRevision` when the selection changed since the dry run. */
		generate(datasetId: string, body: GeneratePredictions): Promise<ApiResult<JobResource>>;
	};
	snapshots: {
		catalog(datasetId: string): Promise<ApiResult<SnapshotCatalog>>;
		/** The snapshot's files, read from its manifest. */
		manifest(datasetId: string, snapshotId: string): Promise<ApiResult<SnapshotManifest>>;
		/** Retries with the same key return the same job. */
		create(datasetId: string, key: string): Promise<ApiResult<JobResource>>;
	};
	schemas: {
		create(body: CreateDatasetRequest): Promise<ApiResult<CreatedDataset>>;
		/** Classes and workflows of a dataset, pinned to its revision, for copying. */
		schemaPreview(datasetId: string): Promise<ApiResult<SchemaPreview>>;
		/** Creates a dataset with the source's schema; answers with the new ID. */
		copySchema(body: SchemaCopyRequest): Promise<ApiResult<string>>;
	};
}

export function createResources(client: Client<LabelloPaths>, watched: Watch): Resources {
	const at = (dataset_id: string, image_id: string) => ({ path: { dataset_id, image_id } });
	return {
		presence: (signal) =>
			watched(
				settle(
					() => client.GET('/presence', { signal }),
					(value) => {
						const root = shaped<ServerPresence>('presence', { users: 'array' })(value);
						const users = root.users.map((raw) => {
							const user = shaped<ServerPresence['users'][number]>('lease holder', {
								userId: 'string',
								githubLogin: 'string?',
								githubUserId: 'string?',
								datasets: 'array'
							})(raw);
							return {
								...user,
								datasets: listOf(
									'present datasets',
									shaped<(typeof user.datasets)[number]>('present dataset', {
										datasetId: 'string',
										name: 'string'
									})
								)(user.datasets)
							};
						});
						return { users };
					}
				)
			),
		inspect: {
			annotations: (dataset, image, query, signal) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/inspect/{image_id}/annotations', {
								signal,
								params: { ...at(dataset, image), query }
							}),
						shaped<InspectionAnnotations>('annotations', {
							items: 'array',
							revision: 'string',
							sequence: 'string'
						})
					)
				),
			list: (dataset_id, query, signal) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/inspect', {
								signal,
								params: { path: { dataset_id }, query }
							}),
						decodeInspectionPage
					)
				),
			timeline: (datasetId, imageId, query) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/inspect/{image_id}/timeline', {
								params: { ...at(datasetId, imageId), query }
							}),
						decodeTimeline
					)
				),
			metadata: (datasetId, imageId) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/inspect/{image_id}/metadata', {
								params: at(datasetId, imageId)
							}),
						decodeMetadata
					)
				),
			returnToReview: (datasetId, imageId, body) =>
				watched(
					settle(
						() =>
							client.POST('/datasets/{dataset_id}/inspect/{image_id}/return', {
								params: at(datasetId, imageId),
								body
							}),
						decodeReturn
					)
				)
		},
		stats: {
			header: (dataset_id, signal) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/stats/me', {
								signal,
								params: { path: { dataset_id } }
							}),
						shaped<WorkspaceHeader>('workspace streak', {
							datasetId: 'string',
							userId: 'string',
							sampledAt: 'string',
							serverDay: 'string?',
							streakDays: 'number?',
							annotationGoal: 'number?',
							reviewGoal: 'number?',
							confirmedAnnotationItems: 'number?',
							confirmedReviewItems: 'number?'
						})
					),
					dataset_id,
					signal
				),
			images: (dataset_id, query, signal) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/progress/images', {
								signal,
								params: { path: { dataset_id }, query }
							}),
						shaped<ProgressImagePage>('image progress', { status: 'string' })
					),
					dataset_id,
					signal
				),
			progress: (dataset_id, signal) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/progress', {
								signal,
								params: { path: { dataset_id } }
							}),
						decodeProgress
					),
					dataset_id,
					signal
				),
			summary: (datasetId, signal) =>
				watched(
					settle(
						() =>
							client.GET('/statistics/summary', {
								signal,
								params: { query: datasetId ? { datasetId } : {} }
							}),
						decodeSummary
					),
					datasetId,
					signal
				),
			rankings: (query, signal) =>
				watched(
					settle(
						() => client.GET('/statistics/rankings', { signal, params: { query } }),
						decodeRanking
					),
					query.datasetId,
					signal
				),
			chart: (query, signal) =>
				watched(
					settle(() => client.GET('/statistics/chart', { signal, params: { query } }), decodeChart),
					query.datasetId,
					signal
				)
		},
		jobs: {
			get: (id) =>
				watched(settle(() => client.GET('/jobs/{id}', { params: { path: { id } } }), decodeJob)),
			list: (query) =>
				watched(settle(() => client.GET('/jobs', { params: { query } }), decodeJobs)),
			cancel: (id) =>
				watched(
					settle(() => client.POST('/jobs/{id}/cancel', { params: { path: { id } } }), decodeJob)
				)
		},
		imports: {
			diagnostics: (import_id, code, cursor, signal, severity) =>
				watched(
					settle(
						() =>
							client.GET('/imports/{import_id}/diagnostics', {
								params: {
									path: { import_id },
									query: { code, cursor, severity, limit: exampleLimit }
								},
								signal
							}),
						(raw) => decodeImportExamples(raw, code, cursor, severity)
					)
				),
			browseRoot: (root_id, body, signal) =>
				watched(
					settle(
						() =>
							client.POST('/import-roots/{root_id}/browse', {
								params: { path: { root_id } },
								body,
								signal
							}),
						decodeBrowse
					)
				),
			browseSource: (import_id, body, signal) =>
				watched(
					settle(
						() =>
							client.POST('/imports/{import_id}/source/browse', {
								params: { path: { import_id } },
								body,
								signal
							}),
						decodeBrowse
					)
				),
			capabilities: () =>
				watched(
					settle(
						() => client.GET('/jobs/import/capabilities'),
						shaped<ImportSourceCapabilities>('import capabilities', {
							available: 'boolean',
							serverRoots: 'array',
							uploadChunkBytes: 'string'
						})
					)
				),
			start: (body, key) =>
				watched(
					settle(
						() =>
							client.POST('/jobs/import', {
								params: { header: { 'idempotency-key': key } },
								body
							}),
						decodeJob
					)
				),
			register: (id, files, key) =>
				watched(
					settle(
						() =>
							client.POST('/jobs/import/{id}/files/register', {
								params: { path: { id }, header: { 'idempotency-key': key } },
								body: { files }
							}),
						decodeRegistered
					)
				),
			resume: (id, files) =>
				watched(
					settle(
						() =>
							client.POST('/jobs/import/{id}/files/resume', {
								params: { path: { id } },
								body: { files }
							}),
						decodeResumed
					)
				),
			chunk: (id, file_id, chunk) =>
				watched(
					settle(
						() =>
							client.POST('/jobs/import/{id}/files/{file_id}/chunks', {
								params: {
									path: { id, file_id },
									header: {
										'idempotency-key': chunk.key,
										'upload-offset': String(chunk.offset),
										'upload-length': String(chunk.body.size),
										digest: chunk.digest
									}
								},
								// Raw bytes: the contract types the octet-stream body as a string.
								body: chunk.body as unknown as string,
								bodySerializer: (body: unknown) => body as Blob,
								headers: { 'content-type': 'application/octet-stream' }
							}),
						decodeChunk
					)
				),
			detection: (id) =>
				watched(
					settle(
						() => client.GET('/jobs/import/{id}/detection', { params: { path: { id } } }),
						decodeDetection
					)
				),
			dryRun: (id, body) =>
				watched(
					settle(
						() => client.POST('/jobs/import/{id}/dry-run', { params: { path: { id } }, body }),
						decodeDraft
					)
				),
			draft: (id, signal) =>
				watched(
					settle(
						() => client.GET('/jobs/import/{id}/draft', { signal, params: { path: { id } } }),
						decodeDraft
					)
				),
			commit: (id, body) =>
				watched(
					settle(
						() => client.POST('/jobs/import/{id}/commit', { params: { path: { id } }, body }),
						decodePublished
					)
				)
		},
		exports: {
			preview: (dataset_id, options) =>
				watched(
					settle(
						() =>
							client.POST('/datasets/{dataset_id}/exports/dry-run', {
								params: { path: { dataset_id } },
								body: { options }
							}),
						decodeExportPreview
					)
				),
			submit: (body) => watched(settle(() => client.POST('/jobs/export', { body }), decodeJob)),
			diagnostics: (dataset_id, job_id, page) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/exports/{job_id}/diagnostics', {
								params: { path: { dataset_id, job_id }, query: page }
							}),
						decodeExportDiagnostics
					)
				)
		},
		predictions: {
			scope: (dataset_id, body, signal) =>
				watched(
					settle(
						() =>
							client.POST('/datasets/{dataset_id}/predictions/scope/preview', {
								params: { path: { dataset_id } },
								body,
								signal
							}),
						(value) => decodeScope(value, body)
					)
				),
			changeScope: (dataset_id, body) =>
				watched(
					settle(
						() =>
							client.POST('/datasets/{dataset_id}/predictions/scope', {
								params: { path: { dataset_id } },
								body
							}),
						() => undefined
					)
				),
			list: (dataset_id) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/predictions', {
								params: { path: { dataset_id } }
							}),
						decodePredictionWorkflows
					)
				),
			dryRun: (dataset_id, workflowIds) =>
				watched(
					settle(
						() =>
							client.POST('/datasets/{dataset_id}/predictions/dry-run', {
								params: { path: { dataset_id } },
								body: { workflowIds }
							}),
						decodePredictionDryRun
					)
				),
			generate: (dataset_id, body) =>
				watched(
					settle(
						() =>
							client.POST('/datasets/{dataset_id}/predictions/generate', {
								params: { path: { dataset_id } },
								body
							}),
						decodeJob
					)
				)
		},
		snapshots: {
			catalog: (dataset_id) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/snapshots/catalog', {
								params: { path: { dataset_id } }
							}),
						decodeSnapshotCatalog
					)
				),
			manifest: (dataset_id, snapshot_id) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/snapshots/{snapshot_id}/manifest', {
								params: { path: { dataset_id, snapshot_id } }
							}),
						decodeSnapshotManifest
					)
				),
			create: (datasetId, idempotencyKey) =>
				watched(
					settle(
						() => client.POST('/jobs/snapshot', { body: { datasetId, idempotencyKey } }),
						decodeJob
					)
				)
		},
		schemas: {
			create: (body) =>
				watched(
					settle(
						() => client.POST('/datasets', { body }),
						shaped<CreatedDataset>('created dataset', { datasetId: 'string' })
					)
				),
			schemaPreview: (dataset_id) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/schema-preview', {
								params: { path: { dataset_id } }
							}),
						decodePreview
					)
				),
			copySchema: (body) =>
				watched(settle(() => client.POST('/dataset-schema-copies', { body }), decodeCopied))
		}
	};
}

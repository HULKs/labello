/**
 * Dataset administration: in-place conversion (package 34) and the resources
 * the admin sections edit (package 40), typed by the generated contract.
 */
import type { Client } from 'openapi-fetch';
import { uploadPath } from '#lib/admin/upload.js';
import type {
	Configuration,
	ConversionPreview,
	ConvertTask,
	JobResource,
	LabelloPaths,
	PoseTemplateRead,
	PoseTemplateUpdate,
	QueueDiagnostics,
	StartConversion
} from './contract.js';
import { decodeQueueDiagnostics } from './queue-diagnostics.js';
import { listOf, shaped } from './shape.js';
import { settle, type ApiResult, type Exchange } from './settle.js';

type Watch = <T>(pending: Promise<ApiResult<T>>) => Promise<ApiResult<T>>;

const decodePreview = shaped<ConversionPreview>('conversion preview', {
	images: 'number',
	pending: 'number',
	annotated: 'number',
	excluded: 'number',
	outstanding: 'number',
	conflicts: 'number',
	blockers: 'array',
	revision: 'string'
});
const decodeJob = shaped<JobResource>('job', {
	id: 'string',
	kind: 'string',
	phase: 'string',
	cancelable: 'boolean',
	payload: 'object',
	progress: 'object'
});

/** A person the server knows, and their roles in one dataset. */
export interface DatasetPerson {
	account: { userId: string; displayName: string; githubLogin?: string | null };
	roles: string[];
}

/** One output tensor of a managed model, and how its classes map. */
export interface ModelOutput {
	tensor: { name: string; dataType: string; shape: (number | null)[] };
	profile: { classCount: number; classNames: string[]; keypointCount: number } | null;
	problem: string | null;
}
export interface ModelInspection {
	modelDigest: string;
	inputSize: number | null;
	outputs: ModelOutput[];
	problem: string | null;
}

/** The account's saved key for one action. `command` is the platform's primary modifier. */
export interface SavedChord {
	key: string;
	ctrl: boolean;
	shift: boolean;
	alt: boolean;
	command: boolean;
}
export interface Preferences {
	schemaVersion: number;
	userId: string;
	bindings: Record<string, SavedChord>;
	panDragModifier?: 'control' | 'alt' | 'shift' | 'command';
	continueWithOtherWorkflows?: boolean;
}

const decodeConfiguration = shaped<Configuration>('dataset configuration', {
	expectedRevision: 'string',
	name: 'string',
	imageRoots: 'array',
	labelClasses: 'array',
	tasks: 'array',
	members: 'object',
	boundingBoxVisibility: 'object',
	prelabelConfigs: 'array'
});
const decodeAccount = shaped<DatasetPerson['account']>('account', {
	userId: 'string',
	displayName: 'string',
	githubLogin: 'string?'
});
const decodePeople = listOf('people', (value) => {
	const person = shaped<DatasetPerson>('person', { account: 'object', roles: 'array' })(value);
	return { roles: person.roles, account: decodeAccount(person.account) };
});
const decodeInspection = shaped<ModelInspection>('model check', {
	modelDigest: 'string',
	inputSize: 'number?',
	outputs: 'array',
	problem: 'string?'
});
const decodePreferences = shaped<Preferences>('preferences', {
	schemaVersion: 'number',
	userId: 'string',
	bindings: 'object',
	panDragModifier: 'string?',
	continueWithOtherWorkflows: 'boolean?'
});

/**
 * Routes outside the generated contract: people, model checks, image uploads
 * and the account's keybindings. Their answers are decoded here.
 */
interface UntypedClient {
	GET(path: string, init?: object): Promise<Exchange>;
	POST(path: string, init?: object): Promise<Exchange>;
	PUT(path: string, init?: object): Promise<Exchange>;
}

const templateRoute = '/datasets/{dataset_id}/configuration/templates/{task_id}';
const decodeTemplate = shaped<PoseTemplateRead>('pose template', {
	expectedRevision: 'string',
	currentPin: 'object',
	history: 'object'
});
export interface Administration {
	queueDiagnostics(datasetId: string, signal?: AbortSignal): Promise<ApiResult<QueueDiagnostics>>;
	templates: {
		read(dataset: string, task: string, signal: AbortSignal): Promise<ApiResult<PoseTemplateRead>>;
		save(
			dataset: string,
			task: string,
			body: PoseTemplateUpdate,
			signal: AbortSignal
		): Promise<ApiResult<PoseTemplateRead>>;
	};
	configuration: {
		read(datasetId: string): Promise<ApiResult<Configuration>>;
		/** One atomic write. 409 when `expectedRevision` is no longer current. */
		save(datasetId: string, body: Configuration): Promise<ApiResult<Configuration>>;
	};
	/** Everyone who has signed in, with their roles in this dataset. */
	people(datasetId: string): Promise<ApiResult<DatasetPerson[]>>;
	checkModel(datasetId: string, location: string): Promise<ApiResult<ModelInspection>>;
	images: {
		/** Store files below `root`. They become images with the next scan. */
		upload(datasetId: string, root: string, files: readonly File[]): Promise<ApiResult<void>>;
		/** Scan the dataset's folders for new and changed images. */
		scan(datasetId: string, operationId: string): Promise<ApiResult<JobResource>>;
	};
	preferences: {
		read(): Promise<ApiResult<Preferences>>;
		save(body: Preferences): Promise<ApiResult<Preferences>>;
	};
	conversions: {
		/** Counts, blockers and the revision a start has to name. */
		dryRun(task: ConvertTask): Promise<ApiResult<ConversionPreview>>;
		/** 409 `staleRevision` when the selection or dataset changed since the dry run. */
		start(body: StartConversion): Promise<ApiResult<JobResource>>;
	};
}

export function createAdministration(client: Client<LabelloPaths>, watched: Watch): Administration {
	const untyped = client as unknown as UntypedClient;
	const dataset = (id: string) => `/datasets/${encodeURIComponent(id)}`;
	const at = (datasetId: string) => ({ params: { path: { dataset_id: datasetId } } });
	return {
		queueDiagnostics: (id, signal) =>
			watched(
				settle(
					() => client.GET('/datasets/{dataset_id}/queue-diagnostics', { ...at(id), signal }),
					decodeQueueDiagnostics
				)
			),
		templates: {
			read: (dataset_id, task_id, signal) =>
				watched(
					settle(
						() => client.GET(templateRoute, { params: { path: { dataset_id, task_id } }, signal }),
						decodeTemplate
					)
				),
			save: (dataset_id, task_id, body, signal) =>
				watched(
					settle(
						() =>
							client.PUT(templateRoute, {
								params: { path: { dataset_id, task_id } },
								body,
								signal
							}),
						decodeTemplate
					)
				)
		},
		configuration: {
			read: (id) =>
				watched(
					settle(
						() => client.GET('/datasets/{dataset_id}/configuration', at(id)),
						decodeConfiguration
					)
				),
			save: (id, body) =>
				watched(
					settle(
						() => client.PUT('/datasets/{dataset_id}/configuration', { ...at(id), body }),
						decodeConfiguration
					)
				)
		},
		people: (id) => watched(settle(() => untyped.GET(`${dataset(id)}/users`), decodePeople)),
		checkModel: (id, location) =>
			watched(
				settle(
					() => untyped.POST(`${dataset(id)}/prelabel-model-check`, { body: { location } }),
					decodeInspection
				)
			),
		images: {
			upload: (id, root, files) => {
				const body = new FormData();
				for (const file of files) body.append('files', file, uploadPath(file));
				return watched(
					settle(
						() =>
							untyped.POST(`${dataset(id)}/uploads`, {
								params: { query: { root, ingest: false } },
								body
							}),
						() => undefined
					)
				);
			},
			scan: (datasetId, operationId) =>
				watched(
					settle(() => client.POST('/jobs/ingest', { body: { datasetId, operationId } }), decodeJob)
				)
		},
		preferences: {
			read: () => watched(settle(() => untyped.GET('/keybindings'), decodePreferences)),
			save: (body) =>
				watched(settle(() => untyped.PUT('/keybindings', { body }), decodePreferences))
		},
		conversions: {
			dryRun: (body) =>
				watched(settle(() => client.POST('/jobs/conversion/dry-run', { body }), decodePreview)),
			start: (body) => watched(settle(() => client.POST('/jobs/conversion', { body }), decodeJob))
		}
	};
}

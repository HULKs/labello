/**
 * The dataset's annotation schema as members read it: classes with their
 * colours, and workflows with their kind, classes, review flow, skeleton and
 * instructions. The workspaces need it to name workflows and classes, draw
 * class colours and label keypoints.
 *
 * Source: the legacy `GET /datasets/{id}` route (any role, role-sanitized,
 * images cleared). It is outside the generated contract, like the image
 * routes, so it is decoded here at the trust boundary and only the fields
 * below are kept. The cutover must keep the route or publish a generated
 * replacement.
 */
import { ContractMismatch } from './decode.js';

export interface SchemaClass {
	classId: string;
	name: string;
	color: string;
	description: string | null;
}

export interface SchemaKeypoint {
	name: string;
	required: boolean;
}

export interface SchemaTask {
	taskId: string;
	name: string;
	/** The annotation kind's ID in the capability manifest: `bounding_box`, `skeleton`. */
	kindId: string;
	classIds: string[];
	enabled: boolean;
	/** `approval` when a reviewer must approve submissions. */
	review: 'none' | 'approval';
	skeleton: { keypoints: SchemaKeypoint[]; allowHidden: boolean; allowAbsent: boolean } | null;
	instructions: { title: string; exampleText: string; exampleImages: string[] };
	/** The box workflow a conversion into this workflow is guided by. */
	guideTaskId: string | null;
}

export interface DatasetSchema {
	datasetId: string;
	name: string;
	/** Number of assignments to hold ahead of the displayed one. */
	preloadQueueSize?: number;
	classes: SchemaClass[];
	tasks: SchemaTask[];
	/**
	 * Pose workflows whose points the stored poses are pinned to. `null` on
	 * storage versions that don't pin them.
	 */
	pinnedLayouts: string[] | null;
	/** Explicit absence needs the v4 pose writer, even for an optional slot. */
	supportsNotPresent: boolean;
}

type Json = Record<string, unknown>;

function record(value: unknown, what: string): Json {
	if (typeof value !== 'object' || value === null || Array.isArray(value))
		throw new ContractMismatch(what);
	return value as Json;
}

function text(value: unknown, what: string): string {
	if (typeof value !== 'string') throw new ContractMismatch(what);
	return value;
}

function list(value: unknown, what: string): unknown[] {
	if (!Array.isArray(value)) throw new ContractMismatch(what);
	return value;
}

function decodeTask(value: unknown): SchemaTask {
	const task = record(value, 'dataset task');
	const review = record(task.review, 'dataset task');
	const skeleton =
		task.skeleton === null || task.skeleton === undefined
			? null
			: record(task.skeleton, 'skeleton');
	const instructions =
		task.instructions === undefined || task.instructions === null
			? {}
			: record(task.instructions, 'instructions');
	const migration =
		task.manualBoxGuideMigration === undefined || task.manualBoxGuideMigration === null
			? null
			: record(task.manualBoxGuideMigration, 'conversion');
	return {
		taskId: text(task.taskId, 'dataset task'),
		name: text(task.name, 'dataset task'),
		kindId: text(task.annotationType, 'dataset task'),
		classIds: list(task.classIds, 'dataset task').map((id) => text(id, 'class ID')),
		enabled: task.enabled !== false,
		review: review.workflow === 'approval' ? 'approval' : 'none',
		skeleton: skeleton && {
			keypoints: list(skeleton.keypoints, 'skeleton').map((entry) => {
				const keypoint = record(entry, 'keypoint');
				return { name: text(keypoint.name, 'keypoint'), required: keypoint.required === true };
			}),
			allowHidden: skeleton.allowHidden === true,
			allowAbsent: skeleton.allowAbsent === true
		},
		instructions: {
			title: typeof instructions.title === 'string' ? instructions.title : '',
			exampleText: typeof instructions.exampleText === 'string' ? instructions.exampleText : '',
			exampleImages: Array.isArray(instructions.exampleImages)
				? instructions.exampleImages.filter((entry): entry is string => typeof entry === 'string')
				: []
		},
		guideTaskId: migration ? text(migration.guideTaskId, 'conversion') : null
	};
}

export function decodeDatasetSchema(value: unknown): DatasetSchema {
	const dataset = record(value, 'dataset');
	const depth = dataset.preloadQueueSize;
	if (
		depth !== undefined &&
		(typeof depth !== 'number' || !Number.isInteger(depth) || depth < 1 || depth > 200)
	)
		throw new ContractMismatch('dataset queue size');
	return {
		datasetId: text(dataset.datasetId, 'dataset'),
		name: text(dataset.name, 'dataset'),
		preloadQueueSize: depth,
		classes: list(dataset.labelClasses, 'dataset').map((entry) => {
			const item = record(entry, 'class');
			return {
				classId: text(item.classId, 'class'),
				name: text(item.name, 'class'),
				color: text(item.color, 'class'),
				description: typeof item.description === 'string' ? item.description : null
			};
		}),
		tasks: list(dataset.tasks, 'dataset').map(decodeTask),
		supportsNotPresent: dataset.schemaVersion === 4,
		pinnedLayouts:
			typeof dataset.schemaVersion === 'number' && dataset.schemaVersion >= 4
				? Object.keys(record(dataset.poseTemplates ?? {}, 'dataset'))
				: null
	};
}

export function taskById(schema: DatasetSchema | undefined, taskId: string | undefined) {
	return taskId ? schema?.tasks.find((task) => task.taskId === taskId) : undefined;
}

export function className(schema: DatasetSchema | undefined, classId: string): string | undefined {
	return schema?.classes.find((entry) => entry.classId === classId)?.name;
}

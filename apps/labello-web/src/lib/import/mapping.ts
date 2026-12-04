import type { ImportAuthority, ImportDraft, ImportPlanRequest } from '#lib/api/contract.js';

import { datasetIdProblem } from './folder.js';

/** Where a class's boxes come from. */
export type BoxSource = 'direct' | 'keypoints' | 'omit';
/** Where a class's keypoints come from. */
export type KeypointSource = 'direct' | 'guide' | 'template' | 'omit';

export type PointState = 'visible' | 'hidden' | 'absent';

export interface TemplatePoint {
	state?: PointState;
	name: string;
	/** Position inside the box, 0 to 1. */
	x: number;
	y: number;
}

/** What the user chose for one class of the folder. Unset fields keep the draft's value. */
export interface ClassEdit {
	classId?: string;
	boxesId?: string;
	keypointsId?: string;
	paddingRatio?: number;
	minimumPixels?: number;
	includeHidden?: boolean;
	className?: string;
	color?: string;
	selected?: boolean;
	/** Unset: the authority chosen for the whole import. */
	authority?: ImportAuthority;
	boxes?: BoxSource;
	keypoints?: KeypointSource;
	boxesName?: string;
	keypointsName?: string;
	points?: TemplatePoint[];
}

/** A keypoint's name identifies it, so two can't share one. */
export const repeatedPoint = (points: readonly TemplatePoint[]): string | undefined =>
	points.find((point, index) => points.findIndex((other) => other.name === point.name) !== index)
		?.name;

export type ClassChoice = Required<Omit<ClassEdit, 'authority'>> & { authority?: ImportAuthority };

type Task = ImportPlanRequest['taskMappings'][number];
type Geometry = ImportPlanRequest['geometryMappings'][number];
type Skeleton = ImportPlanRequest['skeletonMappings'][number];

const typeOf = { boxes: 'bounding_box', keypoints: 'skeleton' } as const;

/** The sources the server offers for a class (`transformations` in the draft). */
export function sourcesFor(draft: ImportDraft, key: string) {
	const offered = draft.transformations[key] ?? [];
	const has = (policy: string, geometry?: string) =>
		offered.some(
			(entry) =>
				entry.policy === policy &&
				(!geometry || ('geometry' in entry && entry.geometry === geometry))
		);
	const boxes: BoxSource[] = [];
	const keypoints: KeypointSource[] = [];
	if (has('direct', 'bounding_box')) boxes.push('direct');
	if (has('keypointEnvelope')) boxes.push('keypoints');
	if (boxes.length) boxes.push('omit');
	if (has('direct', 'skeleton')) keypoints.push('direct');
	if (has('manualBoxGuide')) keypoints.push('guide');
	if (has('boxRelativeTemplate')) keypoints.push('template');
	if (keypoints.length) keypoints.push('omit');
	return { boxes, keypoints };
}

const taskOf = (draft: ImportDraft, key: string, type: 'bounding_box' | 'skeleton') =>
	draft.mappings.taskMappings.find(
		(row) => row.sourceCategoryKey === key && row.task.annotationType === type
	);

/** A class as it stands: the draft's mapping with the user's edits on top. */
export function choiceOf(draft: ImportDraft, key: string, edit: ClassEdit = {}): ClassChoice {
	const category = draft.mappings.categoryMappings.find((row) => row.sourceCategoryKey === key);
	const policy = (target: string) =>
		draft.mappings.geometryMappings.find(
			(row) => row.sourceCategoryKey === key && row.targetGeometry === target
		);
	const box = policy('bounding_box');
	const skeleton = policy('skeleton');
	const className = edit.className ?? category?.className ?? key;
	const layout =
		draft.mappings.skeletonMappings.find((row) => row.sourceCategoryKey === key)?.skeleton ??
		taskOf(draft, key, 'skeleton')?.task.skeleton;
	const saved = layout?.keypoints ?? [];
	const defaults = draft.transformations[key]?.find((entry) => entry.policy === 'keypointEnvelope');
	const setting = (...names: string[]) =>
		box?.parameters?.find((entry) => names.includes(entry.name) && 'value' in entry);
	const numberSetting = (fallback: number, ...names: string[]) => {
		const entry = setting(...names);
		return entry && 'value' in entry && typeof entry.value === 'number' ? entry.value : fallback;
	};
	const hidden = setting('includeHidden', 'include_hidden', 'hidden');
	const classId = edit.classId ?? category?.classId ?? key;
	const placed = skeleton?.parameters ?? [];
	// A class that was left out has no rows: it takes the folder's own labels.
	const fresh = !draft.mappings.geometryMappings.some((row) => row.sourceCategoryKey === key);
	const offered = sourcesFor(draft, key);
	const own = (sources: readonly string[]) =>
		fresh && sources.includes('direct') ? ('direct' as const) : ('omit' as const);
	return {
		classId,
		boxesId: taskOf(draft, key, 'bounding_box')?.task.taskId ?? `bounding_box:${classId}`,
		keypointsId: taskOf(draft, key, 'skeleton')?.task.taskId ?? `skeleton:${classId}`,
		paddingRatio: numberSetting(
			defaults?.paddingRatio ?? 0,
			'paddingRatio',
			'padding_ratio',
			'padding'
		),
		minimumPixels: numberSetting(
			defaults?.minimumPixels ?? 1,
			'minimumPixels',
			'minimum_pixels',
			'minPixels',
			'min_pixels'
		),
		includeHidden:
			hidden && 'value' in hidden && typeof hidden.value === 'boolean'
				? hidden.value
				: (defaults?.includeHidden ?? false),
		className,
		color: category?.color ?? '#808080',
		selected: category?.selected ?? false,
		boxes:
			box?.policy === 'direct'
				? 'direct'
				: box?.policy === 'keypoint_envelope_v1'
					? 'keypoints'
					: own(offered.boxes),
		keypoints:
			skeleton?.policy === 'direct'
				? 'direct'
				: skeleton?.policy === 'manual_box_guide_v1'
					? 'guide'
					: skeleton?.policy === 'box_relative_template_v1'
						? 'template'
						: own(offered.keypoints),
		boxesName: taskOf(draft, key, 'bounding_box')?.task.name ?? `${className} boxes`,
		keypointsName: taskOf(draft, key, 'skeleton')?.task.name ?? `${className} keypoints`,
		points: saved.map(({ name }) => {
			const at = placed.find((entry) => entry.name === name);
			return {
				name,
				state: at && 'state' in at ? at.state : 'visible',
				x: at && 'x' in at ? at.x : 0.5,
				y: at && 'y' in at ? at.y : 0.5
			};
		}),
		...edit
	};
}

function newTask(
	key: string,
	classId: string,
	type: 'bounding_box' | 'skeleton',
	name: string
): Task {
	return {
		sourceCategoryKey: key,
		workflowIntent: 'require_approval',
		task: {
			taskId: `${type}:${classId}`,
			name,
			annotationType: type,
			classIds: [classId],
			enabled: true,
			instructions: {
				title: name,
				exampleText: 'Follow the imported dataset definition and project guidance.',
				exampleImages: []
			},
			prelabelConfigIds: [],
			review: { allowReviewerCorrections: false, workflow: 'approval' }
		}
	};
}

/**
 * The plan for the classes as chosen. Only classes that are imported keep a
 * workflow. Returns null when a class needs its source keypoints back and the
 * draft no longer names them: a check without mappings brings them back.
 */
export function buildMappings(
	draft: ImportDraft,
	edits: Record<string, ClassEdit>
): Pick<
	ImportPlanRequest,
	'categoryMappings' | 'taskMappings' | 'geometryMappings' | 'skeletonMappings'
> | null {
	const taskMappings: Task[] = [];
	const geometryMappings: Geometry[] = [];
	const skeletonMappings: Skeleton[] = [];
	const categoryMappings = draft.mappings.categoryMappings.map((row) => {
		const { classId, className, color, selected } = choiceOf(
			draft,
			row.sourceCategoryKey,
			edits[row.sourceCategoryKey]
		);
		return { ...row, classId, className, color, selected };
	});
	for (const { sourceCategoryKey: key, classId, selected } of categoryMappings) {
		if (!selected) continue;
		const choice = choiceOf(draft, key, edits[key]);
		const offered = sourcesFor(draft, key);
		const task = (kind: 'boxes' | 'keypoints', name: string): Task => {
			const known = taskOf(draft, key, typeOf[kind]) ?? newTask(key, classId, typeOf[kind], name);
			return {
				...known,
				task: {
					...known.task,
					taskId: kind === 'boxes' ? choice.boxesId : choice.keypointsId,
					name,
					classIds: [classId]
				}
			};
		};
		const row = (
			source: 'boxes' | 'keypoints',
			target: 'boxes' | 'keypoints',
			policy: Geometry['policy'],
			parameters: Geometry['parameters'] = []
		) =>
			geometryMappings.push({
				sourceCategoryKey: key,
				sourceGeometry: typeOf[source],
				targetGeometry: typeOf[target],
				policy,
				parameters
			});

		const boxes = task('boxes', choice.boxesName);
		if (choice.boxes === 'direct') row('boxes', 'boxes', 'direct');
		else if (choice.boxes === 'keypoints') {
			row('keypoints', 'boxes', 'keypoint_envelope_v1', [
				{ name: 'paddingRatio', value: choice.paddingRatio },
				{ name: 'minimumPixels', value: choice.minimumPixels },
				{ name: 'includeHidden', value: choice.includeHidden }
			]);
		} else if (offered.boxes.includes('direct')) row('boxes', 'boxes', 'omit');
		if (choice.boxes !== 'omit') taskMappings.push(boxes);

		if (choice.keypoints === 'omit') {
			if (offered.keypoints.includes('direct')) row('keypoints', 'keypoints', 'omit');
			continue;
		}
		const keypoints = task('keypoints', choice.keypointsName);
		if (choice.keypoints === 'direct') {
			const known = draft.mappings.skeletonMappings.find(
				(entry) => entry.sourceCategoryKey === key && entry.sourceKeypointNames.length
			);
			if (!known) return null;
			row('keypoints', 'keypoints', 'direct');
			taskMappings.push({
				...keypoints,
				task: { ...keypoints.task, skeleton: known.skeleton, manualBoxGuideMigration: null }
			});
			skeletonMappings.push({ ...known, targetTaskId: keypoints.task.taskId });
			continue;
		}
		const layout =
			draft.mappings.skeletonMappings.find((entry) => entry.sourceCategoryKey === key)?.skeleton ??
			keypoints.task.skeleton;
		const names = new Set(choice.points.map((point) => point.name.trim()));
		const skeleton = {
			allowAbsent: layout?.allowAbsent ?? true,
			allowHidden: layout?.allowHidden ?? true,
			edges: layout?.edges.filter((edge) => names.has(edge.from) && names.has(edge.to)) ?? [],
			keypoints: choice.points.map(({ name }) => ({
				name: name.trim(),
				required: layout?.keypoints.find((point) => point.name === name)?.required ?? false
			}))
		};
		const guided = choice.keypoints === 'guide';
		if (guided) row('boxes', 'keypoints', 'manual_box_guide_v1');
		else
			row(
				'boxes',
				'keypoints',
				'box_relative_template_v1',
				choice.points.map(({ name, x, y, state }) => ({
					name: name.trim(),
					x,
					y,
					state: state ?? 'visible'
				}))
			);
		taskMappings.push({
			...keypoints,
			task: {
				...keypoints.task,
				skeleton,
				review: guided
					? { allowReviewerCorrections: false, workflow: 'approval' }
					: keypoints.task.review,
				manualBoxGuideMigration: guided
					? {
							guideTaskId: boxes.task.taskId,
							allowExclusion: true,
							cardinality: 'exactly_one',
							sequence: 'imported_spatial_order_v1'
						}
					: null
			}
		});
		skeletonMappings.push({
			sourceCategoryKey: key,
			targetTaskId: keypoints.task.taskId,
			skeleton,
			sourceKeypointNames: [],
			namesConfirmed: true
		});
	}
	return { categoryMappings, taskMappings, geometryMappings, skeletonMappings };
}

/** The choices a saved draft stands for, so they outlast the draft they came from. */
export function editsOf(draft: ImportDraft): Record<string, ClassEdit> {
	return Object.fromEntries(
		draft.mappings.categoryMappings.map(({ sourceCategoryKey: key }) => {
			const { authority: _authority, ...choice } = choiceOf(draft, key);
			const authority = draft.classAuthority[key];
			// A class left out has no workflows: importing it again takes the folder's own labels.
			const edit: ClassEdit = choice.selected
				? choice
				: {
						classId: choice.classId,
						className: choice.className,
						color: choice.color,
						selected: false
					};
			return [key, authority ? { ...edit, authority } : edit];
		})
	);
}

/** Validate the selected outputs together. The server applies its configured task limit. */
export function mappingIssues(
	draft: ImportDraft,
	edits: Record<string, ClassEdit>
): Record<string, string> {
	const choices = draft.mappings.categoryMappings
		.map(({ sourceCategoryKey: key }) => ({ key, choice: choiceOf(draft, key, edits[key]) }))
		.filter((row) => row.choice.selected);
	const issues = Object.create(null) as Record<string, string>;
	const classes = new Map<string, string>();
	const workflows = new Map<string, string>();
	function id(key: string, value: string, label: string, owners: Map<string, string>) {
		if (datasetIdProblem(value))
			issues[key] = `Enter a safe ${label} ID (one path segment, maximum 255 bytes).`;
		const previous = owners.get(value);
		if (previous !== undefined)
			issues[previous] = issues[key] = `The ${label} ID “${value}” is used twice.`;
		owners.set(value, key);
	}
	for (const { key, choice: c } of choices) {
		id(key, c.classId, 'class', classes);
		if (!/^#[a-f\d]{6}$/i.test(c.color)) issues[key] = 'Use a six-digit hex color.';
		if (c.boxes !== 'omit') {
			id(key, c.boxesId, 'workflow', workflows);
			if (!c.boxesName.trim()) issues[key] = 'Enter a box workflow name.';
		}
		if (c.keypoints !== 'omit') {
			id(key, c.keypointsId, 'workflow', workflows);
			if (!c.keypointsName.trim()) issues[key] = 'Enter a keypoint workflow name.';
		}
		if (c.boxes === 'keypoints') {
			if (!Number.isFinite(c.paddingRatio) || c.paddingRatio < 0 || c.paddingRatio > 1)
				issues[key] = 'Envelope padding must be between 0 and 1.';
			if (!Number.isInteger(c.minimumPixels) || c.minimumPixels < 1 || c.minimumPixels > 4294967295)
				issues[key] = 'Minimum envelope padding must be a whole number between 1 and 4294967295.';
		}
		if (c.keypoints === 'template') {
			if (!c.points.some((p) => p.state !== 'absent'))
				issues[key] = 'Place at least one visible or hidden template point.';
			if (c.points.some((p) => [p.x, p.y].some((n) => !Number.isFinite(n) || n < 0 || n > 1)))
				issues[key] = 'Template coordinates must be between 0 and 1.';
		}
	}
	return issues;
}

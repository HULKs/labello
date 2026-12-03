import type { ImportAuthority, ImportDraft, ImportPlanRequest } from '#lib/api/contract.js';

/** Where a class's boxes come from. */
export type BoxSource = 'direct' | 'keypoints' | 'omit';
/** Where a class's keypoints come from. */
export type KeypointSource = 'direct' | 'guide' | 'template' | 'omit';

export interface TemplatePoint {
	name: string;
	/** Position inside the box, 0 to 1. */
	x: number;
	y: number;
}

/** What the user chose for one class of the folder. Unset fields keep the draft's value. */
export interface ClassEdit {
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
	const saved = taskOf(draft, key, 'skeleton')?.task.skeleton?.keypoints ?? [];
	const placed = skeleton?.parameters ?? [];
	// A class that was left out has no rows: it takes the folder's own labels.
	const fresh = !draft.mappings.geometryMappings.some((row) => row.sourceCategoryKey === key);
	const offered = sourcesFor(draft, key);
	const own = (sources: readonly string[]) =>
		fresh && sources.includes('direct') ? ('direct' as const) : ('omit' as const);
	return {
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
			return { name, x: at && 'x' in at ? at.x : 0.5, y: at && 'y' in at ? at.y : 0.5 };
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
		const { className, color, selected } = choiceOf(
			draft,
			row.sourceCategoryKey,
			edits[row.sourceCategoryKey]
		);
		return { ...row, className, color, selected };
	});
	for (const { sourceCategoryKey: key, classId, selected } of categoryMappings) {
		if (!selected) continue;
		const choice = choiceOf(draft, key, edits[key]);
		const offered = sourcesFor(draft, key);
		const task = (kind: 'boxes' | 'keypoints', name: string): Task => {
			const known = taskOf(draft, key, typeOf[kind]) ?? newTask(key, classId, typeOf[kind], name);
			return { ...known, task: { ...known.task, name, classIds: [classId] } };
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
			const defaults = (draft.transformations[key] ?? []).find(
				(entry) => entry.policy === 'keypointEnvelope'
			);
			row('keypoints', 'boxes', 'keypoint_envelope_v1', [
				{ name: 'paddingRatio', value: defaults?.paddingRatio ?? 0 },
				{ name: 'minimumPixels', value: defaults?.minimumPixels ?? 1 },
				{ name: 'includeHidden', value: defaults?.includeHidden ?? false }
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
		const skeleton = {
			allowAbsent: true,
			allowHidden: true,
			edges: [],
			keypoints: choice.points.map(({ name }) => ({ name: name.trim(), required: false }))
		};
		const guided = choice.keypoints === 'guide';
		if (guided) row('boxes', 'keypoints', 'manual_box_guide_v1');
		else
			row(
				'boxes',
				'keypoints',
				'box_relative_template_v1',
				choice.points.map(({ name, x, y }) => ({ name: name.trim(), x, y, state: 'visible' }))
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
				: { className: choice.className, color: choice.color, selected: false };
			return [key, authority ? { ...edit, authority } : edit];
		})
	);
}

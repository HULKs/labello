/**
 * A dataset's configuration as plain data: what changed between two versions,
 * how one person's changes reapply on another's, and the checks the client
 * repeats for instant feedback (ADM-08, ADM-20). The server is authoritative.
 */
import type { Configuration, FieldError } from '#lib/api/contract.js';
import { defaultClassColors } from '#lib/design/palette.js';

export type LabelClass = Configuration['labelClasses'][number];
export type Workflow = Configuration['tasks'][number];
export type PoseLayout = NonNullable<Workflow['skeleton']>;
export type SuggestionModel = Configuration['prelabelConfigs'][number];

/** `null` and an absent field mean the same on the wire. */
export function same(a: unknown, b: unknown): boolean {
	if (a === b || ((a ?? null) === null && (b ?? null) === null)) return true;
	if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	if (Array.isArray(a) && a.length !== (b as unknown[]).length) return false;
	const left = a as Record<string, unknown>;
	const right = b as Record<string, unknown>;
	return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) =>
		same(left[key], right[key])
	);
}

const identities = ['classId', 'taskId', 'configId'] as const;
type Entry = Record<string, unknown>;

function identity(entry: unknown): string | undefined {
	if (typeof entry !== 'object' || !entry) return undefined;
	const key = identities.find((name) => name in entry);
	return key && String((entry as Entry)[key]);
}

/** Lists whose entries have an ID merge entry by entry; every other list is one value. */
function keyed(...lists: unknown[]): boolean {
	return (
		lists.every(Array.isArray) &&
		lists.flat().length > 0 &&
		lists.flat().every((entry) => identity(entry) !== undefined)
	);
}

function merged(base: unknown, mine: unknown, theirs: unknown): unknown {
	if (same(mine, base)) return theirs;
	if (same(theirs, base) || same(mine, theirs)) return mine;
	if (keyed(base, mine, theirs)) {
		const of = (list: unknown) =>
			new Map((list as unknown[]).map((entry) => [identity(entry)!, entry]));
		const [before, ours, other] = [of(base), of(mine), of(theirs)];
		const order = [...ours.keys(), ...[...other.keys()].filter((id) => !ours.has(id))];
		return order.flatMap((id) => {
			const kept = merged(before.get(id), ours.get(id), other.get(id));
			return kept === undefined ? [] : [kept];
		});
	}
	const record = (value: unknown) =>
		typeof value === 'object' && value !== null && !Array.isArray(value);
	if (record(base) && record(mine) && record(theirs)) {
		const [before, ours, other] = [base as Entry, mine as Entry, theirs as Entry];
		return Object.fromEntries(
			[...new Set([...Object.keys(ours), ...Object.keys(other)])].flatMap((key) => {
				const value = merged(before[key], ours[key], other[key]);
				return value === undefined ? [] : [[key, value]];
			})
		);
	}
	return mine;
}

/** `mine`, which started from `base`, reapplied on what is saved now. Mine wins a tie. */
export function reapply(
	base: Configuration,
	mine: Configuration,
	current: Configuration
): Configuration {
	const result = merged(base, mine, current) as Configuration;
	return { ...structuredClone(result), expectedRevision: current.expectedRevision };
}

/** One changed field. `path` names it for the string catalogue; the values are for display. */
export interface Change {
	area: 'setting' | 'member' | 'class' | 'workflow' | 'model';
	/** The entry's name, or the person's account ID. Empty for a setting. */
	subject: string;
	/** The field, or `added` / `removed` for the whole entry. */
	field: string;
	before: string;
	after: string;
}

function shown(value: unknown): string {
	if (value === null || value === undefined) return '';
	if (Array.isArray(value)) return value.map(shown).join(', ');
	if (typeof value === 'string') return value;
	if (typeof value !== 'object') return JSON.stringify(value);
	const entry = value as Entry;
	if ('from' in entry && 'to' in entry) return `${shown(entry.from)}–${shown(entry.to)}`;
	if (typeof entry.name === 'string') return entry.name + (entry.required ? '*' : '');
	return Object.values(entry).map(shown).filter(Boolean).join(' · ');
}

function entryChanges(
	area: Change['area'],
	before: readonly Entry[],
	after: readonly Entry[]
): Change[] {
	const id = (entry: Entry) => identity(entry)!;
	const old = new Map(before.map((entry) => [id(entry), entry]));
	const next = new Map(after.map((entry) => [id(entry), entry]));
	const changes: Change[] = [];
	for (const key of new Set([...old.keys(), ...next.keys()])) {
		const [left, right] = [old.get(key), next.get(key)];
		const subject = String(((right ?? left)!.name as string | undefined) || key);
		if (!left || !right) {
			const field = left ? 'removed' : 'added';
			changes.push({ area, subject, field, before: '', after: '' });
			continue;
		}
		for (const field of new Set([...Object.keys(left), ...Object.keys(right)])) {
			if (same(left[field], right[field])) continue;
			changes.push({
				area,
				subject,
				field,
				before: shown(left[field]),
				after: shown(right[field])
			});
		}
	}
	const order = (list: readonly Entry[]) =>
		list.map(id).filter((key) => old.has(key) && next.has(key));
	if (!same(order(before), order(after)))
		changes.push({
			area,
			subject: '',
			field: 'order',
			before: shown(before.map((entry) => entry.name)),
			after: shown(after.map((entry) => entry.name))
		});
	return changes;
}

const settings = [
	'name',
	'imageRoots',
	'preloadQueueSize',
	'historyDepth',
	'maxPendingOverviews',
	'switchDwell',
	'boundingBoxVisibility'
] as const;

/** Every field that differs, in the order the admin sections show them. */
export function changesBetween(before: Configuration, after: Configuration): Change[] {
	const changes: Change[] = [];
	for (const field of settings) {
		if (same(before[field], after[field])) continue;
		changes.push({
			area: 'setting',
			subject: '',
			field,
			before: shown(before[field]),
			after: shown(after[field])
		});
	}
	for (const user of new Set([...Object.keys(before.members), ...Object.keys(after.members)])) {
		const [left, right] = [before.members[user] ?? [], after.members[user] ?? []];
		if (same(left.toSorted(), right.toSorted())) continue;
		changes.push({
			area: 'member',
			subject: user,
			field: 'roles',
			before: left.join(' '),
			after: right.join(' ')
		});
	}
	return [
		...changes,
		...entryChanges('class', before.labelClasses, after.labelClasses),
		...entryChanges('workflow', before.tasks, after.tasks),
		...entryChanges('model', before.prelabelConfigs, after.prelabelConfigs)
	];
}

/** Inclusive ranges the server enforces for the queue and visibility settings. */
export const ranges = {
	preloadQueueSize: [1, 200],
	historyDepth: [0, 100],
	maxPendingOverviews: [1, 100_000],
	switchDwell: [1, 32]
} as const;

function relativePath(value: string): boolean {
	return (
		!!value &&
		value === value.trim() &&
		!value.includes('\\') &&
		value.split('/').every((part) => part !== '' && part !== '..')
	);
}

/** The checks the client repeats, at the server's own paths and with its codes. */
export function problems(config: Configuration): FieldError[] {
	const found: FieldError[] = [];
	const add = (path: string, code: string, params: Record<string, string> = {}) =>
		found.push({ path, code, params });
	const required = (path: string, value: string) => {
		if (!value.trim()) add(path, 'required');
	};
	const within = (path: string, value: unknown, [min, max]: readonly [number, number]) => {
		const number = value === '' || value === null ? NaN : Number(value);
		if (!Number.isInteger(number) || number < min || number > max)
			add(path, 'outOfRange', { min: String(min), max: String(max) });
	};

	required('name', config.name);
	if (!config.imageRoots.some((root) => root.trim())) add('imageRoots', 'required');
	config.imageRoots.forEach((root, index) => {
		if (!relativePath(root)) add(`imageRoots[${index}]`, 'invalidPath');
	});
	within('preloadQueueSize', config.preloadQueueSize, ranges.preloadQueueSize);
	within('historyDepth', config.historyDepth, ranges.historyDepth);
	within('switchDwell', config.switchDwell, ranges.switchDwell);
	if ((config.maxPendingOverviews ?? null) !== null)
		within('maxPendingOverviews', config.maxPendingOverviews, ranges.maxPendingOverviews);
	const overlap = config.boundingBoxVisibility.iouThreshold as number | null;
	if (overlap === null || !(overlap >= 0 && overlap <= 1))
		add('boundingBoxVisibility.iouThreshold', 'outOfRange', { min: '0', max: '1' });

	config.labelClasses.forEach((entry, index) => {
		required(`labelClasses[${index}].name`, entry.name);
		if (!/^#[0-9a-f]{6}$/i.test(entry.color))
			add(`labelClasses[${index}].color`, 'classColor.syntax');
	});
	config.tasks.forEach((task, index) => {
		const path = `tasks[${index}]`;
		required(`${path}.name`, task.name);
		if (task.enabled && !task.classIds.length) add(`${path}.classIds`, 'invalidClassCount');
		required(`${path}.instructions.title`, task.instructions.title);
		task.instructions.exampleImages.forEach((image, at) => {
			if (!relativePath(image)) add(`${path}.instructions.exampleImages[${at}]`, 'invalidPath');
		});
		if (task.annotationType !== 'skeleton') return;
		const points = task.skeleton?.keypoints ?? [];
		if (!points.length) add(`${path}.skeleton.keypoints`, 'required');
		points.forEach((point, at) => {
			const name = `${path}.skeleton.keypoints[${at}].name`;
			if (!point.name.trim()) add(name, 'required');
			else if (points.findIndex((other) => other.name === point.name) < at)
				add(name, 'duplicateName');
		});
	});
	for (const [user, roles] of Object.entries(config.members))
		if (roles.includes('adjudicator')) add(`members[${JSON.stringify(user)}]`, 'unsupportedRole');
	return found;
}

/** The workflows whose points can't change; `null` if none can be, `undefined` while unknown. */
export type Pins = readonly string[] | null | undefined;

/** Whether a saved pose workflow's points may not be edited, or not yet. */
export function locked(saved: Workflow | undefined, pins: Pins): boolean {
	if (saved?.annotationType !== 'skeleton' || pins === null) return false;
	return !pins || pins.includes(saved.taskId);
}

/**
 * Staged changes to points that recorded poses depend on. The controls don't
 * offer them, but restored and reapplied changes may still carry them.
 */
export function pinProblems(saved: Configuration, staged: Configuration, pins: Pins): FieldError[] {
	const code = pins ? 'pinned' : 'pinUnknown';
	return saved.tasks.flatMap((task) => {
		if (!locked(task, pins)) return [];
		const index = staged.tasks.findIndex((entry) => entry.taskId === task.taskId);
		const params: Record<string, string> = { taskId: task.taskId, name: task.name };
		if (index < 0) return [{ path: 'tasks', code, params }];
		const { annotationType, skeleton } = staged.tasks[index]!;
		return same([annotationType, skeleton], [task.annotationType, task.skeleton])
			? []
			: [{ path: `tasks[${index}].skeleton`, code, params }];
	});
}

export type ConfigurationSection = 'overview' | 'people' | 'schema' | 'automation' | 'images';

/** The admin section that edits the field at a server path. */
export function sectionOf(path: string): ConfigurationSection {
	if (path.startsWith('members')) return 'people';
	if (path.startsWith('labelClasses') || path.startsWith('tasks')) return 'schema';
	if (path.startsWith('imageRoots')) return 'images';
	return path === 'name' ? 'overview' : 'automation';
}

export function valueAt(config: unknown, path: string): unknown {
	const keys = [...path.matchAll(/\["((?:[^"\\]|\\.)*)"\]|\[(\d+)\]|([^.[\]]+)/g)].map(
		(match) => match[1] ?? match[2] ?? match[3]!
	);
	return keys.reduce<unknown>((value, key) => (value as Entry | undefined)?.[key], config);
}

/** A directory-safe ID from a name, unused among `taken`. */
export function newId(name: string, taken: readonly string[]): string {
	const base =
		name
			.normalize('NFKD')
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 64) || 'item';
	for (let count = 1; ; count += 1) {
		const id = count === 1 ? base : `${base}-${count}`;
		if (!taken.includes(id)) return id;
	}
}

/** The first default colour no class uses. The server checks the distance on save. */
export function nextColor(classes: readonly LabelClass[]): string {
	const used = classes.map((entry) => entry.color.toLowerCase());
	return (
		defaultClassColors.find((color) => !used.includes(color)) ??
		defaultClassColors[classes.length % defaultClassColors.length]!
	);
}

export function newWorkflow(
	config: Configuration,
	owner: LabelClass,
	annotationType: Workflow['annotationType'],
	copy: { name: string; instructions: string }
): Workflow {
	return {
		taskId: newId(
			`${owner.classId} ${annotationType === 'skeleton' ? 'pose' : 'boxes'}`,
			config.tasks.map((task) => task.taskId)
		),
		name: copy.name,
		annotationType,
		classIds: [owner.classId],
		instructions: { title: copy.name, exampleText: copy.instructions, exampleImages: [] },
		skeleton:
			annotationType === 'skeleton'
				? { keypoints: [], edges: [], allowHidden: true, allowAbsent: true }
				: null,
		reviewWorkflow: 'approval',
		prelabelConfigIds: [],
		manualBoxGuideMigration: null,
		enabled: true
	};
}

interface PointEnd {
	edge: PoseLayout['edges'][number];
	side: 'from' | 'to';
}

/** The connection ends at a point. While two points share its name they are the other one's. */
export function pointEnds(layout: PoseLayout, index: number): PointEnd[] {
	const name = layout.keypoints[index]?.name;
	if (layout.keypoints.filter((point) => point.name === name).length !== 1) return [];
	return layout.edges.flatMap((edge) =>
		(['from', 'to'] as const).flatMap((side) => (edge[side] === name ? [{ edge, side }] : []))
	);
}

/**
 * Renaming a point keeps its connections. `ends` are the ones it had when the
 * edit began, so passing through another point's name on the way loses none.
 */
export function renamePoint(
	layout: PoseLayout,
	index: number,
	name: string,
	ends = pointEnds(layout, index)
): void {
	layout.keypoints[index]!.name = name;
	for (const { edge, side } of ends) edge[side] = name;
}

export function removePoint(layout: PoseLayout, index: number): void {
	const [gone] = layout.keypoints.splice(index, 1);
	if (!gone || layout.keypoints.some((point) => point.name === gone.name)) return;
	layout.edges = layout.edges.filter((edge) => edge.from !== gone.name && edge.to !== gone.name);
}

/** How a positional mapping marks an output class that isn't used. */
const ignored = '-';

/** Removing a class unlinks it. A workflow left without a class can't stay enabled. */
export function removeClass(config: Configuration, classId: string): void {
	config.labelClasses = config.labelClasses.filter((entry) => entry.classId !== classId);
	for (const task of config.tasks) {
		if (!task.classIds.includes(classId)) continue;
		task.classIds = task.classIds.filter((id) => id !== classId);
		if (!task.classIds.length) task.enabled = false;
	}
	for (const { yolo } of config.prelabelConfigs) {
		if (yolo?.classMappings)
			yolo.classMappings = yolo.classMappings.filter((mapping) => mapping.classId !== classId);
		// Older models map by position, which has to stay.
		if (yolo?.classIds) yolo.classIds = yolo.classIds.map((id) => (id === classId ? ignored : id));
	}
}

/** What removing a class would change besides the class, by name. */
export function classRemoval(config: Configuration, classId: string) {
	const after = structuredClone(config);
	removeClass(after, classId);
	const changed = config.tasks.flatMap((task, at) =>
		same(task, after.tasks[at])
			? []
			: [{ task, disabled: task.enabled && !after.tasks[at]!.enabled }]
	);
	const names = (disabled: boolean) =>
		changed
			.filter((entry) => entry.disabled === disabled)
			.map(({ task }) => task.name || task.taskId);
	return {
		disabled: names(true),
		unlinked: names(false),
		models: config.prelabelConfigs
			.filter((model, at) => !same(model, after.prelabelConfigs[at]))
			.map((model) => model.name || model.configId)
	};
}

/** Removing a workflow clears the conversions it guides. */
export function removeWorkflow(config: Configuration, taskId: string): void {
	config.tasks = config.tasks.filter((task) => task.taskId !== taskId);
	for (const task of config.tasks)
		if (task.manualBoxGuideMigration?.guideTaskId === taskId) task.manualBoxGuideMigration = null;
}

/** The dataset class a model's output class stands for, in either saved form. */
export function mappedClass(
	spec: NonNullable<SuggestionModel['yolo']>,
	modelClassId: number
): string | undefined {
	const id =
		spec.classMappings?.find((mapping) => mapping.modelClassId === modelClassId)?.classId ||
		spec.classIds?.[modelClassId];
	return id && id !== ignored ? id : undefined;
}

/** Whether a workflow can take its suggestions from `model` (docs/prelabels.md). */
export function suits(model: SuggestionModel, task: Workflow): boolean {
	const spec = model.yolo;
	if (!spec) return false;
	const mapped = [
		...(spec.classIds ?? []),
		...(spec.classMappings ?? []).map((mapping) => mapping.classId)
	];
	const points = spec.keypoints ?? [];
	return (
		task.classIds.every((id) => mapped.includes(id)) &&
		(task.annotationType === 'bounding_box'
			? !points.length
			: points.length > 0 &&
				same(
					points,
					task.skeleton?.keypoints.map((point) => point.name)
				))
	);
}

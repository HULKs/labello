/**
 * What a draft holds for one work item, whatever the pass or role (decision
 * 13, New task types). The coordinator stores, saves, restores and confirms
 * this value; it never looks inside beyond equality and the intent it maps to.
 *
 * - Objects pass: the one object's geometry, `EditorGeometry` itself (box or
 *   pose). A box keeps the exact shape package 29 stored.
 * - Overview pass: the changes to the image's objects, relative to the
 *   versions the projection carried.
 * - Review: the reviewer's proposal, changes plus an optional comment.
 */
import type {
	EditorChange,
	EditorGeometry,
	ObjectSource,
	ReviewChange,
	WorkKind,
	WorkspaceItem
} from '#lib/api/contract.js';
import type { Size } from '#lib/canvas/geometry.js';

export type OverviewContent = { kind: 'overview'; changes: EditorChange[] };
export type ReviewContent = { kind: 'review'; changes: ReviewChange[]; comment: string | null };
export type WorkContent = EditorGeometry | OverviewContent | ReviewContent;

export function isGeometry(content: WorkContent): content is EditorGeometry {
	return content.kind === 'box' || content.kind === 'pose';
}

/** Key order independent JSON, so equal values always compare equal. */
export function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
	if (value && typeof value === 'object') {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, entry]) => entry !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(',')}}`;
	}
	return JSON.stringify(value ?? null);
}

export function sameContent(a: WorkContent, b: WorkContent): boolean {
	if (a.kind === 'box' && b.kind === 'box') {
		return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
	}
	return canonical(a) === canonical(b);
}

/**
 * Whether two contents draw the same: a review's comment is text beside the
 * canvas, so typing one never reloads the editor or clears its undo history.
 */
export function drawsSame(a: WorkContent, b: WorkContent): boolean {
	if (a.kind === 'review' && b.kind === 'review') {
		return canonical(a.changes) === canonical(b.changes);
	}
	return sameContent(a, b);
}

/**
 * `content` on top of a newer projection: its changes expect the versions now
 * on screen. A change to an object that is gone is dropped.
 */
export function onto(content: WorkContent, item: WorkspaceItem): WorkContent {
	const editor = item.editor;
	if (item.editor?.conversion && item.variant === 'overview' && content.kind === 'overview')
		return content;
	if (!editor || (content.kind !== 'overview' && content.kind !== 'review')) return content;
	const change = (entry: EditorChange): EditorChange[] => {
		if (entry.kind === 'add') return [entry];
		const now = editor.annotations.find(({ annotationId }) => annotationId === entry.annotationId);
		return now ? [{ ...entry, expectedVersion: now.version }] : [];
	};
	if (content.kind === 'overview') return { ...content, changes: content.changes.flatMap(change) };
	return {
		...content,
		changes: content.changes.flatMap((entry): ReviewChange[] => {
			if (entry.kind === 'annotation')
				return change(entry.change).map((next) => ({ kind: 'annotation', change: next }));
			const now = editor.review?.dispositions.find(
				({ objectGroupId }) => objectGroupId === entry.objectGroupId
			);
			return now ? [{ ...entry, expectedVersion: now.version }] : [];
		})
	};
}

/** A plain copy, also of reactive state (which `structuredClone` refuses). */
export function cloneContent<T extends WorkContent>(content: T): T {
	return JSON.parse(JSON.stringify(content)) as T;
}

/**
 * The one identity a decision is about: what is drawn on screen, not what the
 * coordinator happens to hold. `WorkCanvas` reports it once it has drawn an
 * item on that item's own decoded picture. Decisions are enabled only while
 * it matches the current work item, and the coordinator refuses any other.
 */
export interface Displayed {
	datasetId: string;
	imageId: string;
	assignmentId: string;
	/** `baselineOf` the projection that was drawn. */
	baseline: string;
	/** The decoded image's original size, which all geometry is drawn in. */
	original: Size;
}

/** `value` without `keys`. */
function without<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
	const rest = { ...value };
	for (const key of keys) delete rest[key];
	return rest;
}

/**
 * What a decision on `item` acknowledges: everything the server sent for the
 * screen. Only the fields named here are left out, so whatever a later scene
 * draws is covered without a change here. They are the revision and lease,
 * which reserving a neighbouring object moves, what those allow, and the
 * user's own draft, which the coordinator compares as `WorkContent`.
 */
export function baselineOf(item: WorkspaceItem): string {
	const { editor } = item;
	return canonical({
		...without(item, 'revision', 'generation', 'writable'),
		// A conversion command on Overview is tied to this exact displayed lease and revision.
		...(item.variant === 'overview' &&
			editor?.conversion &&
			!editor.review && { lease: [item.generation, item.revision] }),
		editor: editor && {
			...without(editor, 'draft', 'history', 'capabilities', 'blocked'),
			review:
				editor.review &&
				without(
					editor.review,
					// The work revision again.
					'targetToken',
					'operations',
					'changes',
					'comment',
					'draftSequence',
					'proposal'
				)
		}
	});
}

/**
 * The committed content, with its versions, that changes on this device are
 * relative to. An Objects pass is about one object, so others' work on the
 * same image never separates a device record from it.
 */
export function editSource(item: WorkspaceItem): WorkspaceItem['source'] {
	const guide = item.editor?.guide;
	return (
		item.source ??
		(guide && item.variant === 'overview'
			? { kind: 'migration', objectGroupId: guide.disposition.objectGroupId }
			: null)
	);
}

function versionOf(item: WorkspaceItem): string {
	const { editor } = item;
	const source = editSource(item);
	if (!editor) return canonical([source ?? null, null]);
	const guide = editor.guide ?? null;
	const about = new Set<string>();
	if (source?.kind === 'annotation') about.add(source.annotationId);
	if (source?.kind === 'prelabel') about.add(source.suggestionId);
	if (source?.kind === 'migration' && guide) {
		about.add(guide.outputId);
		const { status } = guide.disposition;
		if (status.kind === 'annotated') about.add(status.annotationId);
	}
	return canonical([
		source ?? null,
		editor.annotations.filter((entry) => !source || about.has(entry.annotationId)),
		editor.suggestions.filter((entry) => !source || about.has(entry.suggestionId)),
		guide,
		...(editor.review && !source && editor.conversion ? [editor.conversion.guides] : []),
		editor.review?.dispositions ?? null,
		editor.template ?? null
	]);
}

export interface ItemContent {
	/** What the server committed: the baseline a confirmation's edit is relative to. */
	original: WorkContent;
	/** What the server holds now: its draft, or the committed content. */
	server: WorkContent;
	/**
	 * The committed state the content is relative to: the object's persisted
	 * version in an Objects pass, `versionOf` the projection where the content
	 * is a change list or a converted box's pose.
	 */
	version: number | string | null;
}

/** An empty pose of the pinned template: every slot unanswered. */
export function emptyPose(item: WorkspaceItem): EditorGeometry | undefined {
	const template = item.editor?.template;
	if (!template) return undefined;
	return {
		kind: 'pose',
		templateRevision: template.revision,
		slots: template.keypoints.map(() => ({ state: 'unanswered' as const }))
	};
}

/**
 * The draftable content of a work item, or `undefined` when the projection
 * holds nothing this build can edit (no editor, a missing source object).
 */
export function itemContent(item: WorkspaceItem, kind: WorkKind): ItemContent | undefined {
	const editor = item.editor;
	if (!editor) return undefined;
	if (kind === 'review') {
		const review = editor.review;
		if (!review) return undefined;
		return {
			original: { kind: 'review', changes: [], comment: null },
			server: { kind: 'review', changes: [...review.changes], comment: review.comment ?? null },
			version: versionOf(item)
		};
	}
	const source = editSource(item);
	if (!source) {
		const original: OverviewContent = { kind: 'overview', changes: [] };
		const draft = editor.draft;
		return {
			original,
			server:
				draft?.kind === 'overview' ? { kind: 'overview', changes: [...draft.changes] } : original,
			version: versionOf(item)
		};
	}
	let original: EditorGeometry | undefined;
	let version: number | string | null = null;
	if (source.kind === 'annotation') {
		const annotation = editor.annotations.find(
			(entry) => entry.annotationId === source.annotationId
		);
		if (annotation) {
			original = annotation.geometry;
			version = annotation.version;
		}
	} else if (source.kind === 'prelabel') {
		original = editor.suggestions.find(
			(entry) => entry.suggestionId === source.suggestionId
		)?.geometry;
	} else {
		// A conversion guide: the skeleton already saved for it, or an empty pose.
		const guide = editor.guide;
		const disposition = guide?.disposition.status;
		const saved =
			disposition?.kind === 'annotated'
				? editor.annotations.find((entry) => entry.annotationId === disposition.annotationId)
				: undefined;
		if (saved) {
			original = saved.geometry;
		} else {
			original = emptyPose(item);
		}
		version = versionOf(item);
	}
	if (!original) return undefined;
	const draft = editor.draft;
	const server = draft?.kind === 'object' ? draft.geometry : original;
	return { original: cloneContent(original), server: cloneContent(server), version };
}

/** The object a device record is about: the source object, or the whole image. */
export function objectOf(source: ObjectSource | null | undefined): string | undefined {
	if (!source) return 'image';
	switch (source.kind) {
		case 'annotation':
			return `annotation:${source.annotationId}`;
		case 'prelabel':
			return `prelabel:${source.suggestionId}`;
		case 'migration':
			return `migration:${source.objectGroupId}`;
	}
}

/**
 * The server content a device record is relative to (`DraftRecord.base`).
 * A box keeps package 29's format, so records written before still restore.
 */
export function baseFingerprint(
	source: ObjectSource | null | undefined,
	version: number | string | null,
	server: WorkContent
): string {
	if (server.kind === 'box' && source) {
		return JSON.stringify([source, version, [server.x, server.y, server.width, server.height]]);
	}
	return JSON.stringify([source ?? null, version, canonical(server)]);
}

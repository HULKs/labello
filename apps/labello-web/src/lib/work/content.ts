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

/** A plain copy, also of reactive state (which `structuredClone` refuses). */
export function cloneContent<T extends WorkContent>(content: T): T {
	return JSON.parse(JSON.stringify(content)) as T;
}

export interface ItemContent {
	/** What the server committed: the baseline a confirmation's edit is relative to. */
	original: WorkContent;
	/** What the server holds now: its draft, or the committed content. */
	server: WorkContent;
	/** The persisted version of the object, for an Objects pass annotation. */
	version: number | null;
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
			version: null
		};
	}
	const source = item.source;
	if (!source) {
		const original: OverviewContent = { kind: 'overview', changes: [] };
		const draft = editor.draft;
		return {
			original,
			server:
				draft?.kind === 'overview' ? { kind: 'overview', changes: [...draft.changes] } : original,
			version: null
		};
	}
	let original: EditorGeometry | undefined;
	let version: number | null = null;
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
			version = saved.version;
		} else {
			original = emptyPose(item);
		}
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
	version: number | null,
	server: WorkContent
): string {
	if (server.kind === 'box' && source) {
		return JSON.stringify([source, version, [server.x, server.y, server.width, server.height]]);
	}
	return JSON.stringify([source ?? null, version, canonical(server)]);
}

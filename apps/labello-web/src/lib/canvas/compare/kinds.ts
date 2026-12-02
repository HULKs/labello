/**
 * Per-kind comparison (decision 06 REV-11, F9): each geometry kind registers
 * how it decodes for drawing and how it describes a change in words. The
 * scene and the renderer know no kind; a geometry the registry does not know
 * is listed as changed but never drawn or reinterpreted.
 */
import type { EditorGeometry } from '#lib/api/contract.js';
import { comparison as copy, pose as poseCopy } from '#lib/strings/en.js';
import { fromWireBox, pixelSize, type Rect, type Size } from '../geometry.js';
import { poseFromWire } from '../tools/pose/codec.js';
import { hasPoint, type PoseSlot } from '../tools/pose/model.js';
import { poseProgress, type PoseTemplate, type TemplateLookup } from '../tools/pose/template.js';

export interface DecodeContext {
	original: Size;
	templates: TemplateLookup;
}

export type DrawableGeometry =
	{ kind: 'box'; rect: Rect } | { kind: 'pose'; template: PoseTemplate; slots: PoseSlot[] };

/** Words for one object's change: shown in the change list and read by screen readers. */
export interface ChangeWords {
	/** Compact, with arrows and units: "Height 186 → 202 px". */
	detail: string;
	/** The same in full words: "height from 186 to 202 pixels". */
	spoken: string;
}

export interface ComparisonKind {
	geometry: EditorGeometry['kind'];
	decode(geometry: EditorGeometry, context: DecodeContext): DrawableGeometry | undefined;
	/** `before` undefined: added. `after` undefined: removed. */
	describe(
		before: DrawableGeometry | undefined,
		after: DrawableGeometry | undefined,
		context: DecodeContext
	): ChangeWords;
	/** What Refocus brings into view. */
	bounds(geometry: DrawableGeometry): Rect | undefined;
}

const round = Math.round;

function boxWords(rect: Rect): ChangeWords {
	const size = pixelSize(rect);
	return {
		detail: copy.box.at(size.width, size.height, round(rect.x), round(rect.y)),
		spoken: copy.box.spokenAt(size.width, size.height, round(rect.x), round(rect.y))
	};
}

export const boxComparison: ComparisonKind = {
	geometry: 'box',
	decode(geometry, { original }) {
		if (geometry.kind !== 'box') return undefined;
		const rect = fromWireBox(geometry, original);
		return rect ? { kind: 'box', rect } : undefined;
	},
	describe(before, after) {
		const a = before?.kind === 'box' ? before.rect : undefined;
		const b = after?.kind === 'box' ? after.rect : undefined;
		if (!a && b) return boxWords(b);
		if (a && !b) return boxWords(a);
		if (!a || !b) return { detail: '', spoken: '' };
		const fields = [
			['left', round(a.x), round(b.x)],
			['top', round(a.y), round(b.y)],
			['width', round(a.width), round(b.width)],
			['height', round(a.height), round(b.height)]
		] as const;
		const changed = fields.filter(([, from, to]) => from !== to);
		if (!changed.length) return { detail: copy.box.unchanged, spoken: copy.box.unchanged };
		return {
			detail: changed.map(([field, from, to]) => copy.box.field(field, from, to)).join(', '),
			spoken: changed.map(([field, from, to]) => copy.box.spokenField(field, from, to)).join(', ')
		};
	},
	bounds(geometry) {
		return geometry.kind === 'box' ? geometry.rect : undefined;
	}
};

/** At most this many point changes are named; the rest are counted. */
const namedPointChanges = 3;

export const poseComparison: ComparisonKind = {
	geometry: 'pose',
	decode(geometry, { original, templates }) {
		if (geometry.kind !== 'pose') return undefined;
		const decoded = poseFromWire(geometry, templates, original);
		return decoded ? { kind: 'pose', template: decoded.template, slots: decoded.slots } : undefined;
	},
	describe(before, after) {
		const a = before?.kind === 'pose' ? before : undefined;
		const b = after?.kind === 'pose' ? after : undefined;
		const single = a ?? b;
		if (!single) return { detail: '', spoken: '' };
		if (!a || !b) {
			const progress = poseProgress(single.template, single.slots);
			const text = copy.pose.points(progress.answered, progress.total);
			return { detail: text, spoken: text };
		}
		if (a.template.revision !== b.template.revision)
			return { detail: copy.pose.template, spoken: copy.pose.template };
		const detail: string[] = [];
		const spoken: string[] = [];
		b.template.slots.forEach((spec, index) => {
			const from = a.slots[index] ?? { state: 'unanswered' as const };
			const to = b.slots[index] ?? { state: 'unanswered' as const };
			if (from.state !== to.state) {
				const fromName = poseCopy.stateNames[from.state];
				const toName = poseCopy.stateNames[to.state];
				detail.push(copy.pose.state(spec.label, fromName, toName));
				spoken.push(copy.pose.spokenState(spec.label, fromName, toName));
			} else if (hasPoint(from) && hasPoint(to)) {
				const distance = Math.hypot(to.point.x - from.point.x, to.point.y - from.point.y);
				if (distance > 0) {
					const shown = Math.max(1, round(distance));
					detail.push(copy.pose.moved(spec.label, shown));
					spoken.push(copy.pose.spokenMoved(spec.label, shown));
				}
			}
		});
		if (!detail.length) return { detail: copy.box.unchanged, spoken: copy.box.unchanged };
		const extra = detail.length - namedPointChanges;
		const cut = <T>(list: T[]) => list.slice(0, namedPointChanges);
		const more = extra > 0 ? [copy.pose.more(extra)] : [];
		return {
			detail: [...cut(detail), ...more].join(', '),
			spoken: [...cut(spoken), ...more].join(', ')
		};
	},
	bounds(geometry) {
		if (geometry.kind !== 'pose') return undefined;
		const points = geometry.slots.flatMap((slot) => (hasPoint(slot) ? [slot.point] : []));
		if (!points.length) return undefined;
		const xs = points.map((point) => point.x);
		const ys = points.map((point) => point.y);
		const x = Math.min(...xs);
		const y = Math.min(...ys);
		return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
	}
};

export const comparisonKinds: readonly ComparisonKind[] = [boxComparison, poseComparison];

export function comparisonKind(
	geometry: EditorGeometry,
	kinds: readonly ComparisonKind[] = comparisonKinds
): ComparisonKind | undefined {
	return kinds.find((kind) => kind.geometry === geometry.kind);
}

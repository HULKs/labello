import type { PoseTemplateRead, PoseTemplateUpdate } from '#lib/api/contract.js';
import { same, type PoseLayout } from './configuration.js';
type Point = PoseLayout['keypoints'][number] & {
	origin?: string;
	label?: string;
	description?: string | null;
	color?: string | null;
};
export type TemplateLayout = Omit<PoseLayout, 'keypoints'> & { keypoints: Point[] };

export function editableLayout(read: PoseTemplateRead): TemplateLayout | undefined {
	const revision = read.history.revisions.at(-1);
	if (!revision || revision.templateId !== read.currentPin.templateId) return;
	return {
		...structuredClone(revision.layout),
		keypoints: revision.layout.keypoints.map((point) => ({
			...point,
			origin: point.name,
			...(Object.hasOwn(read.history.presentation, point.name)
				? read.history.presentation[point.name]
				: {})
		}))
	};
}

export function templateChange(
	read: PoseTemplateRead,
	draft: TemplateLayout
): { problem?: string; change?: PoseTemplateUpdate['change'] } {
	const old = read.history.revisions.at(-1)!.layout;
	const names = draft.keypoints.map((p) => p.name);
	if (!names.length || names.some((n) => !n.trim()) || new Set(names).size !== names.length)
		return { problem: 'Give each point a unique, nonempty name.' };
	const retired = new Set(
		read.history.mappings.flatMap((m) =>
			Object.entries(m.previous)
				.filter(([id, d]) => d.kind === 'drop' || d.slot !== id)
				.map(([id]) => id)
		)
	);
	if (names.some((n) => retired.has(n)))
		return { problem: 'Choose a new name. A previous revision retired this point ID.' };
	const layout = {
		allowHidden: draft.allowHidden,
		allowAbsent: draft.allowAbsent,
		edges: draft.edges.map((e) => ({ ...e })),
		keypoints: draft.keypoints.map(({ name, required }) => ({ name, required }))
	};
	const presentation: PoseTemplateRead['history']['presentation'] = Object.create(
		null
	) as PoseTemplateRead['history']['presentation'];
	for (const point of draft.keypoints) {
		if (point.label !== undefined || point.description || point.color)
			presentation[point.name] = {
				label: point.label ?? point.name,
				description: point.description ?? null,
				color: point.color ?? null
			};
	}
	if (same(old, layout))
		return same(read.history.presentation, presentation)
			? {}
			: { change: { kind: 'presentation', presentation } };
	if (draft.edges.some((e) => e.from === e.to || !names.includes(e.from) || !names.includes(e.to)))
		return { problem: 'Choose two different existing points for each connection.' };
	const previous = Object.fromEntries(
		old.keypoints.map(({ name }) => {
			const next = draft.keypoints.find((p) => p.origin === name);
			return [name, next ? { kind: 'keep' as const, slot: next.name } : { kind: 'drop' as const }];
		})
	);
	if (
		old.keypoints.some(
			({ name }) =>
				names.includes(name) && !draft.keypoints.some((p) => p.origin === name && p.name === name)
		)
	)
		return { problem: 'Keep an existing point ID on its original row, or choose a new ID.' };
	return {
		change: {
			kind: 'revision',
			layout,
			presentation,
			previous,
			added: draft.keypoints.filter((p) => p.origin === undefined).map((p) => p.name)
		}
	};
}

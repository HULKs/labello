import { sameContent, type WorkContent } from './content.js';
import type {
	AnnotationEditor,
	AnnotationIntent,
	StatisticsSummary,
	WorkspaceItem
} from '#lib/api/contract.js';

export function workflowFocus(summary: StatisticsSummary | undefined, datasetId: string) {
	if (summary?.scope !== datasetId || summary.scoringStatus !== 'supported') return;
	const focus = summary.data.datasets.find((row) => row.datasetId === datasetId)?.stats
		.scoringFocus;
	if (
		!focus?.taskId ||
		typeof focus.boostPercent !== 'number' ||
		!Number.isFinite(focus.boostPercent) ||
		focus.boostPercent <= 0
	)
		return;
	const rule = focus.ruleVersion ?? 1;
	const pass = focus.pass ?? undefined;
	if (rule === 3) {
		if (pass !== 'objects' && pass !== 'overview') return;
	} else if ((rule !== 1 && rule !== 2) || pass !== undefined) return;
	const start = Date.parse(focus.startsAt);
	const end = Date.parse(focus.endsAt);
	const sampled = Date.parse(summary.sampledAt);
	if (!Number.isFinite(sampled) || !(start < end)) return;
	return { taskId: focus.taskId, pass, percent: focus.boostPercent, start, end, sampled };
}

type FocusWindow = NonNullable<ReturnType<typeof workflowFocus>>;

/** Use elapsed local time with the server sample; the end of an interval is exclusive. */
export function observeFocus(
	window: FocusWindow | undefined,
	received: number | undefined,
	show: (active: FocusWindow | undefined) => void,
	refresh: () => void
) {
	let timer: ReturnType<typeof setTimeout>;
	function update() {
		if (!window || received === undefined) {
			show(undefined);
			return;
		}
		const now = window.sampled + Math.max(0, Date.now() - received);
		show(now >= window.start && now < window.end ? window : undefined);
		const boundary = now < window.start ? window.start : window.end;
		if (now < boundary) timer = setTimeout(update, Math.min(2147483647, boundary - now));
		else if (window.sampled < window.end) refresh();
	}
	update();
	return () => clearTimeout(timer);
}

/** Match only current, visible boxes. Overview may show more than one source pose. */
export function companionsFor(item: WorkspaceItem) {
	const { source, editor } = item;
	if (editor?.kindId !== 'bounding_box' || (source && source.kind !== 'annotation')) return [];
	const boxes = new Map(
		editor.annotations
			.filter(
				(entry) =>
					entry.geometry.kind === 'box' && (!source || entry.annotationId === source.annotationId)
			)
			.map((box) => [box.annotationId, box])
	);
	return (editor.companionGuides ?? []).flatMap((guide) => {
		const box = boxes.get(guide.boxAnnotationId);
		return box && box.version === guide.boxVersion ? [{ guide, box }] : [];
	});
}

/** An ordinary confirmation must settle every derived box offered for this item. */
export function pendingCompanions(item: WorkspaceItem, local: WorkContent | undefined) {
	return companionsFor(item).filter(({ box }) => {
		if (local?.kind === 'overview')
			return !local.changes.some(
				(change) =>
					change.kind !== 'add' &&
					change.annotationId === box.annotationId &&
					change.expectedVersion === box.version &&
					(change.kind === 'remove' || !sameContent(change.geometry, box.geometry))
			);
		return !local || sameContent(local, box.geometry);
	});
}

export function predictionConfidence(item: WorkspaceItem | undefined) {
	const source = item?.source;
	if (source?.kind !== 'prelabel') return;
	return item?.editor?.suggestions.find((entry) => entry.suggestionId === source.suggestionId)
		?.confidence;
}

export type ConversionImage = NonNullable<AnnotationEditor['conversion']>;
export type ConversionAction = Extract<
	AnnotationIntent,
	{ kind: 'revisitGuide' | 'reconcileCompanion' }
>;

export function revisit(guide: ConversionImage['guides'][number]): ConversionAction | undefined {
	if (guide.disposition.status.kind !== 'excluded' && guide.disposition.status.kind !== 'annotated')
		return;
	return {
		kind: 'revisitGuide',
		objectGroupId: guide.disposition.objectGroupId,
		expectedDispositionVersion: guide.disposition.version
	};
}

export function reconcile(
	discovery: ConversionImage['discoveries'][number]
): Extract<ConversionAction, { kind: 'reconcileCompanion' }> | undefined {
	if (discovery.companion === 'derived') return;
	if (discovery.boxAnnotationId && discovery.boxVersion == null) return;
	if (
		!discovery.boxAnnotationId &&
		(discovery.boxVersion != null || discovery.companion !== 'missing')
	)
		return;
	return {
		kind: 'reconcileCompanion',
		annotationId: discovery.annotationId,
		expectedSkeletonVersion: discovery.version,
		expectedBoxVersion: discovery.boxVersion ?? null
	};
}

/** Match the exact consequence still offered on this displayed image. */
export function offersConversionAction(editor: AnnotationEditor, action: ConversionAction) {
	if (!editor.capabilities.includes(action.kind) || !editor.conversion) return false;
	if (action.kind === 'revisitGuide') {
		const guide = editor.conversion.guides.find(
			(guide) => guide.disposition.objectGroupId === action.objectGroupId
		);
		return (
			!!guide && !!revisit(guide) && guide.disposition.version === action.expectedDispositionVersion
		);
	}
	const discovery = editor.conversion.discoveries.find(
		(entry) => entry.annotationId === action.annotationId
	);
	const offered = discovery && reconcile(discovery);
	return (
		!!offered &&
		offered.expectedBoxVersion === action.expectedBoxVersion &&
		offered.expectedSkeletonVersion === action.expectedSkeletonVersion
	);
}

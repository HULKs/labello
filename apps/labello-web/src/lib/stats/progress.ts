import type { ActionCounts, DatasetProgress, ProgressSample } from '#lib/api/contract.js';
import type { CompletionCounts } from '#lib/design/completion.js';

/** What the progress read can show now: the newest sample, and whether a scan is running. */
export interface ProgressView {
	sample: ProgressSample | null;
	/** A scan is running; `sample` is the previous one, if any. */
	updating: boolean;
	/** The last scan failed; `sample` is the previous one, if any. */
	unavailable: boolean;
}

export function progressView(progress: DatasetProgress | undefined): ProgressView {
	if (!progress) return { sample: null, updating: true, unavailable: false };
	if (progress.status === 'ready')
		return { sample: progress.sample, updating: false, unavailable: false };
	return {
		sample: progress.previous ?? null,
		updating: progress.status === 'building',
		unavailable: progress.status === 'unavailable'
	};
}

/** Images with `left` workflows still open; the last bucket is three or more. */
export function remainingBuckets(sample: ProgressSample): { left: 1 | 2 | 3; images: number }[] {
	const at = (index: number) => sample.remainingHistogram[index] ?? 0;
	const threeOrMore = sample.remainingHistogram.slice(3).reduce((sum, count) => sum + count, 0);
	return [
		{ left: 1, images: at(1) },
		{ left: 2, images: at(2) },
		{ left: 3, images: threeOrMore }
	];
}

/** Keep every indexed image in the denominator, including those outside the ramp. */
export function completionCounts(sample: ProgressSample): CompletionCounts {
	const [one, two, three] = remainingBuckets(sample);
	return {
		indexed: sample.indexedImages,
		unknown: sample.unknownImages,
		unconfigured: sample.noEnabledWorkflows,
		done0: sample.completeImages,
		done1: one?.images ?? 0,
		done2: two?.images ?? 0,
		done3: three?.images ?? 0,
		out: sample.outsideFullCoverage
	};
}

/** Whole percent of fully labeled images, hidden when either count is zero (docs/api.md). */
export function completePercent(sample: ProgressSample): number | null {
	if (!sample.completeImages || !sample.indexedImages) return null;
	return Math.floor((sample.completeImages / sample.indexedImages) * 100);
}

export interface BlockerRow extends ActionCounts {
	workflowId: string;
	name: string;
	images: number;
}

/** Workflows that are the only one left on some image, most images first. */
export function blockerRows(
	sample: ProgressSample,
	nameOf: (workflowId: string) => string
): BlockerRow[] {
	return Object.entries(sample.lastBlockers)
		.map(([workflowId, counts]) => ({
			workflowId,
			name: nameOf(workflowId),
			...counts,
			images: counts.needsLabeling + counts.needsReview + counts.preparation + counts.repair
		}))
		.filter((row) => row.images > 0)
		.sort((a, b) => b.images - a.images || a.name.localeCompare(b.name));
}

export function blockerTotals(rows: readonly BlockerRow[]): ActionCounts & { images: number } {
	const total = { needsLabeling: 0, needsReview: 0, preparation: 0, repair: 0, images: 0 };
	for (const row of rows) {
		total.needsLabeling += row.needsLabeling;
		total.needsReview += row.needsReview;
		total.preparation += row.preparation;
		total.repair += row.repair;
		total.images += row.images;
	}
	return total;
}

/**
 * How the image count moved since the last sample this view showed, so a
 * changed denominator is explained rather than looking like lost progress.
 */
export function denominatorChange(
	before: ProgressSample | null,
	after: ProgressSample | null
): { from: number; to: number } | null {
	if (!before || !after || before.indexedImages === after.indexedImages) return null;
	return { from: before.indexedImages, to: after.indexedImages };
}

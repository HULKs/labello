/**
 * Completeness encoding shared by the touchline, the progress histogram and
 * the per-image grid (design-system.md, Completeness ramp). Contrast with the surface increases
 * toward completion. Outside coverage is hatched. Unknown has a dotted outline.
 */
export type WorkflowsLeft = 0 | 1 | 2 | 3 | 'out' | 'unknown';

export interface CompletionImage {
	/** Stable key, for example the image ID. */
	id: string;
	/** What people call the image: `0142`. */
	label: string;
	left: WorkflowsLeft;
	/** All outstanding work on this image is review. */
	reviewOnly?: boolean;
	/** One extra clause for the accessible name: `Robot pose needs review`. */
	detail?: string;
}

export interface CompletionCell {
	id: string;
	/** First and last image of the cell; equal for a single image. */
	first: CompletionImage;
	last: CompletionImage;
	count: number;
	left: WorkflowsLeft;
	reviewOnly: boolean;
	detail?: string;
}

/** Above this many images a cell stands for a bucket of consecutive images. */
export const maxGridCells = 2400;

/** Severity for a bucket's worst state: unknown first, then most work left. */
function severity(left: WorkflowsLeft): number {
	if (left === 'unknown') return 5;
	if (left === 'out') return -1;
	return left;
}

export function completionCells(
	images: readonly CompletionImage[],
	limit = maxGridCells
): CompletionCell[] {
	const size = Math.max(1, Math.ceil(images.length / limit));
	const cells: CompletionCell[] = [];
	for (let start = 0; start < images.length; start += size) {
		const bucket = images.slice(start, start + size);
		const first = bucket[0] as CompletionImage;
		const last = bucket.at(-1) as CompletionImage;
		const worst = bucket.reduce((a, b) => (severity(b.left) > severity(a.left) ? b : a));
		const reviewOnly = bucket.every((image) => image.left === 0 || image.reviewOnly === true);
		cells.push({
			id: size === 1 ? first.id : `${first.id}…${last.id}`,
			first,
			last,
			count: bucket.length,
			left: worst.left,
			reviewOnly: reviewOnly && worst.left !== 0 && typeof worst.left === 'number',
			detail: size === 1 ? first.detail : undefined
		});
	}
	return cells;
}

export interface CompletionCounts {
	indexed: number;
	unknown: number;
	unconfigured: number;
	done0: number;
	done1: number;
	done2: number;
	done3: number;
	out: number;
}

export const rampOrder = ['done0', 'done1', 'done2', 'done3', 'out'] as const;

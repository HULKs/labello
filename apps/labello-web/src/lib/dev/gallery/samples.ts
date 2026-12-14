import type { CompletionCounts, CompletionImage, WorkflowsLeft } from '#lib/design/completion.js';
import { createRendererPalette } from '#lib/design/palette.js';

/** Disposable sample content for the development gallery. No real dataset data. */
export const samplePalette = createRendererPalette([
	{ id: 'ball', name: 'Ball', color: '#FF9A2E' },
	{ id: 'robot', name: 'Robot', color: '#FF5FD2' },
	{ id: 'goal-post', name: 'Goal post', color: '#FFE45C' },
	{ id: 'penalty-spot', name: 'Penalty spot', color: '#7CCBFF' },
	{ id: 'referee', name: 'Referee' },
	{ id: 'corner-flag', name: 'Corner flag' },
	{ id: 'center-mark', name: 'Center mark' },
	{ id: 'line-crossing', name: 'Line crossing' }
]);

export const sampleCounts: CompletionCounts = {
	done0: 94,
	done1: 58,
	done2: 40,
	done3: 28,
	indexed: 240,
	unknown: 2,
	unconfigured: 0,
	out: 18
};

/** 240 images whose states sum to the sample counts, in a stable shuffled order. */
export const sampleImages: CompletionImage[] = (() => {
	const pool: WorkflowsLeft[] = [
		...Array<WorkflowsLeft>(sampleCounts.done0).fill(0),
		...Array<WorkflowsLeft>(sampleCounts.done1).fill(1),
		...Array<WorkflowsLeft>(sampleCounts.done2).fill(2),
		...Array<WorkflowsLeft>(sampleCounts.done3).fill(3),
		...Array<WorkflowsLeft>(sampleCounts.out).fill('out'),
		...Array<WorkflowsLeft>(sampleCounts.unknown).fill('unknown')
	];
	// Earlier images are further along, as in a dataset labelled in order.
	const ordered = pool
		.map((left, index) => ({
			left,
			key: (index * 7919) % 240,
			weight: left === 'out' ? 2 : left === 'unknown' ? 2.5 : left
		}))
		.toSorted((a, b) => a.weight * 80 + a.key / 3 - (b.weight * 80 + b.key / 3));
	return ordered.map((entry, index) => {
		const label = String(index + 1).padStart(4, '0');
		const reviewOnly = entry.left === 1 && index % 3 === 0;
		return {
			id: `img-${label}`,
			label,
			left: entry.left,
			reviewOnly,
			detail: reviewOnly ? 'Robot pose needs review' : undefined
		};
	});
})();

export interface WorkflowRow {
	name: string;
	kind: string;
	left: number;
	review: number;
	done: number;
}

export const workflowRows: WorkflowRow[] = [
	{ name: 'Ball boxes', kind: 'Bounding box', left: 31, review: 12, done: 197 },
	{ name: 'Robot boxes', kind: 'Bounding box', left: 22, review: 9, done: 209 },
	{ name: 'Robot pose', kind: 'Skeleton', left: 58, review: 24, done: 158 },
	{ name: 'Goal post boxes', kind: 'Bounding box', left: 9, review: 3, done: 228 },
	{ name: 'Penalty spot boxes', kind: 'Bounding box', left: 6, review: 1, done: 233 }
];

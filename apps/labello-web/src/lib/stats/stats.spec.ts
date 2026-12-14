import { createQueryClient } from '#lib/query.js';
import { ApiError } from '#lib/api/errors.js';
import { statsQuery } from './queries.js';
import { describe, expect, it } from 'vitest';
import {
	recordedDatasetProgress,
	type DatasetProgress,
	type ProgressSample
} from '#lib/api/contract.js';
import {
	firstDay,
	calendarDays,
	historyValue,
	historyStepAt,
	stairs,
	type Series
} from './history.js';
import { addDays, rangeEnding, untilUtcMidnight } from './activity.js';
import {
	blockerRows,
	blockerTotals,
	completePercent,
	completionCounts,
	denominatorChange,
	progressView,
	remainingBuckets
} from './progress.js';
import { acceptanceShare, exactPoints } from './ranking.js';

const recorded = recordedDatasetProgress as unknown as DatasetProgress[];

function sample(overrides: Partial<ProgressSample> = {}): ProgressSample {
	return {
		revision: '7',
		sampledAt: '2026-06-02T09:58:00Z',
		indexedImages: 240,
		enabledWorkflows: 5,
		completeImages: 94,
		outsideFullCoverage: 6,
		unknownImages: 0,
		noEnabledWorkflows: 0,
		remainingHistogram: [94, 58, 51, 20, 11],
		nextActionBreakdown: {
			labelingOnly: 80,
			reviewOnly: 40,
			mixed: 20,
			waitingForPreparation: 0,
			needsRepair: 0
		},
		lastBlockers: {
			'skeleton:robot': { needsLabeling: 15, needsReview: 9, preparation: 0, repair: 0 },
			'bounding_box:ball': { needsLabeling: 12, needsReview: 5, preparation: 0, repair: 0 },
			'bounding_box:goal': { needsLabeling: 0, needsReview: 0, preparation: 0, repair: 0 }
		},
		...overrides
	};
}

describe('progress', () => {
	it('keeps the previous sample while the recorded server rebuilds or fails', () => {
		expect(progressView(recorded[0])).toEqual({ sample: null, updating: true, unavailable: false });
		expect(progressView(recorded[2]).sample?.revision).toBe('1');
		expect(progressView(recorded[2]).updating).toBe(true);
		const failed = progressView(recorded[4]);
		expect(failed).toMatchObject({ updating: false, unavailable: true });
		expect(failed.sample?.completeImages).toBe(1);
	});

	it('buckets three or more workflows left and matches the touchline ramp', () => {
		const ready = sample();
		expect(remainingBuckets(ready)).toEqual([
			{ left: 1, images: 58 },
			{ left: 2, images: 51 },
			{ left: 3, images: 31 }
		]);
		expect(completionCounts(ready)).toEqual({
			indexed: 240,
			unknown: 0,
			unconfigured: 0,
			done0: 94,
			done1: 58,
			done2: 51,
			done3: 31,
			out: 6
		});
		expect(completionCounts(sample({ indexedImages: 243, unknownImages: 3 }))).toMatchObject({
			indexed: 243,
			unknown: 3,
			done0: 94
		});
		expect(
			completionCounts(
				sample({
					indexedImages: 2,
					completeImages: 0,
					enabledWorkflows: 0,
					noEnabledWorkflows: 2,
					remainingHistogram: [],
					outsideFullCoverage: 0
				})
			)
		).toMatchObject({
			indexed: 2,
			unconfigured: 2,
			done0: 0
		});
	});

	it('hides the percentage when either count is zero', () => {
		expect(completePercent(sample())).toBe(39);
		expect(completePercent(sample({ completeImages: 0 }))).toBeNull();
		expect(completePercent(sample({ indexedImages: 0, completeImages: 0 }))).toBeNull();
	});

	it('floors only the final percentage, including exact whole percent boundaries', () => {
		for (const [completeImages, indexedImages, percent] of [
			[29, 50, 58],
			[57, 100, 57],
			[1, 201, 0],
			[2, 3, 66],
			[49, 50, 98],
			[50, 50, 100]
		] as const) {
			expect(completePercent(sample({ completeImages, indexedImages }))).toBe(percent);
		}
	});

	it('orders last blockers by images and drops empty workflows', () => {
		const rows = blockerRows(sample(), (id) => id.split(':')[1] ?? id);
		expect(rows.map((row) => [row.name, row.images])).toEqual([
			['robot', 24],
			['ball', 17]
		]);
		expect(blockerTotals(rows)).toMatchObject({ images: 41, needsLabeling: 27, needsReview: 14 });
	});

	it('explains a changed denominator only when the image count moved', () => {
		expect(denominatorChange(sample(), sample({ completeImages: 95 }))).toBeNull();
		expect(denominatorChange(sample(), sample({ indexedImages: 260 }))).toEqual({
			from: 240,
			to: 260
		});
	});
});

describe('ranking values', () => {
	it('shows signed hundredths as exact points', () => {
		expect(exactPoints(2800)).toBe('28.00');
		expect(exactPoints(-5)).toBe('−0.05');
		expect(exactPoints(123456789)).toBe('1,234,567.89');
	});

	it('never rounds an acceptance share up to a whole', () => {
		expect(acceptanceShare(9999, 10000)).toBe('99.9%');
		expect(acceptanceShare(1, 3)).toBe('33.3%');
		expect(acceptanceShare(0, 0)).toBeNull();
	});
});

describe('UTC ranges', () => {
	it('ends a range on the server day and crosses months', () => {
		expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
		expect(rangeEnding('2026-06-02', '7')).toEqual({ start: '2026-05-27', end: '2026-06-02' });
		expect(rangeEnding('2026-06-02', '365').start).toBe('2025-06-03');
	});

	it('revalidates just after the next UTC midnight', () => {
		expect(untilUtcMidnight(new Date('2026-06-02T23:59:00Z'))).toBe(61_000);
	});
});

describe('history periods and sparse server series', () => {
	it('matches inclusive calendar-month and leap-year ranking bounds', () => {
		expect(firstDay('month', '2025-03-31')).toBe('2025-03-01');
		expect(firstDay('year', '2024-02-29')).toBe('2023-03-01');
		expect(firstDay('week', '2025-01-03')).toBe('2024-12-28');
		expect(firstDay('overall', '2026-04-04')).toBe('2026-01-01');
	});
	it('uses the same opening, close and right-edge intervals as the plot', () => {
		expect(stairs([0, 1], 1, 0)).toBe('M0 114 H300 V6 H600');
		expect([0, 0.05, 0.499, 0.5, 1].map((x) => historyStepAt(x, 2))).toEqual([0, 0, 0, 1, 1]);
		expect([0, 0.249, 0.25, 0.499, 0.5, 0.749, 0.75, 1].map((x) => historyStepAt(x, 4))).toEqual([
			0, 0, 1, 1, 2, 2, 3, 3
		]);
	});
	it('keeps quiet dates and the opening balance, including unrated days and negative displayed scores', () => {
		const opening = { day: '', labeled: 5, reviewed: 0, accepted: 0, rejected: 0, score: null };
		const daily = { ...opening, day: '2026-06-02', labeled: 2, accepted: 1 };
		const series: Series = {
			opening,
			openingDisplayedScore: -3,
			totalActivity: 2,
			days: [{ daily, cumulative: { ...daily, labeled: 7 }, displayedScore: 1, activityLevel: 4 }]
		};
		const days = calendarDays(series, '2026-06-01', '2026-06-03');
		expect(
			days.map((d) => [d.daily.labeled, d.cumulative.labeled, d.activityLevel, d.displayedScore])
		).toEqual([
			[0, 5, 0, -3],
			[2, 7, 4, 1],
			[0, 7, 0, 1]
		]);
		expect(days.map((d) => historyValue('acceptance', d.cumulative, d.displayedScore))).toEqual([
			null,
			100,
			100
		]);
		expect(stairs([null, -3, 1], 1, -3)).toBe('M200 114 H400 V6 H600');
	});
});

describe('membership refusals', () => {
	it.each([401, 403, 404])(
		'cancels older samples only for the refused account and dataset on %s',
		async (status) => {
			const client = createQueryClient();
			const read = (user: string, dataset: string) =>
				statsQuery(user, dataset, ['progress'], () => Promise.resolve(7));
			const own = read('one', 'first');
			const neighbor = read('one', 'second');
			const other = read('two', 'first');
			const aggregate = (user: string) =>
				statsQuery(user, null, ['summary'], () => Promise.resolve(7), 'both');
			const all = aggregate('one');
			const otherAll = aggregate('two');
			for (const query of [own, neighbor, other, all, otherAll]) await client.fetchQuery(query);
			let release!: () => void;
			const pending = new Promise<void>((resolve) => {
				release = resolve;
			});
			let inFlight!: AbortSignal;
			const late = client.fetchQuery(
				statsQuery('one', 'first', ['progress'], async (signal) => {
					inFlight = signal;
					await pending;
					return 8;
				})
			);
			const lateAll = client.fetchQuery({
				...all,
				queryFn: async () => {
					await pending;
					return 8;
				}
			});
			const denial = statsQuery('one', 'first', ['summary'], () =>
				Promise.reject(new ApiError({ kind: 'unexpected', status }))
			);
			expect(await client.fetchQuery(denial)).toBeNull();
			release();
			expect(inFlight.aborted).toBe(true);
			expect(await late).toBeNull();
			expect(await lateAll).toBeNull();
			for (const query of [own, all]) {
				expect(client.getQueryData(query.queryKey)).toBeNull();
				expect(await client.fetchQuery(query)).toBe(7);
			}
			for (const query of [neighbor, other, otherAll]) {
				expect(client.getQueryData(query.queryKey)).toBe(7);
			}
			client.clear();
		}
	);
});

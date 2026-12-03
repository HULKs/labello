import type { StatisticsPeriod, StatisticsChart, StatisticsRanking } from '#lib/api/contract.js';
import type { Resources } from '#lib/api/resources.js';
import { unwrap } from '#lib/api/errors.js';
import { addDays } from './activity.js';

export function firstDay(period: StatisticsPeriod, day: string) {
	if (period === 'overall') return day.slice(0, 4) + '-01-01';
	if (period === 'today') return day;
	if (period === 'week') return addDays(day, -6);
	const date = new Date(day + 'T00:00:00Z');
	const n = date.getUTCDate();
	date.setUTCDate(1);
	date.setUTCMonth(date.getUTCMonth() - { month: 1, quarter: 3, year: 12 }[period]);
	const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
	date.setUTCDate(Math.min(last, n) + 1);
	return date.toISOString().slice(0, 10);
}

type RankedPerson = NonNullable<StatisticsRanking['data']>['rows'][number];
export async function readRoster(
	stats: Resources['stats'],
	datasetId: string | null,
	metric: HistoryMetric,
	period: StatisticsPeriod,
	day: string,
	signal: AbortSignal
) {
	const rows: RankedPerson[] = [];
	const ids = new Set<string>();
	let total: number | undefined;
	do {
		signal.throwIfAborted();
		const result = unwrap(
			await stats.rankings({ datasetId, metric, period, offset: rows.length, limit: 200 }, signal)
		);
		if (result.scope !== (datasetId ?? 'across accessible datasets') || result.serverDay !== day)
			throw new Error('Ranking scope changed');
		const page = result.data;
		if (!page) return null;
		if (total !== undefined && total !== page.total) throw new Error('Ranking changed');
		total = page.total;
		for (const row of page.rows) {
			if (ids.has(row.userId)) throw new Error('Ranking changed');
			ids.add(row.userId);
			rows.push(row);
		}
		if (rows.length > total || (!page.rows.length && rows.length < total))
			throw new Error('Incomplete ranking');
	} while (rows.length < total);
	return rows;
}
export type HistoryMetric = 'score' | 'labeled' | 'reviewed' | 'acceptance';
export type Series = NonNullable<StatisticsChart['data']['series']>;

/** Own all chart requests until even the canceled siblings of a failed read have settled. */
export class ContributorHistoryReader {
	#active?: AbortController;
	#drained: Promise<void> = Promise.resolve();

	constructor(private readonly stats: Resources['stats']) {}

	cancel() {
		this.#active?.abort();
	}

	read(
		subjects: readonly string[],
		query: { datasetId: string | null; start: string; end: string },
		serverDay: string,
		metric: HistoryMetric,
		querySignal: AbortSignal
	): Promise<Series[]> {
		this.cancel();
		const controller = new AbortController();
		this.#active = controller;
		const signal = AbortSignal.any([controller.signal, querySignal]);
		const result = this.#drained.then(async () => {
			const series: Series[] = [];
			for (let i = 0; i < subjects.length; i += 4) {
				signal.throwIfAborted();
				const requests = subjects.slice(i, i + 4).map(async (userId) => {
					const sample = unwrap(await this.stats.chart({ ...query, userId }, signal));
					if (
						sample.scope !== (query.datasetId ?? 'across accessible datasets') ||
						sample.serverDay !== serverDay ||
						!sample.data.series ||
						(metric === 'score' && sample.scoringStatus !== 'supported')
					)
						throw new Error('History unavailable');
					return {
						...sample.data.series,
						days: calendarDays(sample.data.series, query.start, query.end)
					};
				});
				try {
					series.push(...(await Promise.all(requests)));
				} catch (error) {
					controller.abort();
					await Promise.allSettled(requests);
					throw error;
				}
			}
			signal.throwIfAborted();
			return series;
		});
		// The next selection waits for transport cleanup even if its predecessor failed.
		this.#drained = result.then(
			() => undefined,
			() => undefined
		);
		return result;
	}
}

/** The wire can omit quiet dates. Keep the server's last cumulative value until the next event. */
export function calendarDays(series: Series, start: string, end: string): Series['days'] {
	const recorded = new Map(series.days.map((entry) => [entry.daily.day, entry]));
	let cumulative = series.opening;
	let displayedScore = series.openingDisplayedScore;
	const days: Series['days'] = [];
	for (let day = start; day <= end; day = addDays(day, 1)) {
		const entry = recorded.get(day);
		if (entry) {
			days.push(entry);
			cumulative = entry.cumulative;
			displayedScore = entry.displayedScore;
		} else
			days.push({
				daily: { day, labeled: 0, reviewed: 0, accepted: 0, rejected: 0, score: null },
				cumulative,
				displayedScore,
				activityLevel: 0
			});
	}
	return days;
}
export function historyValue(
	metric: HistoryMetric,
	entry: Series['opening'],
	score: number | null | undefined
) {
	if (metric === 'score') return score ?? null;
	if (metric === 'acceptance')
		return entry.accepted + entry.rejected > 0
			? (100 * entry.accepted) / (entry.accepted + entry.rejected)
			: null;
	return entry[metric];
}

/** One horizontal interval per sample, including the opening balance and final close. */
export function historyStepAt(fraction: number, samples: number) {
	return Math.min(samples - 1, Math.max(0, Math.floor(fraction * samples)));
}

export function stairs(values: (number | null)[], maximum: number, minimum: number) {
	let path = '',
		started = false;
	values.forEach((value, i) => {
		if (value === null) {
			started = false;
			return;
		}
		const x = (600 * i) / values.length;
		const y = 114 - (108 * (value - minimum)) / Math.max(1, maximum - minimum);
		path += started ? ' H' + x + ' V' + y : ' M' + x + ' ' + y;
		started = true;
	});
	return (path + (started ? ' H600' : '')).trim();
}

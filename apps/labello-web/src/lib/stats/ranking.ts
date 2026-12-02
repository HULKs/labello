import type { RankingMetric, StatisticsPeriod } from '#lib/api/contract.js';

export const metrics: readonly RankingMetric[] = [
	'score',
	'labeled',
	'reviewed',
	'acceptance',
	'streak'
];
export const periods: readonly StatisticsPeriod[] = [
	'today',
	'week',
	'month',
	'quarter',
	'year',
	'overall'
];

/** Signed score hundredths as exact points: `2800` → `28.00`, `-5` → `−0.05`. */
export function exactPoints(hundredths: number): string {
	const sign = hundredths < 0 ? '−' : '';
	const absolute = Math.abs(hundredths);
	const whole = Math.floor(absolute / 100).toLocaleString('en-US');
	return `${sign}${whole}.${String(absolute % 100).padStart(2, '0')}`;
}

/** An exact acceptance share to one decimal, rounded down so 99.96 % never reads 100 %. */
export function acceptanceShare(accepted: number, decisions: number): string | null {
	if (decisions <= 0) return null;
	const tenths = Math.floor((accepted * 1000) / decisions);
	return `${Math.floor(tenths / 10)}.${tenths % 10}%`;
}

/** Pages of `limit` rows; `offset` of the page that holds a 1-based row. */
export function pageOffset(page: number, limit: number): number {
	return Math.max(0, page) * limit;
}

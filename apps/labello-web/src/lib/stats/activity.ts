/** UTC calendar arithmetic for the activity reads, which take inclusive UTC days. */

export function addDays(day: string, days: number): string {
	const date = new Date(`${day}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
}

export type ActivityRange = '7' | '30' | '90' | '365';
export const activityRanges: readonly ActivityRange[] = ['7', '30', '90', '365'];

/** The inclusive range of `days` UTC days ending on the server's day. */
export function rangeEnding(
	serverDay: string,
	days: ActivityRange
): { start: string; end: string } {
	return { start: addDays(serverDay, 1 - Number(days)), end: serverDay };
}

/** The UTC day of `now`, used until the server has said which day it is. */
export function utcDay(now: Date): string {
	return now.toISOString().slice(0, 10);
}

/** Milliseconds until the next UTC midnight, so reads revalidate on rollover. */
export function untilUtcMidnight(now: Date): number {
	const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
	return Math.max(1_000, next - now.getTime() + 1_000);
}

import { expect, it } from 'vitest';
import type { StatisticsChart, StatisticsRanking, WorkspaceHeader } from './contract.js';
import chart from '../../../../../crates/labello-contract/fixtures/statistics-chart.json';
import header from '../../../../../crates/labello-contract/fixtures/statistics-header.json';
import ranking from '../../../../../crates/labello-contract/fixtures/statistics-ranking.json';

it('reads exact ranks and cumulative balances from the Rust fixtures', () => {
	const personal = header satisfies WorkspaceHeader;
	expect(personal.confirmedAnnotationItems).toBe(40);
	expect(personal.serverDay).toBe('2026-06-02');
	const page = ranking satisfies StatisticsRanking;
	const history = chart satisfies StatisticsChart;
	expect(page.data.rows[0]?.rank).toBe(3);
	expect(page.data.podium).toHaveLength(3);
	expect(page.data.additionalTied).toBe(1);
	expect(history.data.series.opening.score.labeling).toBe(10000);
	expect(history.data.series.days[0]?.daily.score.deductions).toBe(1200);
	expect(history.data.series.days[0]?.displayedScore).toBe(93);
});

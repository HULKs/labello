import { http, HttpResponse, type HttpHandler } from 'msw';
import type {
	ActionCounts,
	DatasetProgress,
	ProgressSample,
	RankingMetric,
	StatisticsChart,
	StatisticsRanking,
	StatisticsSummary
} from '#lib/api/contract.js';
import { statusOf, worldWorkflows, type WorldDataset } from './data-world.js';

/**
 * Synthetic statistics for the scenario server: whole-image progress derived
 * from the same workflow statuses Inspect shows, a leaderboard with a tie on
 * the podium, and daily activity. Every name and value is invented.
 */

const api = (path: string) => `*/api${path}`;
const serverDay = '2026-06-02';
const sampledAt = '2026-06-02T09:58:00Z';

export interface StatsOptions {
	datasets: WorldDataset[];
	/** The first three progress reads are still counting; the next adds 20 images. */
	progressBuilding?: boolean;
	/** Scores were recorded under a scoring version this server can't read. */
	unsupportedScoring?: boolean;
}

/** Every 40th image has an excluded workflow, so it is outside full coverage. */
const outside = (index: number) => index % 40 === 39;

export function progressSample(dataset: WorldDataset, images = dataset.images): ProgressSample {
	const histogram = [0, 0, 0, 0];
	const lastBlockers: Record<string, ActionCounts> = {};
	let out = 0;
	const next = {
		labelingOnly: 0,
		reviewOnly: 0,
		mixed: 0,
		waitingForPreparation: 0,
		needsRepair: 0
	};
	for (let index = 0; index < images; index += 1) {
		if (outside(index)) {
			out += 1;
			continue;
		}
		const open = worldWorkflows
			.map((workflow, position) => ({ workflow, status: statusOf(index, position) }))
			.filter((entry) => entry.status !== 'completed');
		histogram[open.length] = (histogram[open.length] ?? 0) + 1;
		if (!open.length) continue;
		const review = open.filter((entry) => entry.status === 'submitted').length;
		if (review === open.length) next.reviewOnly += 1;
		else if (review) next.mixed += 1;
		else next.labelingOnly += 1;
		if (open.length === 1) {
			const only = open[0]!;
			const row = (lastBlockers[only.workflow.taskId] ??= {
				needsLabeling: 0,
				needsReview: 0,
				preparation: 0,
				repair: 0
			});
			if (only.status === 'submitted') row.needsReview += 1;
			else row.needsLabeling += 1;
		}
	}
	return {
		revision: String(images),
		sampledAt,
		indexedImages: images,
		enabledWorkflows: worldWorkflows.length,
		completeImages: histogram[0] ?? 0,
		outsideFullCoverage: out,
		unknownImages: 0,
		noEnabledWorkflows: 0,
		remainingHistogram: histogram,
		nextActionBreakdown: next,
		lastBlockers
	};
}

function pairs(dataset: WorldDataset) {
	let completed = 0;
	let eligible = 0;
	const workflows: Record<string, { completed: number; eligible: number; percent: number | null }> =
		{};
	worldWorkflows.forEach((workflow, position) => {
		let done = 0;
		let count = 0;
		for (let index = 0; index < dataset.images; index += 1) {
			if (outside(index)) continue;
			count += 1;
			if (statusOf(index, position) === 'completed') done += 1;
		}
		completed += done;
		eligible += count;
		workflows[workflow.taskId] = {
			completed: done,
			eligible: count,
			percent: count ? Math.floor((done * 10_000) / count) / 100 : null
		};
	});
	return {
		progress: {
			completed,
			eligible,
			percent: eligible ? Math.floor((completed * 10_000) / eligible) / 100 : null
		},
		workflows
	};
}

const emptyStats = (images: number) => ({
	awaitingReviewTasks: 0,
	completedTasks: 0,
	inProgressTasks: 0,
	needsCorrectionTasks: 0,
	pendingTasks: 0,
	perClass: {},
	perTask: {},
	throughput: [],
	totalImages: images
});

const people = [
	{
		userId: 'ada',
		displayName: 'Ada Kessler',
		points: 412_300,
		labeled: 640,
		reviewed: 210,
		accepted: 600,
		rejected: 40,
		streak: 12
	},
	{
		userId: 'scenario-annotator',
		displayName: 'Scenario annotator',
		points: 288_100,
		labeled: 455,
		reviewed: 0,
		accepted: 430,
		rejected: 25,
		streak: 4
	},
	{
		userId: 'scenario-admin',
		displayName: 'Scenario admin',
		points: 150_000,
		labeled: 210,
		reviewed: 300,
		accepted: 200,
		rejected: 10,
		streak: 2
	},
	{
		userId: 'jonas',
		displayName: 'Jonas Kranz',
		points: 150_000,
		labeled: 205,
		reviewed: 120,
		accepted: 190,
		rejected: 15,
		streak: 2
	},
	{
		userId: 'mara',
		displayName: 'Mara Roth',
		points: 150_000,
		labeled: 199,
		reviewed: 80,
		accepted: 199,
		rejected: 0,
		streak: 0
	},
	{
		userId: 'tim',
		displayName: 'Tim Weber',
		points: 96_400,
		labeled: 120,
		reviewed: 64,
		accepted: 100,
		rejected: 20,
		streak: 1
	},
	{
		userId: 'scenario-reviewer',
		displayName: 'Scenario reviewer',
		points: 40_000,
		labeled: 0,
		reviewed: 380,
		accepted: 0,
		rejected: 0,
		streak: 0
	},
	...Array.from({ length: 30 }, (_, index) => ({
		userId: `helper-${index + 1}`,
		displayName: `Helper ${String(index + 1).padStart(2, '0')}`,
		points: 30_000 - index * 700,
		labeled: 40 - index,
		reviewed: index,
		accepted: 30 - index,
		rejected: index % 5,
		streak: 0
	}))
];

function value(person: (typeof people)[number], metric: RankingMetric): [number, number] {
	switch (metric) {
		case 'score':
			return [person.points, 1];
		case 'labeled':
			return [person.labeled, 1];
		case 'reviewed':
			return [person.reviewed, 1];
		case 'streak':
			return [person.streak, 1];
		case 'acceptance':
			return [person.accepted, person.accepted + person.rejected];
	}
}

function ranking(query: URLSearchParams, unsupported: boolean): StatisticsRanking {
	const metric = (query.get('metric') ?? 'score') as RankingMetric;
	const offset = Number(query.get('offset') ?? 0);
	const limit = Number(query.get('limit') ?? 50);
	const scored = !unsupported;
	const rows = people
		.map((person) => {
			const [numerator, denominator] = value(person, metric);
			return {
				userId: person.userId,
				displayName: person.displayName,
				githubUserId: null,
				rank: null as number | null,
				numerator,
				denominator,
				displayedScore: scored ? Math.floor(Math.sqrt(person.points)) : null,
				streakDays: person.streak,
				totals: {
					day: '',
					labeled: person.labeled,
					reviewed: person.reviewed,
					accepted: person.accepted,
					rejected: person.rejected,
					score: null
				}
			};
		})
		.sort(
			(a, b) =>
				Number(b.denominator > 0) - Number(a.denominator > 0) ||
				b.numerator * a.denominator - a.numerator * b.denominator ||
				b.denominator - a.denominator ||
				a.userId.localeCompare(b.userId)
		);
	rows.forEach((row, index) => {
		const previous = rows[index - 1];
		const tied =
			previous && previous.numerator * row.denominator === row.numerator * previous.denominator;
		row.rank = row.denominator > 0 ? (tied ? previous.rank : index + 1) : null;
	});
	const eligible = rows.filter(
		(row) => row.rank !== null && (metric === 'acceptance' || row.numerator > 0)
	);
	const podium = eligible.slice(0, 3);
	const last = podium.at(-1);
	const additionalTied = last
		? eligible.slice(3).filter((row) => row.rank === last.rank).length
		: 0;
	const unavailable = metric === 'score' && unsupported;
	return {
		serverDay,
		sampledAt,
		policyVersion: 1,
		scope: query.get('datasetId') ?? 'across accessible datasets',
		scoringStatus: unsupported ? 'unsupportedScoringVersion' : 'supported',
		unit: metric === 'score' ? 'score hundredths' : 'confirmed items',
		data: unavailable
			? null
			: { podium, additionalTied, rows: rows.slice(offset, offset + limit), total: rows.length }
	};
}

function addDays(day: string, days: number): string {
	const date = new Date(`${day}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
}

function chart(query: URLSearchParams, unsupported: boolean): StatisticsChart {
	const start = query.get('start') ?? serverDay;
	const end = query.get('end') ?? serverDay;
	const subject = query.get('userId');
	const salt = [...(subject ?? '')].reduce((n, c) => n + c.charCodeAt(0), 0);
	const days: NonNullable<StatisticsChart['data']['series']>['days'] = [];
	const cumulative = { labeled: 0, reviewed: 0, accepted: 0, rejected: 0 };
	let points = 90_000;
	let opening = { ...cumulative, day: start, score: null };
	let openingDisplayedScore = unsupported ? null : 300;
	let totalActivity = 0;
	for (let day = '2025-01-01'; day <= end; day = addDays(day, 1)) {
		const seed = [...day].reduce((sum, char) => sum + char.charCodeAt(0) * 7, salt);
		const quiet = seed % 6 === 0;
		const scale = subject ? 1 : 5;
		const daily = {
			day,
			labeled: quiet ? 0 : ((seed % 23) + 4) * scale,
			reviewed: quiet ? 0 : ((seed % 11) + 1) * scale,
			accepted: quiet ? 0 : ((seed % 19) + 2) * scale,
			rejected: quiet ? 0 : (seed % 3) * scale,
			score: null
		};
		cumulative.labeled += daily.labeled;
		cumulative.reviewed += daily.reviewed;
		cumulative.accepted += daily.accepted;
		cumulative.rejected += daily.rejected;
		points += daily.labeled * 100;
		if (day < start) {
			opening = { ...cumulative, day: start, score: null };
			openingDisplayedScore = unsupported ? null : Math.floor(Math.sqrt(points));
			continue;
		}
		totalActivity += daily.labeled + daily.reviewed;
		if (quiet) continue;
		days.push({
			activityLevel: Math.min(4, Math.floor((daily.labeled + daily.reviewed) / 10)),
			daily,
			cumulative: { day, ...cumulative, score: null },
			displayedScore: unsupported ? null : Math.floor(Math.sqrt(points))
		});
	}
	return {
		serverDay,
		sampledAt,
		policyVersion: 1,
		scope: query.get('datasetId') ?? 'across accessible datasets',
		scoringStatus: unsupported ? 'unsupportedScoringVersion' : 'supported',
		unit: 'confirmed items, score hundredths, active human-revision annotations and recorded reviews',
		data: {
			focusWindows: {},
			scoringVersion: 1,
			series: {
				days,
				opening,
				openingDisplayedScore,
				totalActivity
			},
			throughput: query.get('datasetId')
				? days.map((entry) => ({
						day: entry.daily.day,
						annotations: entry.daily.labeled * 2,
						reviews: entry.daily.reviewed
					}))
				: []
		}
	};
}

export function statsHandlers(options: StatsOptions): HttpHandler[] {
	const reads = new Map<string, number>();
	const find = (id: unknown) => options.datasets.find((dataset) => dataset.datasetId === id);
	const summaryOf = (dataset: WorldDataset) => ({
		datasetId: dataset.datasetId,
		name: dataset.name,
		classNames: { robot: 'Robot', ball: 'Ball' },
		workflowNames: Object.fromEntries(worldWorkflows.map((entry) => [entry.taskId, entry.name])),
		...pairs(dataset),
		stats: {
			...emptyStats(dataset.images),
			scoringFocus:
				dataset.datasetId === 'robots'
					? {
							taskId: 'robot-pose',
							boostPercent: 25,
							ruleVersion: 3,
							pass: 'overview' as const,
							startsAt: '2026-06-02T09:40:00Z',
							endsAt: '2026-06-02T10:00:00Z'
						}
					: null
		}
	});
	return [
		http.get(api('/datasets/:datasetId/progress'), ({ params }) => {
			const dataset = find(params.datasetId);
			if (!dataset) return HttpResponse.json(null, { status: 404 });
			const count = (reads.get(dataset.datasetId) ?? 0) + 1;
			reads.set(dataset.datasetId, count);
			let body: DatasetProgress = { status: 'ready', sample: progressSample(dataset) };
			if (options.progressBuilding) {
				body =
					count <= 3
						? { status: 'building', previous: progressSample(dataset) }
						: { status: 'ready', sample: progressSample(dataset, dataset.images + 20) };
			}
			return HttpResponse.json(body);
		}),
		http.get(api('/statistics/summary'), ({ request }) => {
			const id = new URL(request.url).searchParams.get('datasetId');
			const selected = id
				? options.datasets.filter((dataset) => dataset.datasetId === id)
				: options.datasets;
			const rows = selected.map(summaryOf);
			const completed = rows.reduce((sum, row) => sum + row.progress.completed, 0);
			const eligible = rows.reduce((sum, row) => sum + row.progress.eligible, 0);
			const body: StatisticsSummary = {
				serverDay,
				sampledAt,
				policyVersion: 1,
				scope: id ?? 'across accessible datasets',
				scoringStatus: options.unsupportedScoring ? 'unsupportedScoringVersion' : 'supported',
				unit: 'eligible image-workflow pairs',
				data: {
					datasets: rows,
					progress: {
						completed,
						eligible,
						percent: eligible ? Math.floor((completed * 10_000) / eligible) / 100 : null
					},
					total: emptyStats(selected.reduce((sum, dataset) => sum + dataset.images, 0))
				}
			};
			return HttpResponse.json(body);
		}),
		http.get(api('/statistics/rankings'), ({ request }) =>
			HttpResponse.json(ranking(new URL(request.url).searchParams, !!options.unsupportedScoring))
		),
		http.get(api('/statistics/chart'), ({ request }) =>
			HttpResponse.json(chart(new URL(request.url).searchParams, !!options.unsupportedScoring))
		)
	];
}

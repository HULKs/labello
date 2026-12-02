import type { Client } from 'openapi-fetch';
import type {
	ChartQuery,
	Configuration,
	DatasetProgress,
	RankingQuery,
	StatisticsChart,
	StatisticsRanking,
	StatisticsSummary,
	InspectionMetadata,
	InspectionPage,
	InspectionQuery,
	InspectionReturn,
	InspectionReturnResult,
	LabelloPaths,
	TimelinePage,
	TimelineQuery
} from './contract.js';
import { shaped } from './shape.js';
import { settle, type ApiResult } from './settle.js';

type Watch = <T>(pending: Promise<ApiResult<T>>) => Promise<ApiResult<T>>;

const decodeInspectionPage = shaped<InspectionPage>('inspection page', {
	generation: 'string',
	items: 'array',
	nextCursor: 'string?',
	total: 'string'
});
const decodeTimeline = shaped<TimelinePage>('timeline page', {
	items: 'array',
	nextBefore: 'string?',
	pinnedSequence: 'string'
});
const decodeMetadata = shaped<InspectionMetadata>('inspection metadata', {
	bytes: 'string',
	canonicalPath: 'string',
	duplicatePaths: 'array',
	knownPaths: 'array',
	width: 'number',
	height: 'number',
	workflowStatus: 'object'
});
const decodeReturn = shaped<InspectionReturnResult>('inspection return', { sequence: 'string' });
const scoped = {
	policyVersion: 'number',
	sampledAt: 'string',
	scope: 'string',
	scoringStatus: 'string',
	serverDay: 'string',
	unit: 'string'
} as const;
const decodeProgress = shaped<DatasetProgress>('dataset progress', { status: 'string' });
const decodeSummary = shaped<StatisticsSummary>('statistics summary', {
	...scoped,
	data: 'object'
});
const decodeRanking = shaped<StatisticsRanking>('statistics ranking', {
	...scoped,
	data: 'object?'
});
const decodeChart = shaped<StatisticsChart>('statistics chart', { ...scoped, data: 'object' });
const decodeConfiguration = shaped<Configuration>('configuration', {
	expectedRevision: 'string',
	name: 'string',
	labelClasses: 'array',
	tasks: 'array',
	members: 'object'
});

/** Dataset reads and commands of the feature screens, typed by the generated contract. */
export interface Resources {
	inspect: {
		list(datasetId: string, query: InspectionQuery): Promise<ApiResult<InspectionPage>>;
		timeline(
			datasetId: string,
			imageId: string,
			query: TimelineQuery
		): Promise<ApiResult<TimelinePage>>;
		/** Data admins only: dimensions, bytes, paths and workflow status. */
		metadata(datasetId: string, imageId: string): Promise<ApiResult<InspectionMetadata>>;
		returnToReview(
			datasetId: string,
			imageId: string,
			body: InspectionReturn
		): Promise<ApiResult<InspectionReturnResult>>;
	};
	stats: {
		/** Whole-image completeness of one dataset, sampled by a background scan. */
		progress(datasetId: string): Promise<ApiResult<DatasetProgress>>;
		/** Eligible pair completion; without a dataset, across every accessible one. */
		summary(datasetId: string | null): Promise<ApiResult<StatisticsSummary>>;
		rankings(query: RankingQuery): Promise<ApiResult<StatisticsRanking>>;
		chart(query: ChartQuery): Promise<ApiResult<StatisticsChart>>;
	};
	admin: {
		/** Data admins only: the editable configuration, with workflow and class names. */
		configuration(datasetId: string): Promise<ApiResult<Configuration>>;
	};
}

export function createResources(client: Client<LabelloPaths>, watched: Watch): Resources {
	const at = (dataset_id: string, image_id: string) => ({ path: { dataset_id, image_id } });
	return {
		inspect: {
			list: (dataset_id, query) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/inspect', {
								params: { path: { dataset_id }, query }
							}),
						decodeInspectionPage
					)
				),
			timeline: (datasetId, imageId, query) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/inspect/{image_id}/timeline', {
								params: { ...at(datasetId, imageId), query }
							}),
						decodeTimeline
					)
				),
			metadata: (datasetId, imageId) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/inspect/{image_id}/metadata', {
								params: at(datasetId, imageId)
							}),
						decodeMetadata
					)
				),
			returnToReview: (datasetId, imageId, body) =>
				watched(
					settle(
						() =>
							client.POST('/datasets/{dataset_id}/inspect/{image_id}/return', {
								params: at(datasetId, imageId),
								body
							}),
						decodeReturn
					)
				)
		},
		stats: {
			progress: (dataset_id) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/progress', {
								params: { path: { dataset_id } }
							}),
						decodeProgress
					)
				),
			summary: (datasetId) =>
				watched(
					settle(
						() =>
							client.GET('/statistics/summary', {
								params: { query: datasetId ? { datasetId } : {} }
							}),
						decodeSummary
					)
				),
			rankings: (query) =>
				watched(
					settle(() => client.GET('/statistics/rankings', { params: { query } }), decodeRanking)
				),
			chart: (query) =>
				watched(settle(() => client.GET('/statistics/chart', { params: { query } }), decodeChart))
		},
		admin: {
			configuration: (dataset_id) =>
				watched(
					settle(
						() =>
							client.GET('/datasets/{dataset_id}/configuration', {
								params: { path: { dataset_id } }
							}),
						decodeConfiguration
					)
				)
		}
	};
}

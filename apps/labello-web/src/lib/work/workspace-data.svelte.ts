/**
 * The reads a work route needs besides its item: the dataset's schema
 * (workflow and class names, colours, keypoint names), the capability
 * manifest the editor registry resolves against, and the completion counts
 * for the touchline. All sit under the dataset's query key, so the session
 * stream's `datasetChanged` refreshes them.
 */
import { createQuery } from '@tanstack/svelte-query';
import { useApi, useShell } from '#lib/app-context.js';
import type { ApiResult } from '#lib/api/client.js';
import type {
	CapabilityManifest,
	DatasetProgress,
	ProgressSample,
	StatisticsSummary
} from '#lib/api/contract.js';
import type { DatasetSchema } from '#lib/api/dataset-schema.js';
import type { WorkflowReason } from '#lib/api/reasons.js';
import type { CompletionCounts } from '#lib/design/completion.js';
import { statsKey } from '#lib/stats/queries.js';
import { queryKeys } from '#lib/query.js';

async function value<T>(pending: Promise<ApiResult<T>>): Promise<T> {
	const result = await pending;
	if (!result.ok) throw new Error(result.failure.kind);
	return result.value;
}

/** What a work route reads besides its item; component tests pass fixed values. */
export interface WorkspaceReads {
	schema: { readonly data: DatasetSchema | undefined; readonly isError: boolean };
	capabilities: { readonly data: CapabilityManifest | undefined };
	progress: { readonly data: DatasetProgress | undefined };
	/** Server-sampled focus for this account and dataset. */
	focus?: {
		readonly data: StatisticsSummary | undefined;
		readonly dataUpdatedAt: number;
		readonly isSuccess: boolean;
		refetch(): unknown;
	};
	/** Review feedback on the shown image. Work continues when it is unavailable. */
	reasons?: {
		readonly data: WorkflowReason[] | undefined;
		readonly isError: boolean;
		refetch(): unknown;
	};
}

export function datasetQueries(
	datasetId: () => string,
	imageId: () => string | undefined,
	labeling: () => boolean
): WorkspaceReads {
	const api = useApi();
	const shell = useShell();
	const owner = () => (shell.session?.kind === 'signedIn' ? shell.session.info.account.userId : '');
	const schema = createQuery(() => ({
		queryKey: [...queryKeys.dataset(owner(), datasetId()), 'schema'],
		queryFn: (): Promise<DatasetSchema> => value(api.datasetSchema(datasetId())),
		enabled: !!owner() && !!datasetId()
	}));
	const capabilities = createQuery(() => ({
		queryKey: ['capabilities'],
		queryFn: (): Promise<CapabilityManifest> => value(api.capabilities()),
		staleTime: Infinity
	}));
	const progress = createQuery(() => ({
		queryKey: [...queryKeys.dataset(owner(), datasetId()), 'progress'],
		queryFn: (): Promise<DatasetProgress> => value(api.stats.progress(datasetId())),
		enabled: !!owner() && !!datasetId()
	}));
	const reasons = createQuery(() => ({
		queryKey: [...queryKeys.dataset(owner(), datasetId()), 'reasons', imageId()],
		queryFn: (): Promise<WorkflowReason[]> =>
			value(api.workflowReasons(datasetId(), imageId() ?? '')),
		enabled: !!owner() && !!datasetId() && !!imageId()
	}));
	const focus = createQuery(() => ({
		queryKey: statsKey(owner(), datasetId(), 'work-focus'),
		queryFn: ({ signal }) => value(api.stats.summary(datasetId(), signal)),
		enabled: labeling() && !!owner() && !!datasetId(),
		gcTime: 0,
		refetchOnWindowFocus: true
	}));
	return { schema, capabilities, progress, reasons, focus };
}

/** Touchline counts from a progress sample: images by enabled workflows left. */
export function completionCounts(progress: DatasetProgress | undefined):
	| {
			counts: CompletionCounts;
			updating: boolean;
	  }
	| undefined {
	if (!progress) return undefined;
	const sample: ProgressSample | null | undefined =
		progress.status === 'ready' ? progress.sample : progress.previous;
	if (!sample) return undefined;
	const histogram = sample.remainingHistogram;
	const at = (index: number) => histogram[index] ?? 0;
	const rest = histogram.slice(3).reduce((sum, count) => sum + count, 0);
	return {
		counts: {
			done0: at(0),
			done1: at(1),
			done2: at(2),
			done3: rest,
			out: sample.outsideFullCoverage
		},
		updating: progress.status !== 'ready'
	};
}

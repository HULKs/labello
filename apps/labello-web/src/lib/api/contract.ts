/**
 * The single seam between the app and the Rust-generated HTTP contract.
 *
 * Every other module imports contract types from here. When the generated
 * declarations or recorded fixtures move, only the paths below change.
 */
import type {
	components,
	operations,
	paths
} from '../../../../../crates/labello-contract/generated/api';
import recordedBoxObjectJson from '../../../../../crates/labello-contract/fixtures/box-object-responses.json';
import recordedIngestJson from '../../../../../crates/labello-contract/fixtures/ingest-activity.json';
import recordedSessionJson from '../../../../../crates/labello-contract/fixtures/session-responses.json';
import recordedWorkspaceJson from '../../../../../crates/labello-contract/fixtures/workspace-responses.json';
import recordedCommandJson from '../../../../../crates/labello-contract/fixtures/annotation-command-outcomes.json';

export type PoseTemplateRead = components['schemas']['PoseTemplateRead'];
export type PoseTemplateUpdate = components['schemas']['PoseTemplateUpdate'];
export type LabelloPaths = paths;
export type LabelloOperations = operations;
type Schemas = components['schemas'];

export type AcquireBoxObject = Schemas['AcquireBoxObject'];
export type AcquireOutcome = Schemas['AcquireOutcome'];
export type ClaimedOutcome = Extract<AcquireOutcome, { outcome: 'claimed' }>;
export type ClaimBlockReason = Schemas['ClaimBlockReason'];
export type BoxObjectItem = Schemas['BoxObjectItem'];
export type ObjectSource = Schemas['ObjectSource'];
export type WorkItemTarget = Schemas['WorkItemTarget'];
export type ConfirmBoxObject = Schemas['ConfirmBoxObject'];
export type ConfirmationReceipt = Schemas['ConfirmationReceipt'];
export type ErrorCode = Schemas['ErrorCode'];
export type ErrorEnvelope = Schemas['ErrorEnvelope'];
export type FieldError = Schemas['FieldError'];
export type AuthOptions = Schemas['AuthOptions'];
export type BuildIdentity = Schemas['BuildIdentity'];
export type SessionInfo = Schemas['SessionInfo'];
export type SessionAccount = Schemas['SessionAccount'];
export type ScopeRequest = Schemas['PredictionScopeRequest'];
export type ScopePreview = Schemas['PredictionScopePreview'];
export type ScopeChange = Schemas['ChangePredictionScope'];
export type BrowsePage = Schemas['ImportBrowsePage'];
export type BrowseRoot = Schemas['BrowseServerImportRootRequest'];
export type BrowseSource = Schemas['BrowseImportSourceRequest'];
export type DatasetSummary = Schemas['DatasetSummary'];
export type DatasetRole = Schemas['DatasetRole'];
export type Configuration = Schemas['Configuration'];
export type QueueDiagnostics = Schemas['QueueDiagnostics'];
export type QueueDiagnosticsSample = Schemas['QueueDiagnosticsSample'];
export type ServerPresence = Schemas['ServerPresence'];
export type SessionEvent = Schemas['SessionEvent'];

/**
 * Real server responses recorded by the `labello-api` box-object test. Values
 * minted per run (assignment, revision, event and request IDs) are normalized
 * there. Decode before use: JSON imports widen string literals.
 */
export const recordedBoxObjectResponses: unknown = recordedBoxObjectJson;

/**
 * Session and catalog responses recorded by the `labello-api` session fixture
 * test: `/me` signed in, unauthenticated and expired, `/auth/local-admin` and
 * `/datasets`. Decode before use.
 */
export const recordedSessionResponses: unknown = recordedSessionJson;

// Tab-scoped work (`/workspaces`, `/work/*`): one writing tab per assignment (F6).
export type WorkKind = Schemas['WorkKind'];
export type WorkPass = Schemas['WorkPass'];
export type WorkspaceToken = Schemas['WorkspaceToken'];
export type WorkspaceSelection = Schemas['WorkspaceSelection'];
export type AcquireWorkspaceItem = Schemas['AcquireWorkspaceItem'];
export type WorkspaceOutcome = Schemas['WorkspaceOutcome'];
export type WorkspaceItem = Schemas['WorkspaceItem'];
export type WorkspaceTarget = Schemas['WorkspaceTarget'];
export type WorkspaceDeparture = Schemas['WorkspaceDeparture'];
export type TakeoverResult = Schemas['TakeoverResult'];
export type AnnotationCommand = Schemas['AnnotationCommand'];
export type AnnotationIntent = Schemas['AnnotationIntent'];
export type AnnotationCommandOutcome = Schemas['AnnotationCommandOutcome'];
export type AnnotationBlockReason = Schemas['AnnotationBlockReason'];
export type AnnotationEditor = Schemas['AnnotationEditor'];
export type AnnotationDraft = Schemas['AnnotationDraft'];
export type AnnotationAction = Schemas['AnnotationAction'];
export type EditorAnnotation = Schemas['EditorAnnotation'];
export type EditorSuggestion = Schemas['EditorSuggestion'];
export type EditorBlock = Schemas['EditorBlock'];
export type EditorChange = Schemas['EditorChange'];
export type EditorGeometry = Schemas['EditorGeometry'];
export type BoxGeometry = Extract<EditorGeometry, { kind: 'box' }>;

/**
 * Real workspace and annotation command responses recorded by the
 * `labello-api` workflow item tests, with per-run IDs normalized there.
 */
export const recordedWorkspaceResponses: unknown = recordedWorkspaceJson;
export const recordedCommandOutcomes: unknown = recordedCommandJson;

export type JobResource = Schemas['JobResource'];
export type JobProgressEvent = Extract<Schemas['SessionEvent'], { type: 'jobProgress' }>;
export const recordedIngestActivity: unknown = recordedIngestJson;

export type StatisticsRanking =
	operations['statisticsRankings']['responses'][200]['content']['application/json'];
export type StatisticsChart =
	operations['statisticsChart']['responses'][200]['content']['application/json'];
export type WorkspaceHeader =
	operations['workspaceStatisticsHeader']['responses'][200]['content']['application/json'];

export type ExportPreview = Schemas['ExportPreview'];
export type ExportSelection = Schemas['ExportSelection'];
export type ExportOptions = ExportSelection['options'];
export type ExportSplit = ExportOptions['fallbackSplit'];
export type SubmitExport = Schemas['SubmitExport'];
export type ExportDiagnostics = Schemas['ExportDiagnostics'];
export type SnapshotRow = Schemas['SnapshotRow'];
export type SnapshotCatalog = Schemas['SnapshotCatalog'];
/** The part of a downloadable snapshot manifest the client reads; the contract calls it a file. */
export interface SnapshotManifest {
	files: { path: string; byteSize: number }[];
}
export { default as recordedDeliveryActivity } from '../../../../../crates/labello-contract/fixtures/export-snapshot-activity.json';

export type PredictionDryRun = Schemas['PredictionDryRun'];
export type PredictionEstimate = Schemas['PredictionEstimate'];
export type PredictionBlocker = Schemas['PredictionBlocker'];
export type PredictionWorkflow = Schemas['PredictionWorkflow'];
export type GeneratePredictions = Schemas['GeneratePredictions'];
export { default as predictionSelectionFixture } from '../../../../../crates/labello-contract/fixtures/prediction-selection.json';

export type PreviousReview = Schemas['PreviousReview'];
export type PreviousReviewOutcome = Schemas['PreviousReviewOutcome'];
export type ReviewSubmitter = Schemas['ReviewSubmitter'];
export type SuggestionReason = Schemas['SuggestionReason'];
export type QueueChoices = Schemas['QueueChoices'];
export type QueueBoundary = Schemas['QueueBoundary'];
export type WorkflowOpportunity = Schemas['WorkflowOpportunity'];
export type WorkAvailability = Schemas['WorkAvailability'];
export type PassAvailability = Schemas['PassAvailability'];
export type PassUnavailableReason = Schemas['PassUnavailableReason'];
export { default as recordedQueueChoices } from '../../../../../crates/labello-contract/fixtures/queue-choices.json';

// Kind and conversion descriptors (package 15). The editor registry is keyed by them.
export type CapabilityManifest = Schemas['CapabilityManifest'];
export type KindCapability = Schemas['KindCapability'];
export type KindKey = Schemas['KindKey'];
// EditorGeometry, EditorAnnotation and EditorChange are exported with the annotation editor above.
export { default as recordedCapabilities } from '../../../../../crates/labello-contract/tests/fixtures/capabilities.json';

// Pose editing (package 31): pinned templates and four-state slots, and the
// review projection's original and proposed geometry with its change list.
export type EditorSlot = Schemas['EditorSlot'];
export type EditorTemplate = Schemas['EditorTemplate'];
// AnnotationEditor is exported with the annotation editor above.
export type ReviewWorkspace = Schemas['ReviewWorkspace'];
export type ReviewChange = Schemas['ReviewChange'];
export type ProposedAnnotation = Schemas['ProposedAnnotation'];
export type OriginalDisposition = Schemas['OriginalDisposition'];
export type DispositionProposal = Schemas['DispositionProposal'];
export type ExclusionCategory = Schemas['ExclusionCategory'];
export type DatasetProgress = Schemas['DatasetProgress'];
export type ProgressSample = Schemas['ProgressSample'];
export type ConversionGuide = Schemas['ConversionGuide'];
export type ReviewOperation = Schemas['ReviewOperation'];
export type ReviewBlock = Schemas['ReviewBlock'];
export type ReviewAction = Schemas['ReviewAction'];
export type EffectiveDecision = Schemas['EffectiveDecision'];
export type ReviewReturnReason = Schemas['ReviewReturnReason'];
export type VersionReviewReceipt = Schemas['VersionReviewReceipt'];
export type SuppressedAnnotation = Schemas['SuppressedAnnotation'];
export type DispositionState = Schemas['DispositionState'];
export { default as recordedReviewWorkspace } from '../../../../../crates/labello-contract/fixtures/review-workspace.json';

// In-place conversion (package 34).
export type ConvertTask = Schemas['ConvertTask'];
export type ConversionPreview = Schemas['ConversionPreview'];
export type ConversionCounts = Schemas['ConversionCounts'];
export type ConversionBlocker = Schemas['ConversionBlocker'];
export type StartConversion = Schemas['StartConversion'];

// Inspection (package 35).
export type InspectionPage = Schemas['InspectionPage'];
export type InspectionQuery = Schemas['InspectionQuery'];
export type InspectionSort = Schemas['InspectionSort'];
export type InspectionTile = Schemas['InspectionTile'];
export type InspectionMetadata = Schemas['InspectionMetadata'];
export type InspectionReturn = Schemas['InspectionReturn'];
export type InspectionReturnResult = Schemas['InspectionReturnResult'];
export type TimelinePage = Schemas['TimelinePage'];
export type TimelineQuery = Schemas['TimelineQuery'];
export type TimelineRow = Schemas['TimelineRow'];
export { default as recordedInspectionEvent } from '../../../../../crates/labello-contract/fixtures/inspection-event.json';

// Statistics and completeness (package 36).
export type ActionCounts = Schemas['ActionCounts'];
export type StatisticsPeriod = Schemas['Period'];
export type StatisticsSummary =
	operations['statisticsSummary']['responses'][200]['content']['application/json'];
export type RankingQuery = NonNullable<operations['statisticsRankings']['parameters']['query']>;
export type RankingMetric = NonNullable<RankingQuery['metric']>;
export type ChartQuery = Schemas['ChartQuery'];
export { default as recordedDatasetProgress } from '../../../../../crates/labello-contract/fixtures/dataset-progress.json';
export { default as recordedStatisticsRanking } from '../../../../../crates/labello-contract/fixtures/statistics-ranking.json';
export { default as recordedStatisticsChart } from '../../../../../crates/labello-contract/fixtures/statistics-chart.json';

// New dataset and import (package 37).
export type StartImport = Schemas['StartImport'];
export type ImportProfile = Schemas['ImportProfile'];
export type ImportFileRegistration = Schemas['ImportFileRegistration'];
export type RegisteredImportFile = Schemas['RegisteredImportFile'];
export type RegisterImportFilesResult = Schemas['RegisterImportFilesResult'];
export type ChunkProgress = Schemas['ChunkProgress'];
export type ImportDetection = Schemas['ImportDetection'];
export type ImportEdit = Schemas['ImportEdit'];
export type ImportSeverity = Schemas['ImportDiagnosticSeverity'];
export type ImportDiagnosticsPage = Schemas['ImportDiagnosticsPage'];
export type ImportDraft = Schemas['ImportDraft'];
export type DraftDiagnostic = Schemas['DraftDiagnostic'];
export type ImportPlanRequest = Schemas['UpdateImportPlanRequest'];
export type ImportCompatibilityPolicies = Schemas['ImportCompatibilityPolicies'];
export type ImportDescriptorKind = Schemas['ImportDescriptorKind'];
export type ImportAuthority = Schemas['Authority'];
export type PublishImport = Schemas['PublishImport'];
export type PublishedImport = Schemas['PublishedImport'];
export type SchemaPreview = Schemas['Preview'];
export type SchemaCopyRequest = Schemas['CopyRequest'];
export { default as recordedImportDraft } from '../../../../../crates/labello-contract/fixtures/import-draft.json';

export type InspectionAnnotations = Schemas['InspectionAnnotations'];
export type ProgressImagePage = Schemas['ProgressImagePage'];
export type ImportSourceCapabilities = Schemas['ImportSourceCapabilities'];
export type CreateDatasetRequest = Schemas['CreateDatasetRequest'];
export type CreatedDataset = Schemas['CreatedDataset'];

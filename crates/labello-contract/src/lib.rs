//! Wire types for the bundled client's documented HTTP operations.

pub mod capabilities;
pub mod inspection;
pub mod predictions;
pub mod queue_diagnostics;
pub mod session;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[schemars(extend("required" = ["releaseTag", "sourceCommit"]))]
pub struct BuildIdentity {
    #[serde(deserialize_with = "Option::deserialize")]
    pub release_tag: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub source_commit: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AuthOptions {
    pub github_oauth: bool,
    pub local_admin_login: bool,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ErrorEnvelope {
    pub code: ErrorCode,
    /// Public description supplied by the handler.
    pub message: String,
    pub field_errors: Vec<FieldError>,
    pub request_id: String,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ErrorCode {
    Validation,
    SessionExpired,
    CsrfFailure,
    MethodNotAllowed,
    PayloadTooLarge,
    ArchiveTooLarge,
    UnsupportedFocusRule,
    StaleInspectionCursor,
    StaleInspectionSequence,
    Busy,
    Unauthenticated,
    Forbidden,
    NotFound,
    Conflict,
    InternalError,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
pub struct FieldError {
    pub path: String,
    pub code: String,
    pub params: std::collections::BTreeMap<String, String>,
}

#[derive(Deserialize, JsonSchema)]
pub struct OAuthCallback {
    pub code: String,
    pub state: String,
}

#[derive(Deserialize, JsonSchema)]
pub struct ExportPath {
    pub dataset_id: String,
    pub job_id: String,
}

/// Full-width unsigned counters travel as decimal strings in the HTTP contract.
#[derive(Debug, Clone, Copy, PartialEq, Eq, JsonSchema, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
#[schemars(extend("pattern" = "^(0|[1-9][0-9]{0,19})$"))]
pub struct DecimalU64(#[schemars(with = "String")] pub u64);

impl From<DecimalU64> for String {
    fn from(value: DecimalU64) -> Self {
        value.0.to_string()
    }
}

impl TryFrom<String> for DecimalU64 {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        let number: u64 = value
            .parse()
            .map_err(|_| "invalid unsigned decimal counter")?;
        if number.to_string() != value {
            return Err("noncanonical decimal counter");
        }
        Ok(Self(number))
    }
}

/// Acquire one bounding-box Objects-pass annotation item.
#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AcquireBoxObject {
    pub dataset_id: String,
    pub task_id: String,
    #[serde(default)]
    pub prefetch: bool,
    /// Active leases already queued by this worker.
    #[serde(default)]
    pub excluded_assignment_ids: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(
    tag = "outcome",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AcquireOutcome {
    Claimed {
        #[serde(flatten)]
        item: BoxObjectItem,
    },
    Empty,
    Blocked {
        reason: ClaimBlockReason,
    },
    RetryLater,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ClaimBlockReason {
    LegacyPassRequiresMigration,
    ImbalanceLimit,
    ReservationLimit,
    OverviewLimit,
    PreparationFailed,
    WorkflowDisabled,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkItemTarget {
    pub dataset_id: String,
    pub assignment_id: String,
    pub image_id: String,
    pub task_id: String,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BoxObjectItem {
    pub assignment_id: String,
    pub image_id: String,
    pub task_id: String,
    pub source: ObjectSource,
    pub revision: String,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfirmBoxObject {
    pub target: WorkItemTarget,
    pub expected_revision: String,
    pub operation_id: String,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmationReceipt {
    pub operation_id: String,
    pub event_id: String,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ObjectSource {
    Annotation { annotation_id: String },
    Prelabel { suggestion_id: String },
    Migration { object_group_id: String },
}

/// JSON carried in the data field of an EventSource message.
#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SessionEvent {
    Resync,
    DatasetChanged {
        dataset_id: String,
    },
    DatasetJobsChanged {
        dataset_id: String,
    },
    JobProgress {
        dataset_id: String,
        job_id: String,
        phase: jobs::JobPhase,
        progress: jobs::JobProgress,
    },
    ImportProgress {
        job_id: String,
        phase: jobs::JobPhase,
        accepted_files: u32,
        accepted_bytes: DecimalU64,
    },
    ImportsChanged,
    PreferencesChanged,
    /// Revalidate leases, presence, and account identity projections.
    Heartbeat,
}
pub mod jobs;

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceToken {
    pub workspace_token: String,
}

#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum WorkKind {
    Annotation,
    Review,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum WorkPass {
    Objects,
    Overview,
}

/// One workflow pass in the selected role. Counts include all unreserved
/// images in that pass, while the yield uses only the leading sample.
#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowOpportunity {
    pub task_id: String,
    pub name: String,
    pub leading_pass: WorkPass,
    pub available_images: u32,
    pub last_workflow_images: u32,
    pub needs_review_next: u32,
    pub estimated_yield: f64,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QueueBoundary {
    pub selection: WorkspaceSelection,
    #[serde(default)]
    pub stay_here: bool,
    /// Dismiss exactly this active suggestion, including on a later boundary retry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dismissed_suggestion_id: Option<String>,
}

/// Why the selected alternative is being offered at this boundary.
#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum SuggestionReason {
    HigherYield,
    LastWorkflow,
    CompletionPriority,
    Available,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct QueueChoices {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_review: Option<ReviewHistoryTarget>,
    pub workflows: Vec<WorkflowOpportunity>,
    /// Only present for a voluntary switch at a confirmation boundary.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggestion_id: Option<String>,
    pub suggested_task_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggestion_reason: Option<SuggestionReason>,
    /// Together with suggestedTaskId identifies one row of workflows.
    pub suggested_pass: Option<WorkPass>,
    /// Nothing available in the selected pass, even if its sibling has work.
    pub exhausted: bool,
    pub continue_with_other_workflows: bool,
}

/// A queue cleanup may race a foreground display in the same workspace.
#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceReleaseQuery {
    /// Refuse to release an assignment that has already been displayed.
    #[serde(default)]
    pub unseen_only: bool,
}

/// The role whose passes `GET /datasets/{dataset_id}/work-availability` reports.
#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkAvailabilityQuery {
    pub kind: WorkKind,
}

/// The signed-in account's advisory availability of every workflow pass in one
/// dataset and role. Reading it never claims, prepares or changes queue state.
#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkAvailability {
    pub passes: Vec<PassAvailability>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PassAvailability {
    pub task_id: String,
    pub pass: WorkPass,
    /// Claimable now, or an assignment this account already holds.
    pub available: bool,
    /// Why nothing is available; absent when `available`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<PassUnavailableReason>,
    /// An unavailable review pass with a recorded visit, which Previous reopens.
    pub history: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum PassUnavailableReason {
    BalanceLimit,
    ReviewDisabled,
    EmptyDataset,
    AnnotationFinished,
    NothingAwaitingReview,
    ClaimedByOthers,
    ReviewRevision,
    ImportExcluded,
    ReviewFinalized,
    WorkflowDisabled,
    ObjectsPending,
    PreparationPending,
    PreparationFailed,
    OverviewLimit,
    NoObjects,
    Unavailable,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewHistoryTarget {
    pub image_id: String,
    pub assignment_id: String,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviousReview {
    pub selection: WorkspaceSelection,
    pub previous_review: ReviewHistoryTarget,
    pub operation_id: String,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub enum PreviousReviewOutcome {
    Navigated {
        receipt: ConfirmationReceipt,
        target: WorkspaceTarget,
    },
    Blocked {
        reason: PreviousReviewBlock,
    },
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum PreviousReviewBlock {
    HistoryBoundary,
    IndependentReviewerRequired,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceSelection {
    pub workspace_token: String,
    pub dataset_id: String,
    pub task_id: String,
    pub kind: WorkKind,
    pub variant: WorkPass,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AcquireWorkspaceItem {
    pub selection: WorkspaceSelection,
    #[serde(default)]
    pub prefetch: bool,
    #[serde(default)]
    pub excluded_assignment_ids: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceTarget {
    pub workspace_token: String,
    pub generation: DecimalU64,
    pub kind: WorkKind,
    pub item: WorkItemTarget,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceConfirmation {
    pub target: WorkspaceTarget,
    pub expected_revision: String,
    pub operation_id: String,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceItem {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub editor: Option<Box<annotation_work::AnnotationEditor>>,
    pub assignment_id: String,
    pub image_id: String,
    pub task_id: String,
    pub variant: WorkPass,
    pub source: Option<ObjectSource>,
    pub revision: String,
    pub writable: bool,
    pub generation: DecimalU64,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub enum WorkspaceOutcome {
    Claimed { item: WorkspaceItem },
    Empty,
    Blocked { reason: ClaimBlockReason },
    RetryLater,
}

/// Original reservations can be released even when their claim reply was lost.
/// Include the observed generation of every reservation acquired by takeover.
#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDeparture {
    /// Explicit choice by the worker, excluding automatic continuation.
    #[serde(default)]
    pub followed_suggestion: bool,
    #[serde(flatten)]
    pub selection: WorkspaceSelection,
    #[serde(default)]
    pub transferred: std::collections::BTreeMap<String, DecimalU64>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TakeoverResult {
    pub assignment_id: String,
    pub generation: DecimalU64,
}
pub mod annotation_work;
pub mod progress;
pub mod review_work;

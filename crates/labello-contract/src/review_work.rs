use super::annotation_work::{EditorChange, EditorGeometry};
use super::*;

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ReviewChange {
    Annotation {
        change: EditorChange,
    },
    Disposition {
        object_group_id: String,
        expected_version: u32,
        replacement: DispositionProposal,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum DispositionProposal {
    Skeleton {
        geometry: EditorGeometry,
    },
    Exclude {
        reason: ExclusionCategory,
        note: Option<String>,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ExclusionCategory {
    NoValidSkeleton,
    InsufficientVisibleFeatures,
    InvalidSourceBox,
    DuplicateSourceObject,
    ObjectNotPresent,
    Other,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReviewWorkspace {
    pub target_token: String,
    pub self_review_exception: bool,
    pub effective_decision: Option<EffectiveDecision>,
    pub version_receipts: Vec<VersionReviewReceipt>,
    pub draft_sequence: DecimalU64,
    pub changes: Vec<ReviewChange>,
    pub proposal: Vec<ProposedAnnotation>,
    pub comment: Option<String>,
    pub dispositions: Vec<OriginalDisposition>,
    pub operations: Vec<ReviewOperation>,
    pub return_reasons: Vec<ReviewReturnReason>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VersionReviewReceipt {
    pub annotation_id: String,
    pub version: u32,
    pub decision: EffectiveDecision,
    pub reviewer_user_id: String,
    pub timestamp: String,
    pub pass: ReceiptPass,
}

#[derive(Clone, Copy, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ReceiptPass {
    Objects,
    Overview,
    LegacyWholeImage,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProposedAnnotation {
    pub annotation_id: String,
    pub class_id: String,
    pub geometry: EditorGeometry,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct OriginalDisposition {
    pub object_group_id: String,
    pub version: u32,
    pub status: DispositionState,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DispositionState {
    Pending,
    Annotated {
        annotation_id: String,
        version: u32,
    },
    Excluded {
        reason: ExclusionCategory,
        note: Option<String>,
    },
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum EffectiveDecision {
    Approved,
    Rejected,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReviewReturnReason {
    pub actor_user_id: String,
    pub timestamp: String,
    pub reason: String,
    pub action: ReturnAction,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ReturnAction {
    InspectionReturn,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReviewOperation {
    pub action: ReviewAction,
    pub blocked: Option<ReviewBlock>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ReviewAction {
    ApproveUnchanged,
    SubmitCorrection,
    AddMissingObject,
    SaveReviewDraft,
    ResetItem,
    Previous,
    Forward,
    Skip,
    Leave,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ReviewBlock {
    OwnedByAnotherWorkspace,
    DisplayRequired,
    OverviewRequired,
    HistoryBoundary,
    PendingChanges,
    NoSubstantiveChanges,
    IndependentReviewerRequired,
}

use super::*;

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum EditorGeometry {
    Box {
        x: f32,
        y: f32,
        width: f32,
        height: f32,
    },
    Pose {
        template_revision: String,
        slots: Vec<EditorSlot>,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(tag = "state", rename_all = "camelCase", deny_unknown_fields)]
pub enum EditorSlot {
    Positioned { x: f32, y: f32 },
    Occluded { x: f32, y: f32 },
    Absent,
    Unanswered,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum EditorChange {
    Add {
        annotation_id: String,
        class_id: String,
        geometry: EditorGeometry,
    },
    Edit {
        annotation_id: String,
        expected_version: u32,
        geometry: EditorGeometry,
    },
    Remove {
        annotation_id: String,
        expected_version: u32,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum AnnotationDraft {
    Object { geometry: EditorGeometry },
    Overview { changes: Vec<EditorChange> },
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum AnnotationIntent {
    #[serde(rename_all = "camelCase")]
    CreateDiscovery {
        geometry: EditorGeometry,
    },
    #[serde(rename_all = "camelCase")]
    EditDiscovery {
        annotation_id: String,
        expected_version: u32,
        geometry: EditorGeometry,
    },
    #[serde(rename_all = "camelCase")]
    RemoveDiscovery {
        annotation_id: String,
        expected_version: u32,
    },
    #[serde(rename_all = "camelCase")]
    RevisitGuide {
        object_group_id: String,
        expected_disposition_version: u32,
    },
    #[serde(rename_all = "camelCase")]
    ReconcileCompanion {
        annotation_id: String,
        expected_skeleton_version: u32,
        expected_box_version: Option<u32>,
    },
    #[serde(rename_all = "camelCase")]
    ResolveGuide {
        disposition: review_work::DispositionProposal,
        reconcile_version: Option<u32>,
    },
    ApproveUnchanged,
    SaveReviewDraft {
        changes: Vec<review_work::ReviewChange>,
        comment: Option<String>,
    },
    ResetItem,
    SubmitCorrection {
        changes: Vec<review_work::ReviewChange>,
        comment: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ConfirmSuggestion {
        annotation_id: String,
        geometry: Option<EditorGeometry>,
    },
    ConfirmSuggestionDeletion,
    Previous,
    Forward,
    Leave {
        #[serde(default)]
        transferred: std::collections::BTreeMap<String, DecimalU64>,
    },
    SaveDraft {
        draft: AnnotationDraft,
    },
    Skip {
        draft: Option<AnnotationDraft>,
    },
    Confirm {
        changes: Vec<EditorChange>,
    },
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NextReservation {
    pub image_id: String,
    pub assignment_id: String,
    pub generation: DecimalU64,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnnotationCommand {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_reservation: Option<NextReservation>,
    pub target: WorkspaceTarget,
    pub expected_revision: String,
    pub operation_id: String,
    pub intent: AnnotationIntent,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub enum AnnotationCommandOutcome {
    #[serde(rename_all = "camelCase")]
    Reviewed {
        receipt: ConfirmationReceipt,
        required_next_pass: Option<WorkPass>,
        #[serde(skip_serializing_if = "Option::is_none")]
        displayed_next: Option<Box<WorkspaceItem>>,
    },
    Confirmed {
        receipt: ConfirmationReceipt,
        next: Box<WorkspaceOutcome>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        displayed: bool,
    },
    Navigated {
        receipt: ConfirmationReceipt,
        target: WorkspaceTarget,
    },
    #[serde(rename_all = "camelCase")]
    Committed {
        #[serde(skip_serializing_if = "Option::is_none")]
        discovery_id: Option<String>,
        receipt: ConfirmationReceipt,
    },
    Blocked {
        reason: AnnotationBlockReason,
    },
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum AnnotationBlockReason {
    IndependentReviewerRequired,
    NoSubstantiveChanges,
    RequiresUpgradedDataset,
    HistoryBoundary,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationEditor {
    /// Poses linked to source boxes that require an audited exclusion.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub guide_pose_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub companion_guides: Vec<CompanionGuide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversion: Option<ImageConversion>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guide: Option<ConversionGuide>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub review: Option<review_work::ReviewWorkspace>,
    pub kind_id: String,
    pub kind_revision: u16,
    pub capabilities: Vec<AnnotationAction>,
    pub annotations: Vec<EditorAnnotation>,
    pub suppressed: Vec<SuppressedAnnotation>,
    pub suggestions: Vec<EditorSuggestion>,
    pub draft: Option<AnnotationDraft>,
    pub template: Option<EditorTemplate>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub historical_templates: Vec<EditorTemplate>,
    pub class_ids: Vec<String>,
    pub preview: PreviewReference,
    pub history: HistoryCursor,
    pub blocked: Vec<EditorBlock>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct EditorAnnotation {
    pub annotation_id: String,
    pub version: u32,
    pub class_id: String,
    pub geometry: EditorGeometry,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SuppressedAnnotation {
    pub annotation: EditorAnnotation,
    pub retained_annotation_id: String,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct EditorSuggestion {
    pub confidence: f32,
    pub suggestion_id: String,
    pub class_id: String,
    pub geometry: EditorGeometry,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CompanionGuide {
    pub box_annotation_id: String,
    pub box_version: u32,
    pub skeleton_annotation_id: String,
    pub skeleton_version: u32,
    pub keypoints: Vec<GuideKeypoint>,
    pub edges: Vec<[String; 2]>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
pub struct GuideKeypoint {
    pub name: String,
    pub slot: EditorSlot,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct EditorTemplate {
    pub allow_hidden: bool,
    pub allow_absent: bool,
    pub required: Vec<String>,
    pub edges: Vec<[String; 2]>,
    pub revision: String,
    pub keypoints: Vec<String>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PreviewReference {
    pub dataset_id: String,
    pub image_id: String,
}

#[derive(Deserialize, Serialize, JsonSchema)]
pub struct HistoryCursor {
    pub previous: bool,
    pub forward: bool,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum EditorBlock {
    DisplayRequired,
    OwnedByAnotherWorkspace,
    MigrationCommandRequired,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum AnnotationAction {
    CreateDiscovery,
    EditDiscovery,
    RemoveDiscovery,
    RevisitGuide,
    ReconcileCompanion,
    ResolveGuide,
    ConfirmSuggestion,
    ConfirmSuggestionDeletion,
    SaveDraft,
    Confirm,
    Skip,
    Previous,
    Forward,
    Leave,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversionGuide {
    pub annotation: EditorAnnotation,
    pub disposition: review_work::OriginalDisposition,
    pub frozen_geometry: EditorGeometry,
    pub output_id: String,
    pub frozen_version: u32,
    pub deleted: bool,
    pub requires_reconciliation: bool,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ImageConversion {
    pub guides: Vec<ConversionGuide>,
    pub discoveries: Vec<ConversionDiscovery>,
    pub companion_reviews: Vec<review_work::VersionReviewReceipt>,
    pub overview_confirmed: bool,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversionDiscovery {
    pub annotation_id: String,
    pub version: u32,
    pub box_annotation_id: Option<String>,
    pub box_version: Option<u32>,
    pub derived_from_version: Option<u32>,
    pub companion: CompanionStatus,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum CompanionStatus {
    Derived,
    Independent,
    Missing,
}

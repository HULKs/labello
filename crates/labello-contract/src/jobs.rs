//! Common activity representation. Adapters project their authoritative controls here.
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum JobKind {
    Import,
    Export,
    Ingest,
    Prelabel,
    Snapshot,
    Conversion,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum JobPhase {
    Queued,
    Scanning,
    CancelPending,
    Publishing,
    Finished,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum JobOutcome {
    Completed,
    Cancelled,
    Failed,
    Interrupted,
    InputsChanged,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct JobProgress {
    pub processed: u32,
    pub total: Option<u32>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct IngestCounts {
    pub new_images: u32,
    pub duplicate_files: u32,
    pub changed_paths: u32,
    pub detached_images: u32,
    pub restored_images: u32,
    pub unreadable: u32,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum JobPayload {
    Conversion(ConversionCounts),
    Ingest(IngestCounts),
    Prelabel {
        generated: u32,
        empty: u32,
        failed: u32,
        skipped: u32,
    },
    Export {
        images: u32,
        objects: u32,
        omitted: u32,
        #[serde(rename = "expiresAt")]
        expires_at: String,
    },
    Snapshot {
        #[serde(rename = "snapshotId")]
        snapshot_id: String,
    },
    Import(ImportProgress),
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    pub accepted_files: u32,
    pub accepted_bytes: crate::DecimalU64,
    pub detail_url: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct JobResource {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(range(min = -9007199254740991_i64, max = 9007199254740991_i64))]
    pub created_at_ms: Option<i64>,
    pub id: String,
    pub kind: JobKind,
    pub dataset: Option<String>,
    pub creator: String,
    pub phase: JobPhase,
    pub progress: JobProgress,
    pub cancelable: bool,
    pub outcome: Option<JobOutcome>,
    /// Resolve against the configured API base directory (including its trailing slash).
    pub diagnostics_link: String,
    pub payload: JobPayload,
    pub recoverable_action: Option<RecoveryAction>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RecoveryAction {
    StartNewScan,
    ReselectFolder,
    EditImport,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversionWorkflows {
    pub source: ConversionWorkflow,
    pub destination: ConversionWorkflow,
    pub copied: Option<ConversionWorkflow>,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize, JsonSchema)]
pub struct ConversionWorkflow {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversionCounts {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflows: Option<ConversionWorkflows>,
    pub outstanding: u32,
    pub images: u32,
    pub pending: u32,
    pub annotated: u32,
    pub excluded: u32,
    pub conflicts: u32,
    pub blockers: Vec<ConversionBlocker>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blocker_codes: Vec<ConversionBlockerCode>,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ConversionBlocker {
    ConfigurationChanged,
    Ineligible(String),
}

impl ConversionCounts {
    pub fn record_blocker(&mut self, code: ConversionBlockerCode) {
        let blocker = match code {
            ConversionBlockerCode::ConfigurationChanged => ConversionBlocker::ConfigurationChanged,
            _ => ConversionBlocker::Ineligible(code.message().into()),
        };
        self.blockers.push(blocker);
        self.blocker_codes.push(code);
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ConversionBlockerCode {
    ConfigurationChanged,
    UpgradeRequired,
    SourceMissing,
    InvalidDestination,
    CopyMissing,
    DestinationChoice,
    TemplateMissing,
    UnsupportedKinds,
    UnsupportedSelection,
    IncompatibleWorkflows,
    IncompatibleClass,
    DifferentGuides,
    DestinationUsed,
    DestinationChanged,
    GuideLimit,
    GuideMissing,
    ImageReserved,
    GuideChanged,
    TaskReserved,
}
impl ConversionBlockerCode {
    pub fn message(&self) -> &str {
        match self {
            Self::UpgradeRequired => "Upgrade the dataset to v4 before converting a task",
            Self::SourceMissing => "Source task is missing",
            Self::InvalidDestination => "Invalid destination task ID",
            Self::CopyMissing => "Skeleton workflow is missing",
            Self::DestinationChoice => {
                "Choose an existing destination or a new task ID and skeleton workflow"
            }
            Self::TemplateMissing => "Map the destination template before conversion",
            Self::UnsupportedKinds => "These task kinds cannot be converted",
            Self::UnsupportedSelection => "Conversion does not support selecting existing guides",
            Self::IncompatibleWorkflows => "Select enabled workflows with compatible guide tasks",
            Self::IncompatibleClass => "Source and destination must use the same single class",
            Self::DifferentGuides => "Destination already uses different guides",
            Self::DestinationUsed => "Destination already has annotation work",
            Self::DestinationChanged => "Destination gained work after conversion started",
            Self::GuideLimit => "Too many guides on one image",
            Self::GuideMissing => "Guide is missing",
            Self::ConfigurationChanged => "Conversion task configuration changed",
            Self::ImageReserved => "Image belongs to a different conversion",
            Self::GuideChanged => "Guide identity conflicts with the frozen selection",
            Self::TaskReserved => "This task already belongs to a conversion",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConversionPreview {
    pub revision: String,
    #[serde(flatten)]
    pub counts: ConversionCounts,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConvertTask {
    pub dataset_id: String,
    pub source_task: String,
    pub destination_task: String,
    /// Copy the named skeleton workflow when creating a destination.
    pub copy_workflow: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartConversion {
    pub task: ConvertTask,
    pub revision: String,
    pub operation_id: String,
}

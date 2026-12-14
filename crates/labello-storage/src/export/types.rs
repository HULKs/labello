use std::collections::BTreeMap;

use labello_domain::{
    DatasetId, ExportClassMapping, ExportOmissionReason, ExportOptions, ImageId, Timestamp,
};
use serde::{Deserialize, Serialize};

use super::ExportFailure;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ExportOmittedImage {
    pub image_id: ImageId,
    pub reason: ExportOmissionReason,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportBlocker {
    pub image_id: ImageId,
    pub reason: ExportFailure,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub memberships: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ArchiveQuota {
    pub projected: u64,
    pub limit: u64,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportDiagnostic {
    Omitted(ExportOmittedImage),
    Blocked(ExportBlocker),
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSummary {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive_quota: Option<ArchiveQuota>,
    pub classes: Vec<ExportClassMapping>,
    pub included_images: usize,
    pub empty_images: usize,
    pub objects: usize,
    pub source_bytes: u64,
    pub omitted_images: usize,
    pub omission_counts: BTreeMap<ExportOmissionReason, usize>,
    /// At most 100 examples; complete omissions are retained in the manifest.
    pub omitted_samples: Vec<ExportOmittedImage>,
    pub blocking_images: usize,
    /// At most 100 examples. A corrected preflight may reveal further blockers.
    pub blockers: Vec<ExportBlocker>,
}

impl ExportSummary {
    pub fn can_start(&self) -> bool {
        self.included_images > 0 && self.blocking_images == 0 && self.archive_quota.is_none()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportPhase {
    Capturing,
    Ready,
    Blocked,
    Building,
    Cancelling,
    Cancelled,
    Failed,
    Succeeded,
}

impl ExportPhase {
    pub fn is_active(self) -> bool {
        matches!(self, Self::Capturing | Self::Building | Self::Cancelling)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportJob {
    pub job_id: String,
    pub dataset_id: DatasetId,
    #[serde(default)]
    pub revision: Option<String>,
    #[serde(default)]
    pub progress: labello_contract::jobs::JobProgress,
    #[serde(default)]
    pub creator: Option<labello_domain::UserId>,
    pub options: ExportOptions,
    pub phase: ExportPhase,
    pub summary: Option<ExportSummary>,
    pub failure: Option<ExportFailure>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub expires_at: Timestamp,
    pub archive_bytes: Option<u64>,
    pub archive_blake3: Option<String>,
}

impl ExportJob {
    pub fn resource(&self) -> labello_contract::jobs::JobResource {
        use ExportPhase::*;
        use labello_contract::jobs::*;
        let (phase, outcome) = match self.phase {
            Capturing => (JobPhase::Scanning, None),
            Ready | Building => (JobPhase::Publishing, None),
            Cancelling => (JobPhase::CancelPending, None),
            Cancelled => (JobPhase::Finished, Some(JobOutcome::Cancelled)),
            Succeeded => (JobPhase::Finished, Some(JobOutcome::Completed)),
            Blocked | Failed => (
                JobPhase::Finished,
                Some(match self.failure {
                    Some(ExportFailure::SourceChanged) => JobOutcome::InputsChanged,
                    Some(ExportFailure::Interrupted) => JobOutcome::Interrupted,
                    _ => JobOutcome::Failed,
                }),
            ),
        };
        let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
        let images = self
            .summary
            .as_ref()
            .map_or(0, |s| count(s.included_images));
        JobResource {
            created_at_ms: Some(self.created_at.timestamp_millis()),
            id: self.job_id.clone(),
            dataset: Some(self.dataset_id.to_string()),
            creator: self
                .creator
                .as_ref()
                .map_or_else(|| "unknown".into(), ToString::to_string),
            kind: JobKind::Export,
            phase,
            outcome,
            progress: self.progress,
            cancelable: matches!(self.phase, Capturing | Ready | Building),
            diagnostics_link: format!(
                "datasets/{}/exports/{}/diagnostics",
                self.dataset_id, self.job_id
            ),
            payload: JobPayload::Export {
                images,
                objects: self.summary.as_ref().map_or(0, |s| count(s.objects)),
                omitted: self.summary.as_ref().map_or(0, |s| count(s.omitted_images)),
                expires_at: self.expires_at.to_rfc3339(),
            },
            recoverable_action: None,
        }
    }
}

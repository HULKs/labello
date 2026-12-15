//! Ordered dataset inspection. Timeline rows intentionally omit event payloads.
use crate::DecimalU64;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum InspectionSort {
    #[default]
    Path,
    LastChange,
    Status,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct InspectionQuery {
    pub search: String,
    pub workflow: Option<String>,
    pub class: Option<String>,
    pub status: Option<String>,
    pub actor: Option<String>,
    pub action: Option<String>,
    pub from: Option<String>,
    pub until: Option<String>,
    pub sort: InspectionSort,
    pub descending: bool,
    pub cursor: Option<String>,
    pub navigator: bool,
    pub locate: Option<String>,
    pub offset: Option<u32>,
    pub seek: Option<String>,
    pub previews: bool,
    pub layout: bool,
    pub limit: Option<u16>,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct InspectionTile {
    pub image_id: String,
    pub file_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub admin: Option<InspectionAdminColumns>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<InspectionPreview>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumb_hash: Option<Vec<u8>>,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema, Default)]
#[serde(rename_all = "camelCase")]
pub struct InspectionPreview {
    pub count: u32,
    pub marks: Vec<PreviewMark>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumb_hash: Option<Vec<u8>>,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PreviewMark {
    Box {
        class_id: String,
        bounds: [f32; 4],
    },
    Pose {
        class_id: String,
        points: Vec<(f32, f32, bool)>,
        edges: Vec<[u16; 2]>,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct InspectionNavigator {
    pub seek: String,
    pub position: Option<u32>,
    pub groups: Vec<InspectionGroup>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aspect_ratios: Vec<f32>,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
pub struct InspectionGroup {
    pub start: u32,
    pub label: String,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct InspectionAdminColumns {
    pub width: u32,
    pub height: u32,
    pub bytes: DecimalU64,
    pub canonical_path: String,
    pub completed_workflows: u32,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct InspectionPage {
    pub generation: String,
    pub workflow_names: BTreeMap<String, String>,
    pub total: DecimalU64,
    pub items: Vec<InspectionTile>,
    pub next_cursor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub navigator: Option<InspectionNavigator>,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct InspectionMetadata {
    pub width: u32,
    pub height: u32,
    pub bytes: DecimalU64,
    pub canonical_path: String,
    pub known_paths: Vec<String>,
    pub duplicate_paths: Vec<String>,
    pub workflow_status: BTreeMap<String, String>,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TimelineRow {
    pub sequence: DecimalU64,
    pub actor: String,
    pub action: String,
    pub timestamp: String,
    pub workflows: Vec<String>,
    pub decision: Option<String>,
    pub reason: Option<String>,
    pub exclusion_category: Option<String>,
    pub reviews: Vec<TimelineReview>,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TimelineReview {
    pub target: TimelineTarget,
    pub decision: String,
    pub comment: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum TimelineTarget {
    AnnotationVersion {
        annotation_id: String,
        version: u32,
    },
    MigrationDisposition {
        task_id: String,
        object_group_id: String,
        disposition_version: u32,
    },
    MigrationConfirmation {
        task_id: String,
        confirmation_hash: String,
    },
    Task {
        task_id: String,
    },
    Image {
        image_id: String,
    },
}

#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimelineQuery {
    pub pinned_sequence: Option<DecimalU64>,
    pub before: Option<DecimalU64>,
    pub limit: Option<u16>,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TimelinePage {
    pub pinned_sequence: DecimalU64,
    pub next_before: Option<DecimalU64>,
    pub items: Vec<TimelineRow>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InspectionReturn {
    pub request_id: String,
    pub expected_sequence: DecimalU64,
    pub task_ids: Vec<String>,
    pub reason: String,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct InspectionReturnResult {
    pub sequence: DecimalU64,
}

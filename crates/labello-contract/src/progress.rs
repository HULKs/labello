//! Whole-image progress before export class and split selection.
use crate::DecimalU64;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum DatasetProgress {
    Building { previous: Option<ProgressSample> },
    Ready { sample: ProgressSample },
    Unavailable { previous: Option<ProgressSample> },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProgressSample {
    pub revision: DecimalU64,
    pub sampled_at: String,
    pub indexed_images: u32,
    pub enabled_workflows: u32,
    pub complete_images: u32,
    pub outside_full_coverage: u32,
    pub unknown_images: u32,
    pub no_enabled_workflows: u32,
    /// Index is the number of remaining enabled workflows, including zero.
    pub remaining_histogram: Vec<u32>,
    pub next_action_breakdown: ImageActions,
    pub last_blockers: BTreeMap<String, ActionCounts>,
}

#[derive(Default, Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ActionCounts {
    pub needs_labeling: u32,
    pub needs_review: u32,
    pub preparation: u32,
    pub repair: u32,
}

#[derive(Default, Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ImageActions {
    pub labeling_only: u32,
    pub review_only: u32,
    pub mixed: u32,
    pub waiting_for_preparation: u32,
    pub needs_repair: u32,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ProgressImagePage {
    Building,
    Unavailable,
    #[serde(rename_all = "camelCase")]
    Ready {
        revision: DecimalU64,
        items: Vec<ProgressImage>,
        next_after: Option<String>,
    },
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProgressImage {
    pub image_id: String,
    pub remaining: Option<u32>,
    pub outside_full_coverage: bool,
    pub needs_repair: bool,
    pub review_only: bool,
    pub unknown: bool,
}

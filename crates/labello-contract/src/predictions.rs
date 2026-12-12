use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PredictionSelection {
    pub workflow_ids: BTreeSet<String>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GeneratePredictions {
    pub selection: PredictionSelection,
    pub revision: String,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PredictionBlocker {
    Disabled,
    ModelUnavailable,
    ModelIncompatible,
    ImagesUnavailable { count: u32 },
    ResultLimit { projected: u32, limit: u32 },
    ResultBytesLimit,
    GenerationFailed,
    Paused,
    JobActive,
    NoEligibleImages,
    CapacityReached,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PredictionScope {
    pub workflow_id: String,
    pub config_id: String,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum Preparation {
    Prepared,
    Pending,
    Failed { reason: PredictionBlocker },
    Paused { scope: PredictionScope },
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PredictionWorkflow {
    pub workflow_id: String,
    pub name: String,
    pub kind: String,
    pub config_id: String,
    pub preparation: Preparation,
    pub run_id: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PredictionEstimate {
    pub workflow_id: String,
    pub total: u32,
    pub reusable: u32,
    pub blockers: Vec<PredictionBlocker>,
    pub paused_scope: Option<PredictionScope>,
    pub run_id: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PredictionDryRun {
    pub workflows: Vec<PredictionEstimate>,
    pub revision: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ScopeAction {
    Reset,
    Resume,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ScopeSelection {
    Dataset {},
    Workflow {
        workflow_id: String,
    },
    Model {
        config_id: String,
    },
    Intersection {
        workflow_id: String,
        config_id: String,
    },
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PredictionScopeRequest {
    pub action: ScopeAction,
    pub scope: ScopeSelection,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangePredictionScope {
    #[serde(flatten)]
    pub request: PredictionScopeRequest,
    pub revision: String,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PredictionScopeState {
    pub workflow_id: String,
    pub config_id: String,
    pub paused: bool,
    pub run_id: Option<String>,
    pub updated_at: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PredictionScopePreview {
    pub revision: String,
    pub scopes: Vec<PredictionScopeState>,
    pub retained_results: u32,
    pub affected_runs: u32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paused_selection_fixture_decodes() {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Fixture {
            selection: PredictionSelection,
            dry_run: PredictionDryRun,
        }
        let f: Fixture =
            serde_json::from_str(include_str!("../fixtures/prediction-selection.json")).unwrap();
        let workflow = &f.dry_run.workflows[0];
        assert!(f.selection.workflow_ids.contains(&workflow.workflow_id));
        assert_eq!(workflow.blockers, [PredictionBlocker::Paused]);
        assert!(workflow.run_id.is_some());
    }
}

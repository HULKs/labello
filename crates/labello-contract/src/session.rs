//! Session and dataset catalog wire types for the shell.
//!
//! The JSON matches the representation these routes had before they joined
//! the contract, so the transitional egui client keeps reading them.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// The signed-in account and its session-bound CSRF token.
///
/// `Debug` redacts the token so it can never reach a log line.
#[derive(Clone, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub account: SessionAccount,
    /// Server-level permission to create and import datasets.
    pub can_create_datasets: bool,
    pub prelabel_available: bool,
    pub csrf_token: String,
}

impl std::fmt::Debug for SessionInfo {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("SessionInfo")
            .field("account", &self.account)
            .field("can_create_datasets", &self.can_create_datasets)
            .field("prelabel_available", &self.prelabel_available)
            .field("csrf_token", &"<redacted>")
            .finish()
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionAccount {
    /// Stable internal identity. Drafts and caches are owned by this ID.
    pub user_id: String,
    pub display_name: String,
    pub github_user_id: Option<String>,
    pub github_login: Option<String>,
    #[schemars(extend("format" = "date-time"))]
    pub created_at: String,
    #[schemars(extend("format" = "date-time"))]
    pub updated_at: String,
}

/// A dataset the session can open. Bootstrap administrators also see
/// datasets where they hold no role, with an empty `roles` list.
#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DatasetSummary {
    pub dataset_id: String,
    pub name: String,
    pub roles: Vec<DatasetRole>,
    /// Saturates at the unsigned 32-bit limit.
    pub total_images: u32,
}

/// A role in one dataset. `adjudicator` is retired: it is still reported for
/// accounts that hold it, and grants no current workflow.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DatasetRole {
    Annotator,
    Reviewer,
    Adjudicator,
    DataAdmin,
}

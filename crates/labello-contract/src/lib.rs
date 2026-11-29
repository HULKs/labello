//! Wire types for the bundled client's documented HTTP operations.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BuildIdentity {
    pub release_tag: Option<String>,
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

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ErrorCode {
    InvalidRequest,
    Unauthenticated,
    Forbidden,
    NotFound,
    Conflict,
    InternalError,
}

#[derive(Debug, Deserialize, Serialize, JsonSchema)]
pub struct FieldError {
    pub field: String,
    pub message: String,
}

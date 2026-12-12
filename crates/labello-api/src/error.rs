use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ApiError {
    #[error("invalid request")]
    Validation(Vec<labello_contract::FieldError>),

    #[error("bad request: {0}")]
    BadRequest(String),

    #[error("unauthorized: {0}")]
    Unauthorized(String),

    #[error("unauthorized: {0}")]
    RoleDenied(String),
    #[error("unauthorized: invalid or expired session")]
    SessionExpired,
    #[error("unauthorized: {0}")]
    Csrf(String),

    #[error("forbidden: {0}")]
    Forbidden(String),

    #[error("not found: {0}")]
    NotFound(String),

    #[error("configuration revision changed")]
    ConfigConflict(Vec<labello_contract::FieldError>),

    #[error("conflict: {0}")]
    Conflict(String),

    #[error("payload too large: {0}")]
    PayloadTooLarge(String),

    #[error("stored export archive exceeds the configured size limit")]
    ArchiveTooLarge,

    #[error("unprocessable entity: {0}")]
    Unprocessable(String),

    // Retain the public rejection while distinguishing enforced quotas from conflicts.
    #[error("{0}")]
    ResourceLimit(Box<ApiError>),

    // Some ownership denials deliberately use a public 404.
    #[error("{0}")]
    HiddenDenial(Box<ApiError>),

    #[error("invalid id: {0}")]
    InvalidId(#[from] labello_domain::IdValidationError),

    #[error("storage error: {0}")]
    Storage(#[from] labello_storage::StorageError),

    #[error("http client error: {0}")]
    Http(#[from] reqwest::Error),

    #[error("internal error: {0}")]
    Internal(String),

    #[error("serialization error: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ErrorBody<'a> {
    error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    field_errors: Option<&'a [labello_contract::FieldError]>,
}

impl aide::OperationOutput for ApiError {
    type Inner = labello_contract::ErrorEnvelope;
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status = self.status();
        let error_kind = self.kind();
        let mut response = (
            status,
            Json(ErrorBody {
                error: self.public_message(),
                field_errors: match &self {
                    Self::Validation(fields) | Self::ConfigConflict(fields) => Some(fields),
                    _ => None,
                },
            }),
        )
            .into_response();
        response
            .extensions_mut()
            .insert(crate::logging::FailureDiagnostic {
                error_kind,
                warn: matches!(self, Self::ResourceLimit(_) | Self::HiddenDenial(_)),
            });
        use labello_contract::ErrorCode;
        let code = match self {
            Self::Storage(labello_storage::StorageError::UnsupportedFocusRule) => {
                Some(ErrorCode::UnsupportedFocusRule)
            }
            Self::Storage(labello_storage::StorageError::StaleInspectionSequence) => {
                Some(ErrorCode::StaleInspectionSequence)
            }
            Self::Storage(labello_storage::StorageError::StaleInspectionCursor) => {
                Some(ErrorCode::StaleInspectionCursor)
            }
            Self::ConfigConflict(fields) => {
                response.extensions_mut().insert(fields);
                Some(ErrorCode::Conflict)
            }
            Self::Validation(fields) => {
                response.extensions_mut().insert(fields);
                Some(ErrorCode::Validation)
            }
            Self::ArchiveTooLarge => Some(ErrorCode::ArchiveTooLarge),
            Self::RoleDenied(_) => Some(ErrorCode::Forbidden),
            Self::SessionExpired => Some(ErrorCode::SessionExpired),
            Self::Csrf(_) => Some(ErrorCode::CsrfFailure),
            Self::ResourceLimit(_) if status == StatusCode::CONFLICT => Some(ErrorCode::Busy),
            _ => None,
        };
        if let Some(code) = code {
            response.extensions_mut().insert(code);
        }
        response
    }
}

impl ApiError {
    pub(crate) fn class_colour(
        path: String,
        correction: labello_domain::class_palette::ClassColourCorrection<'_>,
    ) -> Self {
        Self::Validation(
            correction
                .errors
                .into_iter()
                .map(|error| {
                    let mut params = std::collections::BTreeMap::new();
                    if let Some(nearest) = &correction.nearest {
                        params.insert("nearest".into(), nearest.clone());
                    }
                    if let Some(id) = error.other_class {
                        params.insert("classId".into(), id.into());
                    }
                    labello_contract::FieldError {
                        path: path.clone(),
                        code: error.code.into(),
                        params,
                    }
                })
                .collect(),
        )
    }

    fn status(&self) -> StatusCode {
        match self {
            ApiError::ResourceLimit(error) | ApiError::HiddenDenial(error) => error.status(),
            Self::Validation(_) | ApiError::BadRequest(_) => StatusCode::BAD_REQUEST,
            ApiError::InvalidId(_) => StatusCode::BAD_REQUEST,
            ApiError::Unauthorized(_)
            | Self::RoleDenied(_)
            | Self::Csrf(_)
            | Self::SessionExpired => StatusCode::UNAUTHORIZED,
            ApiError::Forbidden(_) => StatusCode::FORBIDDEN,
            ApiError::NotFound(_) => StatusCode::NOT_FOUND,
            ApiError::ConfigConflict(_) | ApiError::Conflict(_) => StatusCode::CONFLICT,
            Self::ArchiveTooLarge | ApiError::PayloadTooLarge(_) => StatusCode::PAYLOAD_TOO_LARGE,
            ApiError::Unprocessable(_) => StatusCode::UNPROCESSABLE_ENTITY,
            ApiError::Storage(labello_storage::StorageError::NotFound(_)) => StatusCode::NOT_FOUND,
            ApiError::Storage(
                labello_storage::StorageError::StaleInspectionCursor
                | labello_storage::StorageError::StaleInspectionSequence,
            ) => StatusCode::CONFLICT,
            ApiError::Storage(labello_storage::StorageError::AlreadyExists(_)) => {
                StatusCode::CONFLICT
            }
            ApiError::Storage(labello_storage::StorageError::OutsideDatasetRoot(_)) => {
                StatusCode::BAD_REQUEST
            }
            ApiError::Storage(labello_storage::StorageError::Unauthorized(_)) => {
                StatusCode::UNAUTHORIZED
            }
            ApiError::Storage(labello_storage::StorageError::InvalidAssignment(_)) => {
                StatusCode::BAD_REQUEST
            }
            ApiError::Storage(labello_storage::StorageError::InvalidCorrection(_)) => {
                StatusCode::BAD_REQUEST
            }
            ApiError::Storage(labello_storage::StorageError::Domain(
                labello_domain::DomainError::MissingRole { .. },
            )) => StatusCode::FORBIDDEN,
            ApiError::Storage(labello_storage::StorageError::Domain(
                labello_domain::DomainError::InvalidWorkflow(_),
            )) => StatusCode::CONFLICT,
            ApiError::Storage(labello_storage::StorageError::Domain(
                labello_domain::DomainError::InvalidKeybindings(_),
            )) => StatusCode::BAD_REQUEST,
            ApiError::Storage(labello_storage::StorageError::Domain(
                labello_domain::DomainError::KeybindingConflict { .. },
            )) => StatusCode::CONFLICT,
            ApiError::Storage(labello_storage::StorageError::AssignmentConflict(_)) => {
                StatusCode::CONFLICT
            }
            ApiError::Storage(_)
            | ApiError::Http(_)
            | ApiError::Internal(_)
            | ApiError::Json(_) => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    fn kind(&self) -> &'static str {
        match self {
            Self::ResourceLimit(_) => "resource_limit",
            Self::HiddenDenial(_) => "forbidden",
            Self::Validation(_) | Self::BadRequest(_) => "bad_request",
            Self::Unauthorized(_) | Self::RoleDenied(_) | Self::Csrf(_) | Self::SessionExpired => {
                "unauthorized"
            }
            Self::Forbidden(_) => "forbidden",
            Self::NotFound(_) => "not_found",
            Self::ConfigConflict(_) | Self::Conflict(_) => "conflict",
            Self::ArchiveTooLarge => "archive_too_large",
            Self::PayloadTooLarge(_) => "payload_too_large",
            Self::Unprocessable(_) => "unprocessable_entity",
            Self::InvalidId(_) => "invalid_id",
            Self::Storage(error) => error.kind(),
            Self::Http(_) => "http_client",
            Self::Internal(_) => "internal",
            Self::Json(_) => "serialization",
        }
    }

    fn public_message(&self) -> String {
        match self {
            Self::ResourceLimit(error) | Self::HiddenDenial(error) => error.public_message(),
            Self::Storage(labello_storage::StorageError::NotFound(_)) => "not found".to_string(),
            Self::Storage(labello_storage::StorageError::AlreadyExists(_)) => {
                "already exists".to_string()
            }
            Self::Storage(labello_storage::StorageError::OutsideDatasetRoot(_)) => {
                "path is outside the dataset root".to_string()
            }
            Self::Storage(labello_storage::StorageError::Unauthorized(_)) => {
                "unauthorized".to_string()
            }
            Self::Storage(labello_storage::StorageError::Domain(
                labello_domain::DomainError::MissingRole { .. },
            )) => "forbidden".into(),
            Self::Storage(labello_storage::StorageError::Domain(
                labello_domain::DomainError::InvalidWorkflow(message),
            )) => message.clone(),
            Self::Storage(labello_storage::StorageError::InvalidAssignment(message))
            | Self::Storage(labello_storage::StorageError::InvalidCorrection(message))
            | Self::Storage(labello_storage::StorageError::AssignmentConflict(message)) => {
                message.clone()
            }
            Self::Storage(labello_storage::StorageError::Domain(
                error @ (labello_domain::DomainError::InvalidKeybindings(_)
                | labello_domain::DomainError::KeybindingConflict { .. }),
            )) => error.to_string(),
            error if error.status().is_server_error() => "internal server error".to_string(),
            error => error.to_string(),
        }
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keybinding_validation_errors_are_client_errors() {
        let invalid = ApiError::Storage(labello_storage::StorageError::Domain(
            labello_domain::DomainError::InvalidKeybindings("missing action".to_string()),
        ));
        assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);

        let conflict = ApiError::Storage(labello_storage::StorageError::Domain(
            labello_domain::DomainError::KeybindingConflict {
                chord: "P".to_string(),
                actions: vec!["A".to_string(), "B".to_string()],
            },
        ));
        assert_eq!(conflict.status(), StatusCode::CONFLICT);
    }
}

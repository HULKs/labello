use axum::{
    Json,
    body::{Body, Bytes},
    extract::{Path, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use labello_domain::{DatasetId, DatasetRole, ExportOptions};
use labello_storage::export::{ExportFailure, ExportService};

use crate::{
    ApiState,
    auth::{actor_from_headers, ensure_dataset_role},
    error::{ApiError, ApiResult},
};

async fn authorize(state: &ApiState, headers: &HeaderMap, dataset: &DatasetId) -> ApiResult<()> {
    let actor = actor_from_headers(state, headers)?;
    let metadata = state.repo(dataset)?.load_dataset_config().await?;
    if metadata.dataset_id != *dataset {
        return Err(ApiError::NotFound("dataset".into()));
    }
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)
}

fn service(state: &ApiState) -> ApiResult<&ExportService> {
    state
        .export_service()
        .map(AsRef::as_ref)
        .ok_or_else(|| ApiError::Conflict("dataset export is unavailable on this server".into()))
}

pub(super) async fn capabilities(
    State(state): State<ApiState>,
    Path(dataset): Path<DatasetId>,
    headers: HeaderMap,
) -> ApiResult<Json<labello_client::ExportCapabilities>> {
    authorize(&state, &headers, &dataset).await?;
    let limits = state
        .export_service()
        .map_or_else(Default::default, |service| service.limits().clone());
    Ok(Json(labello_client::ExportCapabilities {
        available: state.export_service().is_some(),
        limits: serde_json::from_value(serde_json::to_value(limits)?)?,
    }))
}

pub(super) async fn preflight(
    State(state): State<ApiState>,
    Path(dataset): Path<DatasetId>,
    headers: HeaderMap,
    Json(options): Json<ExportOptions>,
) -> ApiResult<Json<labello_client::ExportJob>> {
    authorize(&state, &headers, &dataset).await?;
    let job = service(&state)?
        .admit(
            &dataset,
            state.repo(&dataset)?.as_ref().clone(),
            options,
            Some(actor_from_headers(&state, &headers)?.user_id),
            None,
        )
        .await
        .map_err(map_failure)?;
    convert_job(job)
}

pub(super) async fn list(
    State(state): State<ApiState>,
    Path(dataset): Path<DatasetId>,
    headers: HeaderMap,
) -> ApiResult<Json<Vec<labello_client::ExportJob>>> {
    authorize(&state, &headers, &dataset).await?;
    let jobs = service(&state)?.jobs(&dataset).await.map_err(map_failure)?;
    Ok(Json(
        jobs.into_iter()
            .map(|job| convert_job(job).map(|Json(job)| job))
            .collect::<ApiResult<_>>()?,
    ))
}

pub(super) async fn status(
    State(state): State<ApiState>,
    Path((dataset, job)): Path<(DatasetId, String)>,
    headers: HeaderMap,
) -> ApiResult<Json<labello_client::ExportJob>> {
    authorize(&state, &headers, &dataset).await?;
    convert_job(
        service(&state)?
            .job(&dataset, &job)
            .await
            .map_err(map_failure)?,
    )
}

pub(super) async fn start(
    State(state): State<ApiState>,
    Path((dataset, job)): Path<(DatasetId, String)>,
    headers: HeaderMap,
) -> ApiResult<Json<labello_client::ExportJob>> {
    authorize(&state, &headers, &dataset).await?;
    convert_job(
        service(&state)?
            .start(&dataset, &job)
            .await
            .map_err(map_failure)?,
    )
}

pub(super) async fn cancel(
    State(state): State<ApiState>,
    Path((dataset, job)): Path<(DatasetId, String)>,
    headers: HeaderMap,
) -> ApiResult<Json<labello_client::ExportJob>> {
    authorize(&state, &headers, &dataset).await?;
    convert_job(
        service(&state)?
            .cancel(&dataset, &job)
            .await
            .map_err(map_failure)?,
    )
}

pub(super) async fn download(
    State(state): State<ApiState>,
    Path(path): Path<labello_contract::ExportPath>,
    headers: HeaderMap,
    method: Method,
) -> ApiResult<Response> {
    let dataset = DatasetId::from(path.dataset_id);
    let job = path.job_id;
    authorize(&state, &headers, &dataset).await?;
    let (file, job, permit) = service(&state)?
        .open_download(&dataset, &job, method != Method::HEAD)
        .await
        .map_err(|failure| match failure {
            ExportFailure::Limit => ApiError::ArchiveTooLarge,
            other => map_failure(other),
        })?;
    // Recheck after checksum I/O so a revoked role/session cannot gain a new stream.
    authorize(&state, &headers, &dataset).await?;
    let digest = job
        .archive_blake3
        .as_deref()
        .ok_or_else(|| ApiError::Internal("missing archive digest".into()))?;
    let etag = format!(r#""{digest}""#);
    if headers
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .any(|tag| tag == "*" || tag.strip_prefix("W/").unwrap_or(tag) == etag)
    {
        return Ok((
            StatusCode::NOT_MODIFIED,
            [
                (header::ETAG, etag),
                (header::CACHE_CONTROL, "private, no-store".into()),
            ],
        )
            .into_response());
    }
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        let file = tokio::fs::File::from_std(file);
        let stream = futures::stream::try_unfold((file, permit), |(mut file, permit)| async move {
            use tokio::io::AsyncReadExt;
            let mut buffer = vec![0_u8; 64 * 1024];
            let count = file.read(&mut buffer).await?;
            if count == 0 {
                return Ok::<_, std::io::Error>(None);
            }
            buffer.truncate(count);
            Ok(Some((Bytes::from(buffer), (file, permit))))
        });
        Body::from_stream(stream)
    };
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/zip".to_owned()),
            (header::ETAG, etag),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"labello-export-{}.zip\"", job.job_id),
            ),
            (
                header::CONTENT_LENGTH,
                job.archive_bytes
                    .ok_or_else(|| ApiError::Internal("invalid export artifact metadata".into()))?
                    .to_string(),
            ),
            (header::CACHE_CONTROL, "private, no-store".to_owned()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_owned()),
        ],
        body,
    )
        .into_response())
}

fn convert_job(
    job: labello_storage::export::ExportJob,
) -> ApiResult<Json<labello_client::ExportJob>> {
    // Storage and client own separate contracts; the API checks their wire compatibility.
    Ok(Json(serde_json::from_value(serde_json::to_value(job)?)?))
}

pub(super) fn map_failure(failure: ExportFailure) -> ApiError {
    let message = failure.to_string();
    match failure {
        ExportFailure::NotFound => ApiError::NotFound(message),
        ExportFailure::Busy => ApiError::ResourceLimit(Box::new(ApiError::Conflict(message))),
        ExportFailure::NotReady | ExportFailure::SourceChanged => ApiError::Conflict(message),
        ExportFailure::Limit => ApiError::PayloadTooLarge(message),
        ExportFailure::Policy(_)
        | ExportFailure::InvalidInput
        | ExportFailure::AmbiguousObjects
        | ExportFailure::UnmappedObjects
        | ExportFailure::UnavailableOriginal
        | ExportFailure::UnsupportedImage => ApiError::Unprocessable(message),
        ExportFailure::Cancelled | ExportFailure::Interrupted => ApiError::Conflict(message),
        ExportFailure::Storage | ExportFailure::Verification => ApiError::Internal(message),
    }
}

#[cfg(test)]
mod tests;

#[derive(serde::Deserialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ExportSelection {
    options: ExportOptions,
}
#[derive(serde::Deserialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SubmitExport {
    dataset_id: String,
    options: ExportOptions,
    revision: String,
}
#[derive(serde::Serialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(rename_all = "camelCase")]
pub(super) struct ExportPreview {
    revision: String,
    classes: Vec<labello_domain::ExportClassMapping>,
    included_images: u32,
    empty_images: u32,
    objects: u32,
    source_bytes: String,
    omitted_images: u32,
    omission_counts: std::collections::BTreeMap<labello_domain::ExportOmissionReason, u32>,
    omitted_samples: Vec<labello_storage::export::ExportOmittedImage>,
    blocking_images: u32,
    blockers: Vec<Blocker>,
}
#[derive(serde::Serialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(rename_all = "camelCase")]
struct Blocker {
    #[serde(skip_serializing_if = "Option::is_none")]
    image_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    projected_bytes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    limit_bytes: Option<String>,
    reason: String,
    row: Option<u32>,
    target: String,
    memberships: Vec<String>,
}
impl From<labello_storage::export::ExportBlocker> for Blocker {
    fn from(b: labello_storage::export::ExportBlocker) -> Self {
        use labello_domain::ExportPolicyError;
        let (reason, row) = match b.reason {
            ExportFailure::Policy(ExportPolicyError::IncompatiblePoseRow { row }) => {
                ("incompatible_pose_row".into(), Some(count(row)))
            }
            ExportFailure::Policy(policy) => (
                serde_json::to_value(policy)
                    .expect("export policy")
                    .as_str()
                    .expect("unit policy")
                    .into(),
                None,
            ),
            failure => (
                serde_json::to_value(failure)
                    .expect("export failure")
                    .as_str()
                    .expect("unit failure")
                    .into(),
                None,
            ),
        };
        Self {
            image_id: Some(b.image_id.to_string()),
            projected_bytes: None,
            limit_bytes: None,
            reason,
            row,
            target: b.target,
            memberships: b.memberships,
        }
    }
}
fn count(n: usize) -> u32 {
    n.try_into().unwrap_or(u32::MAX)
}
contract_schema!(ExportSelection);
contract_schema!(SubmitExport);
contract_schema!(ExportPreview);

pub(super) async fn dry_run(
    State(state): State<ApiState>,
    Path(path): Path<super::admin_config::DatasetPath>,
    headers: HeaderMap,
    Json(input): Json<ExportSelection>,
) -> ApiResult<Json<ExportPreview>> {
    let dataset = DatasetId::from(path.dataset_id);
    authorize(&state, &headers, &dataset).await?;
    let (revision, summary) = service(&state)?
        .dry_run(
            &dataset,
            state.repo(&dataset)?.as_ref().clone(),
            input.options,
        )
        .await
        .map_err(|failure| match failure {
            ExportFailure::Policy(policy) => {
                use labello_domain::ExportPolicyError::*;
                let (field, code) = match policy {
                    NoSplits => ("options.splits", "noSplits"),
                    InvalidClassOrder => ("options.classOrder", "invalidClassOrder"),
                    SelectionSize => ("options.classes", "selectionSize"),
                    AmbiguousClass => ("options.classes", "ambiguousClass"),
                    IncompatibleSkeletons => ("options.classes", "incompatibleSkeletons"),
                    _ => ("options.classes", "incompatibleSelection"),
                };
                ApiError::Validation(vec![super::admin_config::field(field, code)])
            }
            other => map_failure(other),
        })?;
    let mut blockers: Vec<_> = summary.blockers.into_iter().map(Blocker::from).collect();
    if let Some(quota) = summary.archive_quota {
        blockers.push(Blocker {
            image_id: None,
            reason: "archiveQuota".into(),
            row: None,
            target: "selection".into(),
            projected_bytes: Some(quota.projected.to_string()),
            limit_bytes: Some(quota.limit.to_string()),
            memberships: vec![],
        });
    }
    Ok(Json(ExportPreview {
        revision,
        classes: summary.classes,
        included_images: count(summary.included_images),
        empty_images: count(summary.empty_images),
        objects: count(summary.objects),
        source_bytes: summary.source_bytes.to_string(),
        omitted_images: count(summary.omitted_images),
        omission_counts: summary
            .omission_counts
            .into_iter()
            .map(|(r, n)| (r, count(n)))
            .collect(),
        omitted_samples: summary.omitted_samples,
        blocking_images: count(summary.blocking_images),
        blockers,
    }))
}

pub(super) async fn submit(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(input): Json<SubmitExport>,
) -> ApiResult<Json<labello_contract::jobs::JobResource>> {
    let dataset = DatasetId::from(input.dataset_id);
    authorize(&state, &headers, &dataset).await?;
    let actor = actor_from_headers(&state, &headers)?;
    if input.revision.len() != 64 || !input.revision.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ApiError::Validation(vec![super::admin_config::field(
            "revision",
            "invalidRevision",
        )]));
    }
    let job = service(&state)?
        .admit(
            &dataset,
            state.repo(&dataset)?.as_ref().clone(),
            input.options,
            Some(actor.user_id),
            Some(input.revision),
        )
        .await
        .map_err(|e| match e {
            ExportFailure::SourceChanged => {
                ApiError::ConfigConflict(vec![super::admin_config::field(
                    "revision",
                    "staleRevision",
                )])
            }
            other => map_failure(other),
        })?;
    Ok(Json(job.resource()))
}

#[derive(serde::Deserialize, schemars::JsonSchema)]
pub(super) struct PageQuery {
    offset: Option<u32>,
    limit: Option<u32>,
}
#[derive(serde::Serialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(rename_all = "camelCase")]
pub(super) struct ExportDiagnostics {
    rows: Vec<DiagnosticRow>,
    next_offset: Option<u32>,
}
#[derive(serde::Serialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(rename_all = "camelCase")]
enum DiagnosticRow {
    Omitted(labello_storage::export::ExportOmittedImage),
    Blocked(Blocker),
}
contract_schema!(ExportDiagnostics);
pub(super) async fn diagnostics(
    State(state): State<ApiState>,
    Path(path): Path<labello_contract::ExportPath>,
    headers: HeaderMap,
    axum::extract::Query(query): axum::extract::Query<PageQuery>,
) -> ApiResult<Json<ExportDiagnostics>> {
    let dataset = DatasetId::from(path.dataset_id);
    authorize(&state, &headers, &dataset).await?;
    let offset = query.offset.unwrap_or(0);
    let limit = query.limit.unwrap_or(50);
    if !(1..=100).contains(&limit) {
        return Err(ApiError::BadRequest("invalid page size".into()));
    }
    let mut rows = service(&state)?
        .diagnostics(&dataset, &path.job_id, offset as usize, limit as usize + 1)
        .await
        .map_err(map_failure)?;
    let next_offset = (rows.len() > limit as usize).then(|| offset.saturating_add(limit));
    rows.truncate(limit as usize);
    let rows = rows
        .into_iter()
        .map(|row| match row {
            labello_storage::export::ExportDiagnostic::Omitted(v) => DiagnosticRow::Omitted(v),
            labello_storage::export::ExportDiagnostic::Blocked(v) => {
                DiagnosticRow::Blocked(v.into())
            }
        })
        .collect();
    Ok(Json(ExportDiagnostics { rows, next_offset }))
}

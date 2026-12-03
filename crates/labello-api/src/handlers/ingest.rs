use super::DatasetPath;
use axum::{
    Json,
    extract::{Multipart, Path, Query, State},
    http::HeaderMap,
};
use labello_client::{IngestJob, IngestJobStatus};
use labello_domain::{DatasetId, DatasetRole};

use crate::{
    ApiState,
    auth::{actor_from_headers, ensure_dataset_role},
    error::{ApiError, ApiResult},
};

const MAX_INGEST_REPORT_DETAILS: usize = 100;

pub(super) async fn ingest_dataset(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
) -> ApiResult<Json<labello_client::IngestReport>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    tracing::info!(
        event = "ingest.started",
        dataset_id = %dataset_id,
        actor_user_id = %actor.user_id,
        mode = "synchronous",
        "dataset ingest started"
    );
    let started = std::time::Instant::now();
    let report = storage_ingest_to_client(repo.ingest_images().await?);
    tracing::info!(
        event = "ingest.completed",
        dataset_id = %dataset_id,
        mode = "synchronous",
        latency_ms = started.elapsed().as_millis() as u64,
        discovered_files = report.discovered_files,
        new_images = report.new_images,
        duplicate_files = report.duplicate_files.len(),
        unreadable_files = report.unreadable_files.len(),
        "dataset ingest completed"
    );
    Ok(Json(report))
}

pub(super) async fn start_ingest_job(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
) -> ApiResult<Json<IngestJob>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    if metadata.dataset_id != dataset_id {
        return Err(ApiError::NotFound("dataset".into()));
    }
    let job = state.start_ingest(metadata, actor.user_id, None).await?;
    Ok(Json(legacy_job(job)))
}

pub(super) async fn get_ingest_job(
    State(state): State<ApiState>,
    Path((dataset_id, job_id)): Path<(DatasetId, String)>,
    headers: HeaderMap,
) -> ApiResult<Json<IngestJob>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    let id = super::jobs::parse_id(&job_id)?;
    let job = state.ingest_jobs.get(id).await?;
    if job.dataset != dataset_id {
        return Err(ApiError::NotFound("job".into()));
    }
    Ok(Json(legacy_job(job)))
}

fn legacy_job(job: labello_storage::ingest_jobs::IngestControl) -> IngestJob {
    use labello_contract::jobs::JobOutcome;
    let status = match job.outcome {
        Some(JobOutcome::Completed) => IngestJobStatus::Completed,
        None => IngestJobStatus::Running,
        Some(_) => IngestJobStatus::Failed,
    };
    IngestJob {
        job_id: job.id.to_string(),
        dataset_id: job.dataset,
        status,
        report: job.report.map(storage_ingest_to_client),
        error: job
            .outcome
            .filter(|o| *o != JobOutcome::Completed)
            .map(|_| "ingest stopped".into()),
    }
}

#[derive(serde::Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct UploadQuery {
    root: String,
    #[serde(default = "default_upload_ingest")]
    ingest: bool,
}

fn default_upload_ingest() -> bool {
    true
}

pub(super) async fn upload_images(
    State(state): State<ApiState>,
    Path(DatasetPath { dataset_id }): Path<DatasetPath>,
    Query(query): Query<UploadQuery>,
    headers: HeaderMap,
    aide::NoApi(mut multipart): aide::NoApi<Multipart>,
) -> ApiResult<Json<labello_client::IngestReport>> {
    let dataset_id = DatasetId::from(dataset_id);
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    let root = normalize_upload_root(&query.root)?;
    repo.safe_relative_root(&root)?;
    let mut uploads = Vec::new();
    while let Some(field) = multipart.next_field().await.map_err(multipart_error)? {
        if field.name() != Some("files") {
            continue;
        }
        let Some(file_name) = field.file_name().map(str::to_string) else {
            continue;
        };
        let relative_path = upload_relative_path(&root, &file_name)?;
        let bytes = field.bytes().await.map_err(multipart_error)?;
        uploads.push((relative_path, bytes));
    }
    let written_files = uploads.len();
    if written_files == 0 {
        return Err(ApiError::BadRequest(
            "upload contained no files".to_string(),
        ));
    }
    let report = repo
        .publish_uploads(actor.user_id.clone(), root, uploads, query.ingest)
        .await?;
    let report = storage_ingest_to_client(report);
    tracing::info!(
        event = "upload.completed",
        dataset_id = %dataset_id,
        actor_user_id = %actor.user_id,
        written_files,
        ingest_requested = query.ingest,
        new_images = report.new_images,
        "image upload completed"
    );
    Ok(Json(report))
}

fn storage_ingest_to_client(report: labello_storage::IngestReport) -> labello_client::IngestReport {
    labello_client::IngestReport {
        discovered_files: report.discovered_files,
        new_images: report.new_images,
        duplicate_files: report
            .duplicate_files
            .into_iter()
            .take(MAX_INGEST_REPORT_DETAILS)
            .map(|duplicate| labello_client::DuplicateImage {
                image_id: duplicate.image_id,
                canonical_path: duplicate.canonical_path,
                duplicate_path: duplicate.duplicate_path,
                blake3: duplicate.blake3,
            })
            .collect(),
        changed_paths: report
            .changed_paths
            .into_iter()
            .take(MAX_INGEST_REPORT_DETAILS)
            .map(|changed| labello_client::ChangedPath {
                relative_path: changed.relative_path,
                previous_blake3: changed.previous_blake3,
                current_blake3: changed.current_blake3,
            })
            .collect(),
        unreadable_files: report
            .unreadable_files
            .into_iter()
            .take(MAX_INGEST_REPORT_DETAILS)
            .collect(),
    }
}

fn normalize_upload_root(root: &str) -> ApiResult<String> {
    let root = root.trim().trim_matches('/').to_string();
    if root.is_empty() {
        Err(ApiError::BadRequest(
            "upload root cannot be empty".to_string(),
        ))
    } else {
        Ok(root)
    }
}

fn upload_relative_path(root: &str, file_name: &str) -> ApiResult<String> {
    let file_name = file_name.trim().trim_matches('/').replace('\\', "/");
    if file_name.is_empty() {
        return Err(ApiError::BadRequest(
            "upload file name is empty".to_string(),
        ));
    }
    Ok(format!("{root}/{file_name}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caps_ingest_report_details() {
        let report = labello_storage::IngestReport {
            duplicate_files: (0..150)
                .map(|index| labello_storage::DuplicateImage {
                    image_id: labello_domain::ImageId::from(format!("img_{index}")),
                    canonical_path: format!("images/{index}.png"),
                    duplicate_path: format!("dupes/{index}.png"),
                    blake3: format!("hash_{index}"),
                })
                .collect(),
            changed_paths: (0..150)
                .map(|index| labello_storage::ChangedPath {
                    relative_path: format!("images/{index}.png"),
                    previous_blake3: format!("old_{index}"),
                    current_blake3: format!("new_{index}"),
                })
                .collect(),
            unreadable_files: (0..150).map(|index| format!("bad/{index}.png")).collect(),
            ..Default::default()
        };

        let report = storage_ingest_to_client(report);

        assert_eq!(report.duplicate_files.len(), MAX_INGEST_REPORT_DETAILS);
        assert_eq!(report.changed_paths.len(), MAX_INGEST_REPORT_DETAILS);
        assert_eq!(report.unreadable_files.len(), MAX_INGEST_REPORT_DETAILS);
    }
}

pub(super) fn multipart_error(error: axum::extract::multipart::MultipartError) -> ApiError {
    let limited = error.status() == axum::http::StatusCode::PAYLOAD_TOO_LARGE;
    let rejection = ApiError::BadRequest(error.to_string());
    if limited {
        ApiError::ResourceLimit(Box::new(rejection))
    } else {
        rejection
    }
}

#[cfg(test)]
mod logging_tests {
    use tower::ServiceExt;

    #[tokio::test]
    async fn multipart_stream_limit_keeps_public_400_and_warn_diagnostic() {
        let app = crate::handlers::fixtures::multipart_app();
        let response = app.oneshot(axum::http::Request::builder().method("POST").uri("/")
            .header(axum::http::header::CONTENT_TYPE, "multipart/form-data; boundary=fixture")
            .body(axum::body::Body::from("--fixture\r\nContent-Disposition: form-data; name=\"files\"\r\n\r\nfixture\r\n--fixture--\r\n"))
            .unwrap()).await.unwrap();
        assert_eq!(response.status(), axum::http::StatusCode::BAD_REQUEST);
        let diagnostic = response
            .extensions()
            .get::<crate::logging::FailureDiagnostic>()
            .unwrap();
        assert_eq!(diagnostic.error_kind, "resource_limit");
        assert!(diagnostic.warn);
    }
}

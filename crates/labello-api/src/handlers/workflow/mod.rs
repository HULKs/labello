use super::inspection;
use axum::{
    Json,
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
};
use labello_domain::{DatasetId, DatasetRole, ImageId};
use labello_wire::AppendEventRequest;

use crate::{
    ApiState,
    auth::{actor_from_headers, ensure_any_dataset_role, ensure_dataset_role},
    error::{ApiError, ApiResult},
};

mod event_policy;
use event_policy::{construct_annotation_mutation, validate_admin_repair_payload};
pub(crate) async fn get_image_state(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
) -> ApiResult<Json<labello_domain::ImageStateResponse>> {
    image_id.validate_path_segment()?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    repo.load_image_record(&image_id).await?;
    Ok(Json(labello_domain::ImageStateResponse(
        repo.load_image_state(&image_id).await?,
    )))
}

pub(crate) async fn get_review_submitters(
    State(state): State<ApiState>,
    Path(path): Path<inspection::ImagePath>,
    headers: HeaderMap,
) -> ApiResult<Json<Vec<labello_wire::ReviewSubmitter>>> {
    let dataset_id = DatasetId::from(path.dataset_id);
    let image_id = ImageId::from(path.image_id);
    image_id.validate_path_segment()?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    repo.load_image_record(&image_id).await?;
    let image_state = repo.load_image_state(&image_id).await?;
    let accounts = state.server_store.users()?;
    let tasks: std::collections::BTreeSet<_> = image_state
        .review_rounds
        .keys()
        .chain(image_state.migration_confirmations.keys())
        .collect();
    Ok(Json(
        tasks
            .into_iter()
            .filter_map(|task| image_state.review_submitter(task).map(|user| (task, user)))
            .map(|(task_id, user_id)| {
                let account = accounts.iter().find(|account| &account.user_id == user_id);
                labello_wire::ReviewSubmitter {
                    image_id: image_id.clone(),
                    task_id: task_id.clone(),
                    user_id: user_id.clone(),
                    github_login: account.and_then(|account| account.github_login.clone()),
                    github_user_id: account.and_then(|account| account.github_user_id.clone()),
                }
            })
            .collect(),
    ))
}

pub(crate) async fn get_image_reasons(
    State(state): State<ApiState>,
    Path(path): Path<inspection::ImagePath>,
    headers: HeaderMap,
) -> ApiResult<Json<Vec<labello_wire::WorkflowReasonEntry>>> {
    let dataset_id = DatasetId::from(path.dataset_id);
    let image_id = ImageId::from(path.image_id);
    image_id.validate_path_segment()?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    repo.load_image_record(&image_id).await?;
    let events = repo.load_events(&image_id).await?;
    let image_state = labello_domain::rebuild_state(image_id, &events)
        .map_err(labello_storage::StorageError::from)?;
    let accounts: std::collections::BTreeMap<_, _> = state
        .server_store
        .users()?
        .into_iter()
        .map(|account| (account.user_id.clone(), account))
        .collect();
    super::contract::exact_json(
        labello_domain::workflow_reasons(&image_state, &events)
            .into_iter()
            .map(|reason| {
                let author = accounts.get(&reason.actor_user_id).map(|account| {
                    labello_wire::WorkflowReasonAuthor {
                        github_login: account.github_login.clone(),
                        github_user_id: account.github_user_id.clone(),
                    }
                });
                labello_wire::WorkflowReasonEntry { reason, author }
            })
            .collect(),
    )
}

pub(crate) async fn get_image_record(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
) -> ApiResult<Json<labello_domain::ImageRecord>> {
    image_id.validate_path_segment()?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    let record = repo.load_image_record(&image_id).await?;
    Ok(Json(record))
}

pub(crate) async fn get_original_detail(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
) -> ApiResult<impl IntoResponse> {
    image_id.validate_path_segment()?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    ensure_any_dataset_role(&repo.load_dataset_config().await?, &actor)?;
    let record = repo.load_image_record(&image_id).await?;
    let bytes = state
        .previews
        .original_detail(&repo, &record)
        .await
        .map_err(preview_error)?;
    revalidate_preview_access(&state, &headers, &repo, &record).await?;
    let format = image::ImageFormat::from_path(&record.canonical_path)
        .map_err(|_| preview_error(labello_storage::PreviewError::Source))?;
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, format.to_mime_type().to_string()),
            (header::CACHE_CONTROL, "private, no-store".to_string()),
        ],
        Bytes::from(bytes),
    ))
}

#[derive(serde::Deserialize)]
pub(crate) struct EncodedPreviewQuery {
    #[serde(default)]
    profile: labello_wire::ImagePreviewProfile,
}

pub(crate) async fn get_encoded_preview(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    Query(query): Query<EncodedPreviewQuery>,
    headers: HeaderMap,
) -> ApiResult<impl IntoResponse> {
    image_id.validate_path_segment()?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    ensure_any_dataset_role(&repo.load_dataset_config().await?, &actor)?;
    let record = repo.load_image_record(&image_id).await?;
    let profile = match query.profile {
        labello_wire::ImagePreviewProfile::ThumbnailV1 => {
            labello_storage::PreviewProfile::ThumbnailV1
        }
        labello_wire::ImagePreviewProfile::StandardV1 => {
            labello_storage::PreviewProfile::StandardV1
        }
        labello_wire::ImagePreviewProfile::DataSaverV1 => {
            labello_storage::PreviewProfile::DataSaverV1
        }
    };
    let preview = state
        .previews
        .get(&repo, &record, profile)
        .await
        .map_err(preview_error)?;
    revalidate_preview_access(&state, &headers, &repo, &record).await?;
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "image/webp".to_string()),
            (header::CACHE_CONTROL, "private, no-store".to_string()),
            (
                header::HeaderName::from_static("x-image-width"),
                preview.width.to_string(),
            ),
            (
                header::HeaderName::from_static("x-image-height"),
                preview.height.to_string(),
            ),
            (
                header::HeaderName::from_static("x-original-width"),
                preview.original_width.to_string(),
            ),
            (
                header::HeaderName::from_static("x-original-height"),
                preview.original_height.to_string(),
            ),
            (
                header::HeaderName::from_static("x-preview-profile"),
                profile.name().to_string(),
            ),
        ],
        Bytes::from(preview.webp),
    ))
}

async fn revalidate_preview_access(
    state: &ApiState,
    headers: &HeaderMap,
    repo: &labello_storage::DatasetRepository,
    record: &labello_domain::ImageRecord,
) -> ApiResult<()> {
    // A worker can outlive a session, permission, or index change.
    let actor = actor_from_headers(state, headers)?;
    ensure_any_dataset_role(&repo.load_dataset_config().await?, &actor)?;
    let current = repo.load_image_record(&record.image_id).await?;
    if current.blake3 != record.blake3 || current.canonical_path != record.canonical_path {
        return Err(preview_error(labello_storage::PreviewError::SourceChanged));
    }
    Ok(())
}

fn preview_error(error: labello_storage::PreviewError) -> ApiError {
    use labello_storage::PreviewError;
    // These variants have static messages; never attach source paths or decoder text.
    match error {
        PreviewError::SourceLimit | PreviewError::DecoderLimit => {
            ApiError::PayloadTooLarge(error.to_string())
        }
        PreviewError::Busy | PreviewError::Quota | PreviewError::SourceChanged => {
            ApiError::Conflict(error.to_string())
        }
        PreviewError::Source | PreviewError::Decode => ApiError::Unprocessable(error.to_string()),
        PreviewError::Configuration | PreviewError::Cache | PreviewError::Encode => {
            ApiError::Internal(error.to_string())
        }
    }
}

pub(crate) async fn append_admin_repair_event(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
    Json(request): Json<AppendEventRequest>,
) -> ApiResult<Json<labello_domain::EventLogEntry>> {
    image_id.validate_path_segment()?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    let mut image_state = repo.load_image_state(&image_id).await?;
    validate_admin_repair_payload(&metadata, &image_id, &image_state, &request.payload)?;
    let expected_sequence = image_state.current_sequence;
    let timestamp = labello_domain::now();
    let payload = construct_annotation_mutation(&actor, &image_state, timestamp, request.payload)?;
    image_state
        .preview_command_payload(&labello_domain::EventLogEntry::new(
            image_state.current_sequence + 1,
            image_id.clone(),
            actor.user_id.clone(),
            DatasetRole::DataAdmin,
            timestamp,
            payload.clone(),
        ))
        .map_err(|error| ApiError::BadRequest(error.to_string()))?;
    Ok(Json(
        repo.append_admin_repair_payload(&actor.user_id, &image_id, expected_sequence, payload)
            .await?,
    ))
}

pub(crate) async fn rebuild_image(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
) -> ApiResult<Json<labello_domain::ImageStateResponse>> {
    image_id.validate_path_segment()?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    repo.load_image_record(&image_id).await?;
    Ok(Json(labello_domain::ImageStateResponse(
        repo.rebuild_image_state(&image_id).await?,
    )))
}

pub(crate) async fn current_user_activity(
    State(state): State<ApiState>,
    Path(path): Path<super::DatasetPath>,
    headers: HeaderMap,
) -> ApiResult<axum::response::Response> {
    let dataset_id = DatasetId::from(path.dataset_id);
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    if metadata.dataset_id != dataset_id {
        return Err(ApiError::Internal("inconsistent dataset identity".into()));
    }
    ensure_any_dataset_role(&metadata, &actor)?;
    // A cold scan can cross midnight. Retry once for the new server day instead
    // of returning an old window with a sample timestamp from the next day.
    for _ in 0..2 {
        let window = labello_domain::UtcActivityWindow::containing(labello_domain::now());
        let counts = repo.daily_activity(&actor.user_id, window).await?;
        inspection::warm_grid(&state, &dataset_id, repo.clone());
        let stats = repo.statistics_snapshot().await?;
        let sampled_at = labello_domain::now();
        if window.contains(sampled_at) {
            let header = labello_domain::reads::CurrentUserActivity::sample(
                dataset_id,
                actor.user_id,
                &stats,
                sampled_at,
                counts,
            );
            return super::statistics::response(header);
        }
    }
    Err(ApiError::Conflict("Activity window changed; retry.".into()))
}

pub(crate) async fn stats(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
) -> ApiResult<impl IntoResponse> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    let mut stats = repo.dataset_stats().await?;
    if let Some(contributors) = &mut stats.contributors {
        for account in state.server_store.users()? {
            if let Some(contributor) = contributors.get_mut(&account.user_id) {
                contributor.display_name = account.display_name;
                contributor.github_user_id = account.github_user_id;
            }
        }
    }
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(stats),
    ))
}

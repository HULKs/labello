use super::*;
use labello_contract::{DecimalU64, inspection::*};
use labello_domain::{ImageId, ReturnToReviewRequest};
use schemars::JsonSchema;
use serde::Deserialize;

pub(super) async fn private_response(
    mut response: axum::response::Response,
) -> axum::response::Response {
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    response
}

#[derive(Deserialize, JsonSchema)]
pub(super) struct CatalogPath {
    dataset_id: String,
}

#[derive(Deserialize, JsonSchema)]
pub(super) struct ImagePath {
    dataset_id: String,
    image_id: String,
}

async fn config_for_path<'a>(
    repo: &'a labello_storage::DatasetRepository,
    dataset: &DatasetId,
) -> ApiResult<(tokio::sync::RwLockReadGuard<'a, ()>, DatasetMetadata)> {
    let (guard, metadata) = repo.config_reader().await?;
    if &metadata.dataset_id != dataset {
        return Err(ApiError::NotFound("dataset".into()));
    }
    Ok((guard, metadata))
}

pub(super) async fn list(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(path): Path<CatalogPath>,
    Query(query): Query<InspectionQuery>,
) -> ApiResult<Json<InspectionPage>> {
    let actor = actor_from_headers(&state, &headers)?;
    let dataset = DatasetId::from(path.dataset_id);
    let repo = state.repo(&dataset)?;
    let (_guard, metadata) = config_for_path(&repo, &dataset).await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    Ok(Json(repo.ordered_inspection(&metadata, query).await?))
}

pub(super) async fn detail(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(path): Path<ImagePath>,
) -> ApiResult<Json<InspectionMetadata>> {
    let actor = actor_from_headers(&state, &headers)?;
    let dataset = DatasetId::from(path.dataset_id);
    let repo = state.repo(&dataset)?;
    let (_guard, metadata) = config_for_path(&repo, &dataset).await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    let id = ImageId::from(path.image_id);
    id.validate_path_segment()?;
    let item = repo
        .image_explorer_item(repo.load_image_record(&id).await?, &metadata.tasks)
        .await?;
    let image = item.image;
    Ok(Json(InspectionMetadata {
        width: image.width,
        height: image.height,
        bytes: DecimalU64(image.byte_size),
        canonical_path: image.canonical_path,
        known_paths: image.known_paths,
        duplicate_paths: image.duplicate_paths,
        workflow_status: item
            .task_statuses
            .into_iter()
            .map(|(id, status)| {
                (
                    id.to_string(),
                    serde_json::to_value(status)
                        .unwrap()
                        .as_str()
                        .unwrap()
                        .into(),
                )
            })
            .collect(),
    }))
}

pub(super) async fn timeline(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(path): Path<ImagePath>,
    Query(query): Query<TimelineQuery>,
) -> ApiResult<Json<TimelinePage>> {
    let actor = actor_from_headers(&state, &headers)?;
    let dataset = DatasetId::from(path.dataset_id);
    let repo = state.repo(&dataset)?;
    let (_guard, metadata) = config_for_path(&repo, &dataset).await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    let id = ImageId::from(path.image_id);
    id.validate_path_segment()?;
    Ok(Json(repo.inspection_timeline(&id, query).await?))
}

pub(super) async fn return_work(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(path): Path<ImagePath>,
    Json(body): Json<InspectionReturn>,
) -> ApiResult<Json<InspectionReturnResult>> {
    let actor = actor_from_headers(&state, &headers)?;
    let dataset = DatasetId::from(path.dataset_id);
    let repo = state.repo(&dataset)?;
    let request = ReturnToReviewRequest {
        request_id: body.request_id.into(),
        expected_sequence: body.expected_sequence.0,
        task_ids: body.task_ids.into_iter().map(Into::into).collect(),
        reason: body.reason,
    };
    request
        .validate()
        .map_err(|_| ApiError::BadRequest("invalid return selection or reason".into()))?;
    let state = repo
        .return_to_review(&actor.user_id, &path.image_id.into(), request)
        .await?;
    Ok(Json(InspectionReturnResult {
        sequence: DecimalU64(state.current_sequence),
    }))
}

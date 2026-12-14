use super::*;
use axum::response::Response;

#[derive(serde::Deserialize, schemars::JsonSchema)]
pub(super) struct TutorialPath {
    dataset_id: String,
    task_id: String,
    index: u32,
}

pub(super) async fn image(
    State(state): State<ApiState>,
    Path(path): Path<TutorialPath>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let actor = actor_from_headers(&state, &headers)?;
    let id = DatasetId::from(path.dataset_id);
    let repo = state.repo(&id)?;
    let (_guard, metadata) = repo.config_reader().await?;
    let missing = || ApiError::NotFound("tutorial image".into());
    if metadata.dataset_id != id {
        return Err(missing());
    }
    ensure_any_dataset_role(&metadata, &actor)?;
    let reference = metadata
        .tasks
        .iter()
        .find(|task| task.task_id.as_str() == path.task_id)
        .and_then(|task| task.instructions.example_images.get(path.index as usize))
        .ok_or_else(missing)?
        .clone();
    let root = state.datasets_root().to_owned();
    let (mime, bytes) = tokio::task::spawn_blocking(move || {
        labello_storage::tutorial::read_image(&root, &id, &reference)
    })
    .await
    .map_err(|_| ApiError::Internal("tutorial reader failed".into()))?
    .ok_or_else(missing)?;
    Ok((
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "private, no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        bytes,
    )
        .into_response())
}

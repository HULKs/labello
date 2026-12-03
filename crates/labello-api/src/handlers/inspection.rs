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
    pub(super) dataset_id: String,
    pub(super) image_id: String,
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
    Ok(Json(
        repo.ordered_inspection(
            &metadata,
            query,
            has_dataset_role(&metadata, &actor.user_id, &DatasetRole::DataAdmin),
        )
        .await?,
    ))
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

#[derive(Deserialize, JsonSchema)]
pub(super) struct AfterIdQuery {
    after: Option<String>,
    revision: Option<String>,
    limit: Option<u16>,
}

#[derive(serde::Serialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(rename_all = "camelCase")]
pub(super) struct InspectionAnnotation {
    annotation_id: String,
    workflow_id: String,
    class_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    object_group_id: Option<String>,
    geometry: labello_domain::AnnotationGeometry,
    #[serde(skip_serializing_if = "Option::is_none")]
    edges: Option<Vec<labello_domain::SkeletonEdge>>,
}
contract_schema!(InspectionAnnotation);

#[derive(serde::Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct InspectionAnnotations {
    sequence: DecimalU64,
    revision: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    workflow_status: Option<std::collections::BTreeMap<String, String>>,
    items: Vec<InspectionAnnotation>,
    next_after: Option<String>,
}

pub(super) async fn progress_images(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(path): Path<CatalogPath>,
    Query(query): Query<AfterIdQuery>,
) -> ApiResult<Json<labello_contract::progress::ProgressImagePage>> {
    let actor = actor_from_headers(&state, &headers)?;
    let dataset = DatasetId::from(path.dataset_id);
    let repo = state.repo(&dataset)?;
    let (_guard, metadata) = config_for_path(&repo, &dataset).await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    Ok(Json(repo.progress_images(
        query.after.map(ImageId::from),
        query.revision.as_deref(),
        query.limit.unwrap_or(50),
    )?))
}

pub(super) async fn annotations(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(path): Path<ImagePath>,
    Query(query): Query<AfterIdQuery>,
) -> ApiResult<Json<InspectionAnnotations>> {
    let actor = actor_from_headers(&state, &headers)?;
    let dataset = DatasetId::from(path.dataset_id);
    let repo = state.repo(&dataset)?;
    let (_guard, metadata) = config_for_path(&repo, &dataset).await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    let limit = query.limit.unwrap_or(50);
    if !(1..=100).contains(&limit) {
        return Err(ApiError::BadRequest("invalid annotation page limit".into()));
    }
    let id = ImageId::from(path.image_id);
    id.validate_path_segment()?;
    let mut state = repo.inspection_state(&id).await?;
    let revision = blake3::hash(&serde_json::to_vec(&(
        admin_config::revision(&metadata)?,
        &id,
        state.current_sequence,
    ))?)
    .to_hex()
    .to_string();
    if query.after.is_some() != query.revision.is_some()
        || query
            .revision
            .as_ref()
            .is_some_and(|expected| expected != &revision)
    {
        return Err(labello_storage::StorageError::StaleInspectionCursor.into());
    }
    let first_page = query.after.is_none();
    state.bounding_box_visibility = Some(metadata.bounding_box_visibility);
    let excluded = state.bounding_box_exclusions();
    use std::ops::Bound::{Excluded, Unbounded};
    let after = query.after.map(labello_domain::AnnotationId::from);
    let mut annotations = state
        .annotations
        .range((after.map_or(Unbounded, Excluded), Unbounded))
        .filter_map(|(_, versions)| versions.last())
        .filter(|a| !a.deleted && !excluded.contains_key(&a.annotation_id));
    let items: Vec<_> = annotations
        .by_ref()
        .take(usize::from(limit))
        .map(|a| InspectionAnnotation {
            annotation_id: a.annotation_id.to_string(),
            workflow_id: a.task_id.to_string(),
            class_id: a.class_id.to_string(),
            object_group_id: a.object_group_id.as_ref().map(ToString::to_string),
            geometry: a.geometry.clone(),
            edges: a.geometry.as_skeleton().and_then(|pose| {
                let pinned = state
                    .pose_history
                    .as_ref()
                    .and_then(|history| history.annotations.get(&a.annotation_id))
                    .and_then(|versions| versions.get(&a.version));
                pinned
                    .map(|revision| &revision.layout)
                    .or_else(|| metadata.task(&a.task_id)?.skeleton.as_ref())
                    .filter(|layout| {
                        layout
                            .keypoints
                            .iter()
                            .map(|p| &p.name)
                            .eq(pose.keypoints.iter().map(|p| &p.name))
                    })
                    .map(|layout| layout.edges.clone())
            }),
        })
        .collect();
    let next_after = annotations
        .next()
        .and_then(|_| items.last())
        .map(|a| a.annotation_id.clone());
    let workflow_status = first_page.then(|| {
        metadata
            .tasks
            .iter()
            .map(|t| {
                let status = state
                    .task_states
                    .get(&t.task_id)
                    .map_or(&TaskStatus::Pending, |s| &s.status);
                (
                    t.task_id.to_string(),
                    serde_json::to_value(status)
                        .unwrap()
                        .as_str()
                        .unwrap()
                        .to_owned(),
                )
            })
            .collect()
    });
    Ok(Json(InspectionAnnotations {
        revision,
        sequence: DecimalU64(state.current_sequence),
        items,
        next_after,
        workflow_status,
    }))
}

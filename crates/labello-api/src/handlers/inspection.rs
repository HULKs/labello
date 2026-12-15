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

/// An authenticated, active dataset has just replayed its daily activity.
/// Build the default grid from those summaries before navigation. Never queue
/// competing warmups or keep the configuration guard during image decoding.
pub(super) fn warm_grid(
    state: &ApiState,
    dataset: &DatasetId,
    repo: std::sync::Arc<labello_storage::DatasetRepository>,
) {
    use std::time::{Duration, Instant};
    let Ok(mut recent) = state.inspection_warmup.clone().try_lock_owned() else {
        return;
    };
    recent.retain(|_, at| at.elapsed() < Duration::from_secs(60));
    if recent.contains_key(dataset) {
        return;
    }
    recent.insert(dataset.clone(), Instant::now());
    let previews = state.previews.clone();
    let mut shutdown = state.shutdown.subscribe();
    let dataset = dataset.clone();
    tokio::spawn(async move {
        let _slot = recent;
        let warm = async {
            let Ok((guard, config)) = config_for_path(&repo, &dataset).await else {
                return;
            };
            let query = InspectionQuery {
                sort: InspectionSort::LastChange,
                descending: true,
                navigator: true,
                layout: true,
                limit: Some(50),
                ..Default::default()
            };
            let Ok(page) = repo.ordered_inspection(&config, query, false).await else {
                return;
            };
            drop(guard);
            for tile in page.items {
                let Ok(record) = repo.load_image_record(&ImageId::from(tile.image_id)).await else {
                    break;
                };
                if !previews.warm_thumbnail(&repo, &record).await {
                    break;
                }
                tokio::task::yield_now().await;
            }
        };
        tokio::select! {
            _ = shutdown.wait_for(|stopping| *stopping) => {},
            _ = warm => {}
        }
    });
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
    let previews = query.previews;
    let layout = query.layout;
    let placeholders = layout && query.seek.is_some();
    let query_workflow = query.workflow.clone();
    let query_class = query.class.clone();
    let mut page = repo
        .ordered_inspection(
            &metadata,
            query,
            !placeholders && has_dataset_role(&metadata, &actor.user_id, &DatasetRole::DataAdmin),
        )
        .await?;
    if placeholders {
        let mut records = Vec::with_capacity(page.items.len());
        for tile in &page.items {
            records.push(
                repo.load_image_record(&ImageId::from(tile.image_id.clone()))
                    .await?,
            );
        }
        drop(_guard);
        let mut hashes = state.previews.prepare_thumb_hashes(&repo, records).await;
        let (_guard, current) = config_for_path(&repo, &dataset).await?;
        ensure_any_dataset_role(&current, &actor_from_headers(&state, &headers)?)?;
        repo.check_inspection_generation(&page.generation).await?;
        for tile in &mut page.items {
            tile.thumb_hash = hashes.remove(&tile.image_id);
        }
        return Ok(Json(page));
    }
    if layout {
        // Geometry is independent of marks. Do not let a slow source volume
        // hold up the first paint while verifying optional placeholders.
        let hashes = async {
            let mut records = Vec::with_capacity(page.items.len());
            for tile in &page.items {
                records.push(
                    repo.load_image_record(&ImageId::from(tile.image_id.clone()))
                        .await?,
                );
            }
            Ok::<_, ApiError>(state.previews.cached_thumb_hashes(&repo, &records).await)
        };
        if let Ok(Ok(mut hashes)) =
            tokio::time::timeout(std::time::Duration::from_millis(40), hashes).await
        {
            for tile in &mut page.items {
                tile.thumb_hash = hashes.remove(&tile.image_id);
            }
        }
        repo.check_inspection_generation(&page.generation).await?;
        ensure_any_dataset_role(&metadata, &actor_from_headers(&state, &headers)?)?;
    }
    if previews {
        let filter = blake3::hash(&serde_json::to_vec(&(
            &dataset,
            &query_workflow,
            &query_class,
        ))?)
        .to_hex()
        .to_string();
        let mut records = Vec::with_capacity(page.items.len());
        for tiles in page.items.chunks_mut(6) {
            let reads = tiles.iter_mut().map(|tile| async {
                let id = ImageId::from(tile.image_id.clone());
                let record = repo.load_image_record(&id).await?;
                // The order generation changes on any event, configuration or
                // membership write. Never cache pixels or admin columns here.
                if tile.preview.is_none() {
                    let key = (
                        page.generation.clone(),
                        filter.clone(),
                        tile.image_id.clone(),
                    );
                    let cached = state.inspection_marks.lock().unwrap().get(&key).cloned();
                    if let Some(marks) = cached {
                        tile.preview = Some(marks);
                        return Ok(record);
                    }
                    let mut sample = repo.inspection_state(&id).await?;
                    sample.bounding_box_visibility = Some(metadata.bounding_box_visibility);
                    let marks = preview_marks(
                        &sample,
                        &metadata,
                        query_workflow.as_deref(),
                        query_class.as_deref(),
                    );
                    let mut cache = state.inspection_marks.lock().unwrap();
                    if cache.len() >= 512 {
                        cache.pop_first();
                    }
                    cache.insert(key, marks.clone());
                    tile.preview = Some(marks);
                }
                Ok::<_, ApiError>(record)
            });
            records.extend(futures::future::try_join_all(reads).await?);
        }
        let mut hashes = state.previews.cached_thumb_hashes(&repo, &records).await;
        for tile in &mut page.items {
            if let Some(preview) = tile.preview.as_mut() {
                preview.thumb_hash = hashes.remove(&tile.image_id);
            }
        }
        repo.check_inspection_generation(&page.generation).await?;
        ensure_any_dataset_role(&metadata, &actor_from_headers(&state, &headers)?)?;
    }
    Ok(Json(page))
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
            edges: inspection_edges(&state, &metadata, a).map(|edges| edges.to_vec()),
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

fn inspection_edges<'a>(
    state: &'a labello_domain::ImageState,
    metadata: &'a DatasetMetadata,
    a: &labello_domain::AnnotationVersion,
) -> Option<&'a [labello_domain::SkeletonEdge]> {
    a.geometry.as_skeleton().and_then(|pose| {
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
            .map(|layout| layout.edges.as_slice())
    })
}

fn preview_marks(
    state: &labello_domain::ImageState,
    metadata: &DatasetMetadata,
    workflow: Option<&str>,
    class: Option<&str>,
) -> InspectionPreview {
    use labello_domain::{AnnotationGeometry, KeypointState};
    let mut preview = InspectionPreview::default();
    let mut remaining = 256;
    for a in state.visible_annotations().filter(|a| {
        workflow.is_none_or(|id| id == a.task_id.as_str())
            && class.is_none_or(|id| id == a.class_id.as_str())
    }) {
        preview.count += 1;
        if preview.marks.len() >= 48 {
            continue;
        }
        let class_id = a.class_id.to_string();
        let mark = match &a.geometry {
            AnnotationGeometry::BoundingBox(b) => PreviewMark::Box {
                class_id,
                bounds: [b.x, b.y, b.width, b.height],
            },
            AnnotationGeometry::Skeleton(pose) => {
                let links = inspection_edges(state, metadata, a).unwrap_or_default();
                let cost = pose.keypoints.len() + links.len();
                if cost > remaining {
                    continue;
                }
                remaining -= cost;
                let mut slots = std::collections::BTreeMap::new();
                let mut points = Vec::new();
                for p in &pose.keypoints {
                    if let Some(point) = p.point {
                        slots.insert(&p.name, points.len() as u16);
                        points.push((point.x, point.y, p.state == KeypointState::Visible));
                    }
                }
                let edges = links
                    .iter()
                    .filter_map(|edge| Some([*slots.get(&edge.from)?, *slots.get(&edge.to)?]))
                    .collect();
                PreviewMark::Pose {
                    class_id,
                    points,
                    edges,
                }
            }
        };
        preview.marks.push(mark);
    }
    preview
}

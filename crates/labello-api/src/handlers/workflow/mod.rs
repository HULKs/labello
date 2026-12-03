use super::{BindingRead, DatasetPath, inspection};
use axum::{
    Json,
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
};
use labello_client::{
    AddMigrationSkeletonRequest, AppendEventRequest, AssignNextRequest, AssignmentActionRequest,
    AssignmentAvailability, AssignmentAvailabilityEntry, AssignmentAvailabilityRequest,
    AssignmentRevalidation, ConfirmMigrationRequest, CorrectionRequest,
    DeleteMigrationSkeletonRequest, EditMigrationSkeletonRequest, ExcludeMigrationTargetRequest,
    KeepMigrationTargetRequest, ManualMigrationCommandResult, OfflineBundleRequest,
    ReconcileMigrationCompanionRequest, ReopenMigrationTargetRequest, ReviewMigrationRequest,
    RevisitMigrationTargetRequest, SaveMigrationSkeletonRequest, StartMigrationPassRequest,
};
use labello_domain::{
    Actor, Assignment, AssignmentKind, DatasetId, DatasetRole, EventPayload, ImageId,
    KeybindingSet, OfflineSyncRequest,
};
use labello_storage::assignment::AssignmentContext;

use crate::{
    ApiState,
    auth::{actor_from_headers, ensure_any_dataset_role, ensure_dataset_role},
    error::{ApiError, ApiResult},
};

mod event_policy;
mod items;
pub(crate) use items::{
    claim_workflow_item, display_workflow_item, leave_workflow, reopen_workflow_item,
    save_workflow_draft, workflow_availability, workflow_history,
};

use event_policy::{
    construct_annotation_mutation, required_role_for_payload, validate_admin_repair_payload,
    validate_annotation_assignment_payload, validate_assignment_request, validate_payload,
};

#[derive(serde::Deserialize)]
pub(crate) struct PreviewQuery {
    #[serde(default = "default_preview_max")]
    max: u32,
}

fn default_preview_max() -> u32 {
    1600
}

pub(crate) async fn assignment_availability(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
    Query(request): Query<AssignmentAvailabilityRequest>,
) -> ApiResult<Json<AssignmentAvailability>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let mut availabilities = repo
        .assignment_availability_reasons(&actor.user_id, request.kind.clone())
        .await?;
    let requested = availabilities
        .iter()
        .position(|(kind, _)| kind == &request.kind)
        .expect("the authorized requested kind must be included");
    let (_, mut tasks) = availabilities.remove(requested);
    let (size, eligible_assignments) = repo
        .preload_queue_policy(&actor.user_id, &request.kind)
        .await?;
    let mut workflows = repo
        .workflow_availability(&actor.user_id, request.kind.clone())
        .await?;
    summarize_workflows(&mut tasks, &workflows);
    for (kind, tasks) in &mut availabilities {
        let related_workflows = repo
            .workflow_availability(&actor.user_id, kind.clone())
            .await?;
        summarize_workflows(tasks, &related_workflows);
        workflows.extend(related_workflows);
    }
    Ok(Json(AssignmentAvailability {
        workflows,
        kind: request.kind,
        tasks: tasks
            .iter()
            .map(|(task, reason)| (task.clone(), reason.is_none()))
            .collect(),
        reasons: tasks
            .into_iter()
            .filter_map(|(task, reason)| reason.map(|reason| (task, reason)))
            .collect(),
        related: availabilities
            .into_iter()
            .map(|(kind, tasks)| AssignmentAvailabilityEntry {
                kind,
                reasons: tasks
                    .iter()
                    .filter_map(|(task, reason)| reason.map(|reason| (task.clone(), reason)))
                    .collect(),
                tasks: tasks
                    .into_iter()
                    .map(|(task, reason)| (task, reason.is_none()))
                    .collect(),
            })
            .collect(),
        queue: Some(labello_client::AssignmentQueueStatus {
            size,
            eligible_assignments,
        }),
    }))
}

fn summarize_workflows(
    tasks: &mut std::collections::BTreeMap<
        labello_domain::TaskId,
        Option<labello_domain::WorkflowUnavailableReason>,
    >,
    workflows: &[labello_domain::WorkflowAvailability],
) {
    for (task, reason) in tasks {
        let mut variants = workflows
            .iter()
            .filter(|workflow| workflow.selection.task_id == *task);
        if variants.clone().any(|workflow| workflow.available) {
            *reason = None;
        } else if let Some(overview) = variants.next_back() {
            *reason = overview.reason;
        }
    }
}

pub(crate) async fn assign_next(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
    Json(mut request): Json<AssignNextRequest>,
) -> ApiResult<Json<labello_client::AssignNextResponse>> {
    request.task_id.validate_path_segment()?;
    if let Some(assignment_id) = &request.assignment_id {
        assignment_id.validate_path_segment()?;
    }
    for image_id in &request.excluded_image_ids {
        image_id.validate_path_segment()?;
    }
    request.excluded_image_ids.sort();
    request.excluded_image_ids.dedup();
    if request.excluded_image_ids.len() > labello_domain::MAX_PRELOAD_QUEUE_SIZE + 2 {
        return Err(ApiError::BadRequest(
            "too many excluded image IDs".to_string(),
        ));
    }
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let kind = request
        .kind
        .unwrap_or(labello_domain::AssignmentKind::Annotation);
    if request.prefetch && request.assignment_id.is_some() {
        return Err(ApiError::BadRequest(
            "prefetch cannot reclaim an assignment".into(),
        ));
    }
    if let Some(assignment_id) = request.assignment_id
        && let Some(assignment) = repo
            .reclaim_assignment(
                &actor.user_id,
                &assignment_id,
                &request.task_id,
                kind.clone(),
            )
            .await?
    {
        tracing::debug!(
            event = "assignment.reclaimed",
            dataset_id = %dataset_id,
            user_id = %actor.user_id,
            assignment_id = %assignment.assignment_id,
            "assignment reclaimed"
        );
        return Ok(Json(Some(assignment).into()));
    }
    let outcome = repo
        .assign_image_excluding(
            &actor.user_id,
            &request.task_id,
            kind,
            &request.excluded_image_ids,
            request.prefetch,
        )
        .await?;
    if let labello_storage::assignment::AssignmentClaimOutcome::Assigned(assignment) = &outcome {
        tracing::debug!(
            event = "assignment.claimed",
            dataset_id = %dataset_id,
            user_id = %actor.user_id,
            assignment_id = %assignment.assignment_id,
            "assignment claimed"
        );
    } else {
        tracing::debug!(
            event = "assignment.unavailable",
            dataset_id = %dataset_id,
            user_id = %actor.user_id,
            "no assignment available"
        );
    }
    use labello_storage::assignment::AssignmentClaimOutcome;
    Ok(Json(match outcome {
        AssignmentClaimOutcome::Assigned(assignment) => {
            labello_client::AssignNextResponse::Assignment(Some(assignment))
        }
        AssignmentClaimOutcome::Unavailable => None.into(),
        AssignmentClaimOutcome::ImbalanceLimit => labello_client::AssignNextResponse::Unavailable {
            reason: labello_client::AssignmentUnavailableReason::ImbalanceLimit,
        },
    }))
}

pub(crate) async fn release_assignment(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
    Json(request): Json<AssignmentActionRequest>,
) -> ApiResult<Json<labello_domain::Assignment>> {
    request.image_id.validate_path_segment()?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let assignment = repo
        .release_assignment(
            &actor.user_id,
            &request.assignment_id,
            &request.image_id,
            &request.task_id,
            request.kind,
        )
        .await?;
    tracing::debug!(
        event = "assignment.released",
        dataset_id = %dataset_id,
        user_id = %actor.user_id,
        assignment_id = %assignment.assignment_id,
        "assignment released"
    );
    Ok(Json(assignment))
}

pub(crate) async fn revalidate_assignment(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
    Json(request): Json<AssignmentActionRequest>,
) -> ApiResult<Json<Option<AssignmentRevalidation>>> {
    image_id.validate_path_segment()?;
    request.assignment_id.validate_path_segment()?;
    request.image_id.validate_path_segment()?;
    request.task_id.validate_path_segment()?;
    if request.image_id != image_id {
        return Err(ApiError::BadRequest(
            "assignment image does not match the route image".to_string(),
        ));
    }
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let revalidated = repo
        .revalidate_assignment_on_image(
            &actor.user_id,
            &request.assignment_id,
            &image_id,
            &request.task_id,
            request.kind,
        )
        .await?
        .map(|(assignment, state)| AssignmentRevalidation { assignment, state });
    Ok(Json(revalidated))
}

pub(crate) async fn complete_assignment(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
    Json(request): Json<AssignmentActionRequest>,
) -> ApiResult<Json<labello_domain::Assignment>> {
    request.image_id.validate_path_segment()?;
    if request.kind != AssignmentKind::Annotation {
        return Err(ApiError::BadRequest(
            "review and adjudication assignments complete with their final decision".to_string(),
        ));
    }
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let assignment = repo
        .complete_assignment(
            &actor.user_id,
            &request.assignment_id,
            &request.image_id,
            &request.task_id,
            request.kind,
        )
        .await?;
    tracing::debug!(
        event = "assignment.completed",
        dataset_id = %dataset_id,
        user_id = %actor.user_id,
        assignment_id = %assignment.assignment_id,
        "assignment completed"
    );
    Ok(Json(assignment))
}

pub(crate) async fn reopen_assignment(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
    Json(request): Json<AssignmentActionRequest>,
) -> ApiResult<Json<labello_domain::Assignment>> {
    request.assignment_id.validate_path_segment()?;
    request.image_id.validate_path_segment()?;
    request.task_id.validate_path_segment()?;
    if request.kind == AssignmentKind::LegacyAdjudication {
        return Err(ApiError::BadRequest(
            "adjudication assignments cannot be reopened".to_string(),
        ));
    }
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let assignment = repo
        .reopen_assignment(
            &actor.user_id,
            &request.assignment_id,
            &request.image_id,
            &request.task_id,
            request.kind,
        )
        .await?;
    tracing::debug!(
        event = "assignment.reopened",
        dataset_id = %dataset_id,
        user_id = %actor.user_id,
        assignment_id = %assignment.assignment_id,
        "assignment reopened"
    );
    Ok(Json(assignment))
}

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
) -> ApiResult<Json<Vec<labello_client::ReviewSubmitter>>> {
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
    let mut submitters: std::collections::BTreeMap<_, _> = image_state
        .review_rounds
        .iter()
        .map(|(task, round)| (task.clone(), round.submitted_by.clone()))
        .collect();
    for (task, confirmation) in &image_state.migration_confirmations {
        submitters
            .entry(task.clone())
            .or_insert_with(|| confirmation.actor_user_id.clone());
    }
    Ok(Json(
        submitters
            .into_iter()
            .map(|(task_id, user_id)| {
                let account = accounts.iter().find(|account| account.user_id == user_id);
                labello_client::ReviewSubmitter {
                    image_id: image_id.clone(),
                    task_id,
                    user_id,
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
) -> ApiResult<Json<Vec<labello_client::WorkflowReasonEntry>>> {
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
                    labello_client::WorkflowReasonAuthor {
                        github_login: account.github_login.clone(),
                        github_user_id: account.github_user_id.clone(),
                    }
                });
                labello_client::WorkflowReasonEntry { reason, author }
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

pub(crate) async fn get_image_file(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
) -> ApiResult<impl IntoResponse> {
    image_id.validate_path_segment()?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    let record = repo.load_image_record(&image_id).await?;
    let path = repo.image_path(&record.canonical_path)?;
    let bytes =
        tokio::fs::read(&path)
            .await
            .map_err(|source| labello_storage::StorageError::Io {
                path: path.clone(),
                source,
            })?;
    if blake3::hash(&bytes).to_hex().as_str() != record.blake3 {
        return Err(ApiError::NotFound("image bytes".into()));
    }
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, record.media_type.clone())],
        Bytes::from(bytes),
    ))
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

pub(crate) async fn get_image_preview(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    Query(query): Query<PreviewQuery>,
    headers: HeaderMap,
) -> ApiResult<impl IntoResponse> {
    image_id.validate_path_segment()?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    let record = repo.load_image_record(&image_id).await?;
    let preview = state
        .previews
        .rgba(&repo, &record, query.max)
        .await
        .map_err(preview_error)?;
    revalidate_preview_access(&state, &headers, &repo, &record).await?;
    let (width, height, rgba) = (preview.width, preview.height, preview.rgba);
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_string()),
            (header::CACHE_CONTROL, "private, no-store".to_string()),
            (
                header::HeaderName::from_static("x-image-width"),
                width.to_string(),
            ),
            (
                header::HeaderName::from_static("x-image-height"),
                height.to_string(),
            ),
        ],
        Bytes::from(rgba),
    ))
}

#[derive(serde::Deserialize)]
pub(crate) struct EncodedPreviewQuery {
    #[serde(default)]
    profile: labello_client::ImagePreviewProfile,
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
        labello_client::ImagePreviewProfile::ThumbnailV1 => {
            labello_storage::PreviewProfile::ThumbnailV1
        }
        labello_client::ImagePreviewProfile::StandardV1 => {
            labello_storage::PreviewProfile::StandardV1
        }
        labello_client::ImagePreviewProfile::DataSaverV1 => {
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

pub(crate) async fn append_event(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    Query(assignment): Query<AssignmentActionRequest>,
    headers: HeaderMap,
    Json(request): Json<AppendEventRequest>,
) -> ApiResult<Json<labello_domain::EventLogEntry>> {
    image_id.validate_path_segment()?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset().await?;
    let required_role = required_role_for_payload(&actor, &request.payload)?;
    ensure_dataset_role(&metadata, &actor, required_role.clone())?;
    validate_assignment_request(&assignment, &image_id, AssignmentKind::Annotation)?;
    let image_state = repo.load_image_state(&image_id).await?;
    validate_annotation_assignment_payload(&image_state, &assignment.task_id, &request.payload)?;
    let payload = construct_annotation_mutation(
        &actor,
        &image_state,
        labello_domain::now(),
        request.payload,
    )?;
    validate_payload(&metadata, &image_id, &payload)?;
    let (events, _) = repo
        .append_for_assignment(
            &actor.user_id,
            AssignmentContext {
                assignment_id: &assignment.assignment_id,
                image_id: &image_id,
                task_id: &assignment.task_id,
                kind: AssignmentKind::Annotation,
            },
            vec![payload],
            false,
        )
        .await?;
    Ok(Json(
        events.into_iter().next().expect("one payload was appended"),
    ))
}

pub(crate) async fn apply_annotation_batch(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    Query(assignment): Query<AssignmentActionRequest>,
    headers: HeaderMap,
    Json(request): Json<labello_client::AnnotationBatchRequest>,
) -> ApiResult<Json<labello_domain::ImageState>> {
    const MAX_BATCH_SIZE: usize = 10_000;

    image_id.validate_path_segment()?;
    if request.payloads.len() > MAX_BATCH_SIZE {
        return Err(ApiError::ResourceLimit(Box::new(ApiError::BadRequest(
            format!("annotation batch exceeds {MAX_BATCH_SIZE} mutations"),
        ))));
    }
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::Annotator)?;
    validate_assignment_request(&assignment, &image_id, AssignmentKind::Annotation)?;
    let _prelabel_guard = if request.prelabel_acceptances.is_empty() {
        None
    } else {
        Some(
            state
                .prelabel_service()?
                .authorize_acceptance(&dataset_id, &repo, &image_id, &request.prelabel_acceptances)
                .await
                .map_err(super::prelabels::failure)?,
        )
    };
    let metadata = if _prelabel_guard.is_some() {
        repo.load_dataset().await?
    } else {
        metadata
    };
    if request.prelabel_acceptances.len() > request.payloads.len() {
        return Err(ApiError::BadRequest(
            "prelabel proof does not match an annotation creation".into(),
        ));
    }
    let mut proofs = request.prelabel_acceptances;
    let mut image_state = repo.load_image_state(&image_id).await?;
    let timestamp = labello_domain::now();
    let mut payloads = Vec::with_capacity(request.payloads.len());
    for payload in request.payloads {
        if required_role_for_payload(&actor, &payload)? != DatasetRole::Annotator {
            return Err(ApiError::BadRequest(
                "annotation batches only accept annotation mutations".to_string(),
            ));
        }
        validate_annotation_assignment_payload(&image_state, &assignment.task_id, &payload)?;
        let mut payload = construct_annotation_mutation(&actor, &image_state, timestamp, payload)?;
        if let EventPayload::AnnotationVersionCreated {
            annotation,
            previous_version: None,
            ..
        } = &mut payload
            && let Some(proof) = proofs.remove(&annotation.annotation_id)
        {
            if proof.provenance.task_id != annotation.task_id {
                return Err(ApiError::BadRequest(
                    "prelabel proof belongs to another workflow".into(),
                ));
            }
            if image_state
                .current_annotation(&annotation.annotation_id)
                .is_none()
            {
                annotation.accept_prediction(&proof);
            }
        }
        validate_payload(&metadata, &image_id, &payload)?;
        let already_reflected = match &payload {
            EventPayload::AnnotationVersionCreated {
                annotation,
                previous_version: None,
                ..
            } => image_state.current_annotation(&annotation.annotation_id) == Some(annotation),
            EventPayload::AnnotationDeleted {
                annotation_id,
                version,
                ..
            } => image_state
                .current_annotation(annotation_id)
                .is_some_and(|annotation| annotation.version == *version && annotation.deleted),
            _ => false,
        };
        if !already_reflected {
            let event = labello_domain::EventLogEntry::new(
                image_state.current_sequence + 1,
                image_id.clone(),
                actor.user_id.clone(),
                DatasetRole::Annotator,
                timestamp,
                payload.clone(),
            );
            image_state
                .preview_command_payload(&event)
                .map_err(|error| ApiError::BadRequest(error.to_string()))?;
        }
        payloads.push(payload);
    }
    let mutation_count = payloads.len();
    if !proofs.is_empty() {
        return Err(ApiError::BadRequest(
            "prelabel proofs require new annotations".into(),
        ));
    }
    let complete = request.complete;
    let image_state = repo
        .apply_annotation_batch(
            &actor.user_id,
            AssignmentContext {
                assignment_id: &assignment.assignment_id,
                image_id: &image_id,
                task_id: &assignment.task_id,
                kind: AssignmentKind::Annotation,
            },
            payloads,
            request.complete,
        )
        .await?;
    tracing::debug!(
        event = "annotation.batch.saved",
        dataset_id = %dataset_id,
        user_id = %actor.user_id,
        mutation_count,
        complete,
        "annotation batch saved"
    );
    Ok(Json(image_state))
}

pub(crate) async fn save_migration_skeleton(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
    Json(request): Json<SaveMigrationSkeletonRequest>,
) -> ApiResult<Json<ManualMigrationCommandResult>> {
    let key = migration_idempotency_key(&headers)?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let assignment = migration_assignment(
        &repo,
        &image_id,
        &request.assignment_id,
        &actor,
        DatasetRole::Annotator,
    )
    .await?;
    let expected = storage_expectation(&request.target);
    let result = repo
        .save_migration_skeleton(
            &actor.user_id,
            migration_context(&assignment, &image_id),
            request.pass_id.as_ref(),
            &expected,
            request.skeleton,
            key,
        )
        .await?;
    Ok(Json(client_migration_result(result)))
}

pub(crate) async fn add_migration_skeleton(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
    Json(request): Json<AddMigrationSkeletonRequest>,
) -> ApiResult<Json<ManualMigrationCommandResult>> {
    let key = migration_idempotency_key(&headers)?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let assignment = migration_assignment(
        &repo,
        &image_id,
        &request.assignment_id,
        &actor,
        DatasetRole::Annotator,
    )
    .await?;
    let result = repo
        .add_migration_skeleton(
            &actor.user_id,
            AssignmentContext {
                assignment_id: &assignment.assignment_id,
                image_id: &image_id,
                task_id: &request.task_id,
                kind: AssignmentKind::Annotation,
            },
            request.pass_id.as_ref(),
            request.skeleton,
            key,
        )
        .await?;
    Ok(Json(client_migration_result(result)))
}

pub(crate) async fn edit_migration_skeleton(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
    Json(request): Json<EditMigrationSkeletonRequest>,
) -> ApiResult<Json<ManualMigrationCommandResult>> {
    let key = migration_idempotency_key(&headers)?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let assignment = migration_assignment(
        &repo,
        &image_id,
        &request.assignment_id,
        &actor,
        DatasetRole::Annotator,
    )
    .await?;
    let result = repo
        .edit_migration_skeleton(
            &actor.user_id,
            AssignmentContext {
                assignment_id: &assignment.assignment_id,
                image_id: &image_id,
                task_id: &request.task_id,
                kind: AssignmentKind::Annotation,
            },
            request.pass_id.as_ref(),
            &request.annotation_id,
            request.expected_version,
            request.skeleton,
            key,
        )
        .await?;
    Ok(Json(client_migration_result(result)))
}

pub(crate) async fn delete_migration_skeleton(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
    Json(request): Json<DeleteMigrationSkeletonRequest>,
) -> ApiResult<Json<ManualMigrationCommandResult>> {
    let key = migration_idempotency_key(&headers)?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let assignment = migration_assignment(
        &repo,
        &image_id,
        &request.assignment_id,
        &actor,
        DatasetRole::Annotator,
    )
    .await?;
    let result = repo
        .delete_migration_skeleton(
            &actor.user_id,
            AssignmentContext {
                assignment_id: &assignment.assignment_id,
                image_id: &image_id,
                task_id: &request.task_id,
                kind: AssignmentKind::Annotation,
            },
            request.pass_id.as_ref(),
            &request.annotation_id,
            request.expected_version,
            key,
        )
        .await?;
    Ok(Json(client_migration_result(result)))
}

pub(crate) async fn reconcile_migration_companion(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
    Json(request): Json<ReconcileMigrationCompanionRequest>,
) -> ApiResult<Json<ManualMigrationCommandResult>> {
    let key = migration_idempotency_key(&headers)?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let assignment = migration_assignment(
        &repo,
        &image_id,
        &request.assignment_id,
        &actor,
        DatasetRole::Annotator,
    )
    .await?;
    let result = repo
        .reconcile_migration_companion(
            &actor.user_id,
            AssignmentContext {
                assignment_id: &assignment.assignment_id,
                image_id: &image_id,
                task_id: &request.task_id,
                kind: AssignmentKind::Annotation,
            },
            request.pass_id.as_ref(),
            &request.annotation_id,
            request.expected_version,
            request.expected_box_version,
            key,
        )
        .await?;
    Ok(Json(client_migration_result(result)))
}

pub(crate) async fn exclude_migration_target(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
    Json(request): Json<ExcludeMigrationTargetRequest>,
) -> ApiResult<Json<ManualMigrationCommandResult>> {
    let key = migration_idempotency_key(&headers)?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let assignment = migration_assignment(
        &repo,
        &image_id,
        &request.assignment_id,
        &actor,
        DatasetRole::Annotator,
    )
    .await?;
    let result = repo
        .exclude_migration_target(
            &actor.user_id,
            migration_context(&assignment, &image_id),
            request.pass_id.as_ref(),
            &storage_expectation(&request.target),
            request.reason,
            request.note,
            key,
        )
        .await?;
    Ok(Json(client_migration_result(result)))
}

pub(crate) async fn reopen_migration_target(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
    Json(request): Json<ReopenMigrationTargetRequest>,
) -> ApiResult<Json<ManualMigrationCommandResult>> {
    let key = migration_idempotency_key(&headers)?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let assignment = migration_assignment(
        &repo,
        &image_id,
        &request.assignment_id,
        &actor,
        DatasetRole::Annotator,
    )
    .await?;
    let result = repo
        .reopen_migration_target(
            &actor.user_id,
            migration_context(&assignment, &image_id),
            request.pass_id.as_ref(),
            &storage_expectation(&request.target),
            key,
        )
        .await?;
    Ok(Json(client_migration_result(result)))
}

pub(crate) async fn revisit_migration_target(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
    Json(request): Json<RevisitMigrationTargetRequest>,
) -> ApiResult<Json<ManualMigrationCommandResult>> {
    let key = migration_idempotency_key(&headers)?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let assignment = migration_assignment(
        &repo,
        &image_id,
        &request.assignment_id,
        &actor,
        DatasetRole::Annotator,
    )
    .await?;
    let result = repo
        .revisit_migration_target(
            &actor.user_id,
            migration_context(&assignment, &image_id),
            request.pass_id.as_ref(),
            &storage_expectation(&request.target),
            key,
        )
        .await?;
    Ok(Json(client_migration_result(result)))
}

pub(crate) async fn start_migration_pass(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
    Json(request): Json<StartMigrationPassRequest>,
) -> ApiResult<Json<ManualMigrationCommandResult>> {
    let key = migration_idempotency_key(&headers)?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let assignment = migration_assignment(
        &repo,
        &image_id,
        &request.assignment_id,
        &actor,
        DatasetRole::Annotator,
    )
    .await?;
    let result = repo
        .start_migration_pass(
            &actor.user_id,
            AssignmentContext {
                assignment_id: &assignment.assignment_id,
                image_id: &image_id,
                task_id: &request.task_id,
                kind: AssignmentKind::Annotation,
            },
            &request.expected_target_set_hash,
            &request.expected_state_hash,
            key,
        )
        .await?;
    Ok(Json(client_migration_result(result)))
}

pub(crate) async fn keep_migration_target(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
    Json(request): Json<KeepMigrationTargetRequest>,
) -> ApiResult<Json<ManualMigrationCommandResult>> {
    let key = migration_idempotency_key(&headers)?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let assignment = migration_assignment(
        &repo,
        &image_id,
        &request.assignment_id,
        &actor,
        DatasetRole::Annotator,
    )
    .await?;
    let result = repo
        .keep_migration_target(
            &actor.user_id,
            migration_context(&assignment, &image_id),
            &request.pass_id,
            &storage_expectation(&request.target),
            key,
        )
        .await?;
    Ok(Json(client_migration_result(result)))
}

pub(crate) async fn confirm_migration(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
    Json(request): Json<ConfirmMigrationRequest>,
) -> ApiResult<Json<ManualMigrationCommandResult>> {
    let key = migration_idempotency_key(&headers)?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let assignment = migration_assignment(
        &repo,
        &image_id,
        &request.assignment_id,
        &actor,
        DatasetRole::Annotator,
    )
    .await?;
    let proof = request
        .workspace
        .as_ref()
        .map(|proof| -> ApiResult<_> {
            let workspace = super::workspace::workspace(&headers, &proof.workspace_token)?;
            let generation = labello_contract::DecimalU64::try_from(proof.generation.clone())
                .map_err(|_| ApiError::BadRequest("invalid workspace generation".into()))?;
            Ok((workspace, generation.0))
        })
        .transpose()?;
    let lease =
        proof.as_ref().map(
            |(workspace, generation)| labello_storage::assignment::WorkspaceLease {
                workspace,
                generation: *generation,
            },
        );
    let result = repo
        .confirm_migration_with_lease(
            &actor.user_id,
            AssignmentContext {
                assignment_id: &assignment.assignment_id,
                image_id: &image_id,
                task_id: &request.task_id,
                kind: AssignmentKind::Annotation,
            },
            &request.target_set_hash,
            &request.state_hash,
            &request.confirmation_hash,
            key,
            lease.as_ref(),
        )
        .await?;
    Ok(Json(client_migration_result(result)))
}

pub(crate) async fn review_migration(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    headers: HeaderMap,
    Json(request): Json<ReviewMigrationRequest>,
) -> ApiResult<Json<ManualMigrationCommandResult>> {
    let key = migration_idempotency_key(&headers)?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let assignment = migration_assignment(
        &repo,
        &image_id,
        &request.assignment_id,
        &actor,
        DatasetRole::Reviewer,
    )
    .await?;
    let target = match request.target {
        labello_client::MigrationReviewTarget::Discovered {
            annotation_id,
            version,
        } => labello_storage::assignment::MigrationReviewTarget::Discovered {
            annotation_id,
            version,
        },
        labello_client::MigrationReviewTarget::Disposition {
            object_group_id,
            disposition_version,
        } => labello_storage::assignment::MigrationReviewTarget::Disposition {
            object_group_id,
            disposition_version,
        },
        labello_client::MigrationReviewTarget::Confirmation { confirmation_hash } => {
            labello_storage::assignment::MigrationReviewTarget::Confirmation { confirmation_hash }
        }
    };
    let result = repo
        .review_migration(
            &actor.user_id,
            AssignmentContext {
                assignment_id: &assignment.assignment_id,
                image_id: &image_id,
                task_id: &request.task_id,
                kind: AssignmentKind::Review,
            },
            &target,
            request.decision,
            request.comment,
            key,
        )
        .await?;
    Ok(Json(client_migration_result(result)))
}

async fn migration_assignment(
    repo: &labello_storage::DatasetRepository,
    image_id: &ImageId,
    assignment_id: &labello_domain::AssignmentId,
    actor: &Actor,
    required_role: DatasetRole,
) -> ApiResult<Assignment> {
    image_id.validate_path_segment()?;
    assignment_id.validate_path_segment()?;
    let metadata = repo.load_dataset_config().await?;
    ensure_dataset_role(&metadata, actor, required_role)?;
    repo.load_image_state(image_id)
        .await?
        .assignments
        .into_iter()
        .find(|assignment| assignment.assignment_id == *assignment_id)
        .ok_or_else(|| ApiError::BadRequest("assignment does not exist".to_string()))
}

fn migration_context<'a>(
    assignment: &'a Assignment,
    image_id: &'a ImageId,
) -> AssignmentContext<'a> {
    AssignmentContext {
        assignment_id: &assignment.assignment_id,
        image_id,
        task_id: &assignment.task_id,
        kind: assignment.kind.clone(),
    }
}

fn storage_expectation(
    expected: &labello_client::MigrationTargetExpectation,
) -> labello_storage::assignment::MigrationTargetExpectation {
    labello_storage::assignment::MigrationTargetExpectation {
        object_group_id: expected.object_group_id.clone(),
        expected_guide_annotation_version: expected.expected_guide_annotation_version,
        expected_guide_deleted: expected.expected_guide_deleted,
        expected_disposition_version: expected.expected_disposition_version,
        expected_skeleton_version: expected.expected_skeleton_version,
    }
}

fn client_migration_result(
    result: labello_storage::assignment::ManualMigrationCommandResult,
) -> ManualMigrationCommandResult {
    ManualMigrationCommandResult {
        image_state: result.image_state,
        cursor: Some(result.cursor),
        progress: labello_client::ManualMigrationProgress {
            expected: result.progress.expected,
            annotated: result.progress.annotated,
            excluded: result.progress.excluded,
            pending: result.progress.pending,
        },
        active_pass: result.active_pass,
        confirmation: result.confirmation,
        assignment: result.assignment,
        annotation_id: result.annotation_id,
    }
}

fn migration_idempotency_key(headers: &HeaderMap) -> ApiResult<&str> {
    let values = headers.get_all("idempotency-key");
    let mut values = values.iter();
    let key = values
        .next()
        .filter(|_| values.next().is_none())
        .ok_or_else(|| {
            ApiError::BadRequest("exactly one idempotency-key header is required".to_string())
        })?
        .to_str()
        .map_err(|_| ApiError::BadRequest("idempotency-key header is invalid".to_string()))?;
    if key.is_empty()
        || key.len() > 200
        || !key
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && byte != b',' && byte != b';')
    {
        return Err(ApiError::BadRequest(
            "idempotency-key must be 1-200 visible ASCII characters".to_string(),
        ));
    }
    Ok(key)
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

pub(crate) async fn record_review(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    Query(assignment): Query<AssignmentActionRequest>,
    headers: HeaderMap,
    Json(review): Json<labello_domain::ReviewRecord>,
) -> ApiResult<Json<labello_domain::ImageState>> {
    image_id.validate_path_segment()?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    validate_assignment_request(&assignment, &image_id, AssignmentKind::Review)?;
    let image_state = repo
        .record_review_for_assignment(
            &actor.user_id,
            AssignmentContext {
                assignment_id: &assignment.assignment_id,
                image_id: &image_id,
                task_id: &assignment.task_id,
                kind: AssignmentKind::Review,
            },
            review,
        )
        .await?;
    tracing::debug!(
        event = "review.recorded",
        dataset_id = %dataset_id,
        user_id = %actor.user_id,
        assignment_id = %assignment.assignment_id,
        "review recorded"
    );
    Ok(Json(image_state))
}

pub(crate) async fn reject_missing_objects(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    Query(assignment): Query<AssignmentActionRequest>,
    headers: HeaderMap,
    Json(submission): Json<labello_domain::MissingObjectRejection>,
) -> ApiResult<Json<labello_domain::ImageState>> {
    image_id.validate_path_segment()?;
    validate_assignment_request(&assignment, &image_id, AssignmentKind::Review)?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::Reviewer)?;
    submission.review.review_id.validate_path_segment()?;
    submission.round.event_id.validate_path_segment()?;
    if submission.review.reviewer_user_id != actor.user_id {
        return Err(ApiError::Unauthorized(
            "cannot reject reviews for another user".into(),
        ));
    }
    if submission
        .review
        .comment
        .as_ref()
        .is_some_and(|comment| comment.len() > 2_000)
    {
        return Err(ApiError::BadRequest(
            "review comment exceeds 2000 bytes".into(),
        ));
    }
    let task = metadata
        .task(&assignment.task_id)
        .ok_or_else(|| ApiError::BadRequest("review task is missing".into()))?;
    labello_domain::validate_missing_object_locations(&submission.locations, task)
        .map_err(|error| ApiError::BadRequest(error.to_string()))?;
    Ok(Json(
        repo.reject_missing_objects_for_assignment(
            &actor.user_id,
            AssignmentContext {
                assignment_id: &assignment.assignment_id,
                image_id: &image_id,
                task_id: &assignment.task_id,
                kind: AssignmentKind::Review,
            },
            submission,
        )
        .await?,
    ))
}

pub(crate) async fn commit_review_revision(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    Query(assignment): Query<AssignmentActionRequest>,
    headers: HeaderMap,
    Json(replacement): Json<labello_domain::ReviewRevisionCommit>,
) -> ApiResult<Json<labello_domain::ImageState>> {
    image_id.validate_path_segment()?;
    validate_assignment_request(&assignment, &image_id, AssignmentKind::Review)?;
    let actor = actor_from_headers(&state, &headers)?;
    if replacement.reviews.is_empty() || replacement.reviews.len() > 10_001 {
        return Err(ApiError::BadRequest(
            "revision requires between 1 and 10001 decisions".into(),
        ));
    }
    for review in &replacement.reviews {
        review.review_id.validate_path_segment()?;
        if review.reviewer_user_id != actor.user_id {
            return Err(ApiError::Unauthorized(
                "cannot revise reviews for another user".into(),
            ));
        }
        if review
            .comment
            .as_ref()
            .is_some_and(|comment| comment.len() > 2_000)
        {
            return Err(ApiError::BadRequest(
                "review comment exceeds 2000 bytes".into(),
            ));
        }
    }
    let repo = state.repo(&dataset_id)?;
    Ok(Json(
        repo.commit_review_revision(
            &actor.user_id,
            AssignmentContext {
                assignment_id: &assignment.assignment_id,
                image_id: &image_id,
                task_id: &assignment.task_id,
                kind: AssignmentKind::Review,
            },
            replacement,
        )
        .await?,
    ))
}

pub(crate) async fn submit_review_corrections(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    Query(assignment): Query<AssignmentActionRequest>,
    headers: HeaderMap,
    Json(submission): Json<labello_domain::ReviewCorrectionSubmission>,
) -> ApiResult<Json<labello_domain::ImageState>> {
    image_id.validate_path_segment()?;
    submission
        .validate()
        .map_err(|error| ApiError::BadRequest(error.to_string()))?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::Reviewer)?;
    validate_assignment_request(&assignment, &image_id, AssignmentKind::Review)?;
    Ok(Json(
        repo.submit_review_corrections(
            &actor.user_id,
            AssignmentContext {
                assignment_id: &assignment.assignment_id,
                image_id: &image_id,
                task_id: &assignment.task_id,
                kind: AssignmentKind::Review,
            },
            submission,
        )
        .await?,
    ))
}

pub(crate) async fn record_correction(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, ImageId)>,
    Query(assignment): Query<AssignmentActionRequest>,
    headers: HeaderMap,
    Json(request): Json<CorrectionRequest>,
) -> ApiResult<Json<labello_domain::EventLogEntry>> {
    image_id.validate_path_segment()?;
    request.correction_id.validate_path_segment()?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::Reviewer)?;
    validate_assignment_request(&assignment, &image_id, AssignmentKind::Review)?;
    let event = repo
        .correct_review_annotation(
            &actor.user_id,
            AssignmentContext {
                assignment_id: &assignment.assignment_id,
                image_id: &image_id,
                task_id: &assignment.task_id,
                kind: AssignmentKind::Review,
            },
            &request.correction_id,
            &request.annotation_id,
            request.expected_version,
            request.geometry,
            request.reason,
        )
        .await?;
    tracing::debug!(
        event = "correction.recorded",
        dataset_id = %dataset_id,
        user_id = %actor.user_id,
        assignment_id = %assignment.assignment_id,
        "review correction recorded"
    );
    Ok(Json(event))
}

pub(crate) async fn offline_bundle(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    Query(query): Query<OfflineBundleRequest>,
    headers: HeaderMap,
) -> ApiResult<Json<labello_domain::OfflineBundle>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    Ok(Json(
        repo.create_offline_bundle(&actor.user_id, query.limit, query.include_image_bytes)
            .await?,
    ))
}

pub(crate) async fn offline_sync(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
    Json(value): Json<serde_json::Value>,
) -> ApiResult<Json<labello_domain::OfflineSyncResult>> {
    let request: OfflineSyncRequest =
        labello_domain::deserialize_current_artifact(&serde_json::to_vec(&value)?)
            .map_err(|error| ApiError::BadRequest(error.to_string()))?;
    let actor = actor_from_headers(&state, &headers)?;
    if request.dataset_id != dataset_id {
        return Err(ApiError::BadRequest(
            "request datasetId does not match path".to_string(),
        ));
    }
    if request.user_id != actor.user_id {
        return Err(ApiError::Unauthorized(
            "offline sync userId must match the authenticated user".to_string(),
        ));
    }
    for fragment in &request.fragments {
        fragment.image_id.validate_path_segment()?;
    }
    let repo = state.repo(&dataset_id)?;
    let result = repo.sync_offline_events(request).await?;
    tracing::info!(
        event = "offline_sync.completed",
        dataset_id = %dataset_id,
        user_id = %actor.user_id,
        merged_events = result.merged_events,
        conflict_count = result.conflicts.len(),
        "offline synchronization completed"
    );
    Ok(Json(result))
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

pub(crate) async fn get_keybindings(
    State(state): State<ApiState>,
    Path(DatasetPath { dataset_id }): Path<DatasetPath>,
    headers: HeaderMap,
) -> ApiResult<Json<BindingRead>> {
    let dataset_id = DatasetId::from(dataset_id);
    let actor = actor_from_headers(&state, &headers)?;
    actor.user_id.validate_path_segment()?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    Ok(Json(BindingRead(
        state
            .preferences
            .load(&actor.user_id)
            .await?
            .unwrap_or_else(|| KeybindingSet::defaults_for(actor.user_id)),
    )))
}

pub(crate) async fn put_keybindings(
    State(state): State<ApiState>,
    Path(DatasetPath { dataset_id }): Path<DatasetPath>,
    headers: HeaderMap,
    Json(BindingRead(mut bindings)): Json<BindingRead>,
) -> ApiResult<Json<BindingRead>> {
    let dataset_id = DatasetId::from(dataset_id);
    let actor = actor_from_headers(&state, &headers)?;
    if actor.user_id != bindings.user_id {
        return Err(ApiError::Unauthorized(
            "cannot edit another user's keybindings".to_string(),
        ));
    }
    actor.user_id.validate_path_segment()?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    labello_domain::validate_schema_version(bindings.schema_version)
        .map_err(|error| ApiError::BadRequest(error.to_string()))?;
    let complete = labello_domain::UserAction::ACTIVE
        .into_iter()
        .all(|action| bindings.bindings.contains_key(&action));
    if complete {
        bindings
            .validate()
            .map_err(labello_storage::StorageError::from)?;
    }
    bindings.normalize();
    bindings
        .validate()
        .map_err(labello_storage::StorageError::from)?;
    state.preferences.save(&bindings).await?;
    Ok(Json(BindingRead(bindings)))
}

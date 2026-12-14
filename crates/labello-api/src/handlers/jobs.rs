mod adapters;
use super::*;
use crate::auth::has_dataset_role;
use labello_contract::jobs::*;
use labello_domain::UserId;
use labello_storage::ingest_jobs::IngestControl;
use uuid::Uuid;

#[derive(serde::Deserialize, schemars::JsonSchema)]
pub(super) struct JobPath {
    id: String,
}
pub(super) fn parse_id(id: &str) -> ApiResult<Uuid> {
    Uuid::parse_str(id).map_err(|_| ApiError::NotFound("job".into()))
}

async fn visible(state: &ApiState, user: &UserId, job: &JobResource) -> ApiResult<bool> {
    if job.kind == JobKind::Import {
        return Ok(job.creator == user.to_string() && state.is_bootstrap_admin(user));
    }
    let Some(dataset) = job.dataset.as_ref() else {
        return Ok(false);
    };
    let dataset = DatasetId::from(dataset.clone());
    let repo = state.repo(&dataset)?;
    match repo.load_committed_config().await {
        Ok(config) => Ok(config.dataset_id == dataset
            && has_dataset_role(&config, user, &DatasetRole::DataAdmin)),
        Err(labello_storage::StorageError::NotFound(_)) => Ok(false),
        Err(error) => Err(error.into()),
    }
}

/// Import ownership allows reading the job after the worker loses dataset access.
pub(super) async fn with_accessible_destination(
    state: &ApiState,
    user: &UserId,
    mut job: JobResource,
) -> ApiResult<JobResource> {
    if job.kind != JobKind::Import {
        return Ok(job);
    }
    let Some(destination) = job.dataset.take() else {
        return Ok(job);
    };
    let dataset = DatasetId::from(destination.as_str());
    let config = match state.repo(&dataset)?.load_committed_config().await {
        Ok(config) => config,
        Err(labello_storage::StorageError::NotFound(_)) => return Ok(job),
        Err(error) => return Err(error.into()),
    };
    if config.dataset_id == dataset
        && crate::auth::dataset_member(&config, user)
        && let Some(service) = state.import_service()
        && service
            .has_published_destination(&job.id.as_str().into(), user, &dataset)
            .await?
    {
        job.dataset = Some(destination);
    }
    Ok(job)
}

async fn authorized(
    state: &ApiState,
    headers: &HeaderMap,
    path: &JobPath,
) -> ApiResult<(adapters::Adapter, JobResource, UserId)> {
    let actor = actor_from_headers(state, headers)?;
    for &adapter in adapters::REGISTERED {
        if let Some(job) = adapter.lookup(state, &path.id, &actor.user_id).await? {
            if visible(state, &actor.user_id, &job).await? {
                return Ok((adapter, job, actor.user_id));
            }
            break;
        }
    }
    Err(ApiError::NotFound("job".into()))
}
pub(super) async fn get(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(path): Path<JobPath>,
) -> ApiResult<Json<JobResource>> {
    let (_, job, user) = authorized(&state, &headers, &path).await?;
    Ok(Json(with_accessible_destination(&state, &user, job).await?))
}
pub(super) async fn diagnostics(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(path): Path<JobPath>,
) -> ApiResult<Json<JobPayload>> {
    Ok(Json(authorized(&state, &headers, &path).await?.1.payload))
}
pub(super) async fn cancel(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(path): Path<JobPath>,
) -> ApiResult<Json<JobResource>> {
    let (adapter, job, user) = authorized(&state, &headers, &path).await?;
    Ok(Json(adapter.cancel(&state, &job.id, &user).await?))
}
#[derive(serde::Deserialize, schemars::JsonSchema)]
pub(super) struct JobQuery {
    before: Option<String>,
    kind: Option<JobKind>,
    limit: Option<u32>,
}
fn order_by_creation(jobs: &mut [JobResource]) {
    jobs.sort_by_cached_key(|job| {
        // Older snapshot and conversion controls carry their creation time in UUIDv7.
        let created = job.created_at_ms.or_else(|| {
            let time = Uuid::parse_str(&job.id).ok()?.get_timestamp()?.to_unix();
            Some(time.0 as i64 * 1000 + i64::from(time.1 / 1_000_000))
        });
        std::cmp::Reverse((created, job.id.clone()))
    });
}

pub(super) async fn list(
    State(state): State<ApiState>,
    headers: HeaderMap,
    axum::extract::Query(query): axum::extract::Query<JobQuery>,
) -> ApiResult<Json<Vec<JobResource>>> {
    let actor = actor_from_headers(&state, &headers)?;
    let limit = query.limit.unwrap_or(50);
    if !(1..=100).contains(&limit) {
        return Err(ApiError::BadRequest("invalid page size".into()));
    }
    let mut jobs = Vec::new();
    for adapter in adapters::REGISTERED {
        jobs.extend(adapter.list(&state, &actor.user_id).await?);
    }
    order_by_creation(&mut jobs);
    let mut start = 0;
    if let Some(cursor) = &query.before {
        let invalid = || ApiError::BadRequest("invalid job cursor".into());
        let index = jobs
            .iter()
            .position(|job| job.id == *cursor)
            .ok_or_else(invalid)?;
        if !visible(&state, &actor.user_id, &jobs[index]).await? {
            return Err(invalid());
        }
        start = index + 1;
    }
    let mut page = Vec::new();
    for resource in jobs.into_iter().skip(start) {
        if query.kind.is_none_or(|kind| kind == resource.kind)
            && visible(&state, &actor.user_id, &resource).await?
        {
            page.push(with_accessible_destination(&state, &actor.user_id, resource).await?);
            if page.len() == limit as usize {
                break;
            }
        }
    }
    Ok(Json(page))
}

#[derive(serde::Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Start {
    dataset_id: String,
    operation_id: String,
}
pub(super) async fn start(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(input): Json<Start>,
) -> ApiResult<Json<JobResource>> {
    let actor = actor_from_headers(&state, &headers)?;
    let dataset = DatasetId::from(input.dataset_id);
    let metadata = state.repo(&dataset)?.load_dataset_config().await?;
    if metadata.dataset_id != dataset {
        return Err(ApiError::NotFound("dataset".into()));
    }
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    let operation = Uuid::parse_str(&input.operation_id)
        .map_err(|_| ApiError::BadRequest("invalid operation ID".into()))?;
    Ok(Json(
        state
            .start_ingest(metadata, actor.user_id, Some(operation))
            .await?
            .resource(),
    ))
}

pub(super) async fn preview_conversion(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(input): Json<ConvertTask>,
) -> ApiResult<Json<ConversionPreview>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&input.dataset_id.clone().into())?;
    ensure_dataset_role(
        &repo.load_committed_config().await?,
        &actor,
        DatasetRole::DataAdmin,
    )?;
    Ok(Json(
        state
            .conversion_jobs
            .preview(&repo, &input, &actor.user_id)
            .await?,
    ))
}

pub(super) async fn start_conversion(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(input): Json<StartConversion>,
) -> ApiResult<Json<JobResource>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&input.task.dataset_id.clone().into())?;
    ensure_dataset_role(
        &repo.load_committed_config().await?,
        &actor,
        DatasetRole::DataAdmin,
    )?;
    let operation = Uuid::parse_str(&input.operation_id)
        .map_err(|_| ApiError::BadRequest("invalid operation ID".into()))?;
    Ok(Json(
        state
            .conversion_jobs
            .start(repo, input.task, &input.revision, operation, actor.user_id)
            .await
            .map_err(|error| match error {
                labello_storage::StorageError::StaleConversionRevision => {
                    ApiError::ConfigConflict(vec![admin_config::field("revision", "staleRevision")])
                }
                other => ApiError::from(other),
            })?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_import_precedes_a_full_page_of_older_jobs() {
        let mut jobs = (0..=100)
            .map(|i| JobResource {
                id: format!("imp_{:03}", 100 - i),
                created_at_ms: Some(i),
                kind: JobKind::Import,
                creator: "owner".into(),
                dataset: None,
                phase: JobPhase::Finished,
                progress: Default::default(),
                cancelable: false,
                outcome: Some(JobOutcome::Completed),
                recoverable_action: None,
                diagnostics_link: String::new(),
                payload: JobPayload::Import(ImportProgress {
                    accepted_files: 0,
                    accepted_bytes: labello_contract::DecimalU64(0),
                    detail_url: String::new(),
                }),
            })
            .collect::<Vec<_>>();
        order_by_creation(&mut jobs);
        assert_eq!(jobs[0].id, "imp_000");
        assert_eq!(jobs[100].id, "imp_100");
    }

    #[tokio::test]
    async fn import_visibility_requires_creator_even_for_another_bootstrap_admin() {
        let root = tempfile::tempdir().unwrap();
        let owner = UserId::from("owner");
        let admin = UserId::from("admin");
        let state =
            ApiState::new(root.path()).with_bootstrap_admins([owner.clone(), admin.clone()]);
        let metadata = DatasetMetadata::new("ds".into(), "Dataset", labello_domain::now());
        let mut resource = state
            .ingest_jobs
            .admit(&metadata, owner.clone(), None)
            .await
            .unwrap()
            .resource();
        resource.kind = JobKind::Import;
        resource.dataset = None;
        assert!(visible(&state, &owner, &resource).await.unwrap());
        assert!(!visible(&state, &admin, &resource).await.unwrap());
    }
}

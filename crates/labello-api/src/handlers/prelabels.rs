use super::*;
use labello_domain::{PrelabelAdminCommand, PrelabelAdminState};
use labello_storage::prelabel::PrelabelFailure;

pub(crate) fn failure(error: PrelabelFailure) -> ApiError {
    match error {
        PrelabelFailure::RoleDenied => ApiError::RoleDenied(error.to_string()),
        PrelabelFailure::Storage => ApiError::Internal("prelabel storage failed".into()),
        PrelabelFailure::Invalid => ApiError::BadRequest(error.to_string()),
        PrelabelFailure::NotFound => ApiError::NotFound(error.to_string()),
        PrelabelFailure::Limit | PrelabelFailure::Busy => {
            ApiError::ResourceLimit(Box::new(ApiError::Conflict(error.to_string())))
        }
        PrelabelFailure::Stale | PrelabelFailure::Paused | PrelabelFailure::NotReady => {
            ApiError::Conflict(error.to_string())
        }
        PrelabelFailure::Inference
        | PrelabelFailure::ModelUnavailable
        | PrelabelFailure::ModelInvalid => ApiError::Unprocessable(error.to_string()),
    }
}

pub(super) async fn inspect_model(
    State(state): State<ApiState>,
    Path(DatasetPath { dataset_id }): Path<DatasetPath>,
    headers: HeaderMap,
    Json(request): Json<labello_client::PrelabelModelCheckRequest>,
) -> ApiResult<Json<ModelInspection>> {
    let dataset_id = DatasetId::from(dataset_id);
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    ensure_dataset_role(
        &repo.load_dataset_config().await?,
        &actor,
        DatasetRole::DataAdmin,
    )?;
    super::contract::exact_json(ModelInspection(
        state
            .prelabel_service()?
            .inspect_model(&request.location)
            .await
            .map_err(failure)?,
    ))
}

pub(super) async fn admin_state(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
) -> ApiResult<Json<PrelabelAdminState>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    ensure_dataset_role(
        &repo.load_dataset_config().await?,
        &actor,
        DatasetRole::DataAdmin,
    )?;
    state
        .synchronize_workflow_prelabels(&dataset_id, &repo, false)
        .await?;
    Ok(Json(
        state
            .prelabel_service()?
            .admin_state(&dataset_id)
            .await
            .map_err(failure)?,
    ))
}

pub(super) async fn admin_command(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
    Json(command): Json<PrelabelAdminCommand>,
) -> ApiResult<Json<PrelabelAdminState>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    ensure_dataset_role(
        &repo.load_dataset_config().await?,
        &actor,
        DatasetRole::DataAdmin,
    )?;
    Ok(Json(
        state
            .prelabel_service()?
            .command(&dataset_id, repo.as_ref().clone(), command)
            .await
            .map_err(failure)?,
    ))
}

use labello_contract::{jobs::JobResource, predictions::*};

async fn prediction_repo(
    state: &ApiState,
    headers: &HeaderMap,
    dataset: &DatasetId,
) -> ApiResult<std::sync::Arc<labello_storage::DatasetRepository>> {
    let actor = actor_from_headers(state, headers)?;
    let repo = state.repo(dataset)?;
    let metadata = repo.load_dataset_config().await?;
    if &metadata.dataset_id != dataset {
        return Err(ApiError::NotFound("dataset".into()));
    }
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    Ok(repo)
}

pub(super) async fn predictions(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(path): Path<DatasetPath>,
) -> ApiResult<Json<Vec<PredictionWorkflow>>> {
    let dataset = DatasetId::from(path.dataset_id);
    let repo = prediction_repo(&state, &headers, &dataset).await?;
    if !state.prelabel_available() {
        let metadata = repo.load_dataset_config().await?;
        let workflows = metadata
            .tasks
            .iter()
            .filter_map(|task| {
                let id = labello_domain::workflow_prelabel_config(&metadata, task)
                    .map(|c| &c.config_id)
                    .or_else(|| task.prelabel_config_ids.first())?;
                Some(PredictionWorkflow {
                    workflow_id: task.task_id.to_string(),
                    name: task.name.clone(),
                    kind: task.annotation_type.to_string(),
                    config_id: id.to_string(),
                    preparation: Preparation::Failed {
                        reason: if task.enabled {
                            PredictionBlocker::ModelUnavailable
                        } else {
                            PredictionBlocker::Disabled
                        },
                    },
                    run_id: None,
                    updated_at: None,
                })
            })
            .collect();
        return Ok(Json(workflows));
    }
    Ok(Json(
        state
            .prelabel_service()?
            .predictions(&dataset, &repo)
            .await
            .map_err(failure)?,
    ))
}

pub(super) async fn dry_run(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(path): Path<DatasetPath>,
    Json(selection): Json<PredictionSelection>,
) -> ApiResult<Json<PredictionDryRun>> {
    let dataset = DatasetId::from(path.dataset_id);
    let repo = prediction_repo(&state, &headers, &dataset).await?;
    Ok(Json(
        state
            .prelabel_service()?
            .prediction_dry_run(&dataset, &repo, &selection)
            .await
            .map_err(failure)?,
    ))
}

pub(super) async fn generate(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(path): Path<DatasetPath>,
    Json(input): Json<GeneratePredictions>,
) -> ApiResult<Json<JobResource>> {
    let dataset = DatasetId::from(path.dataset_id);
    let repo = prediction_repo(&state, &headers, &dataset).await?;
    let actor = actor_from_headers(&state, &headers)?;
    Ok(Json(
        state
            .prelabel_service()?
            .generate_predictions(&dataset, repo.as_ref().clone(), actor.user_id, input)
            .await
            .map_err(|e| match e {
                PrelabelFailure::Stale => {
                    ApiError::ConfigConflict(vec![admin_config::field("revision", "staleRevision")])
                }
                other => failure(other),
            })?,
    ))
}

pub(super) async fn scope_preview(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(path): Path<DatasetPath>,
    Json(request): Json<PredictionScopeRequest>,
) -> ApiResult<Json<PredictionScopePreview>> {
    let dataset = DatasetId::from(path.dataset_id);
    let repo = prediction_repo(&state, &headers, &dataset).await?;
    let actor = actor_from_headers(&state, &headers)?;
    Ok(Json(
        state
            .prelabel_service()?
            .prediction_scope_preview(&dataset, &repo, &actor.user_id, &request)
            .await
            .map_err(failure)?,
    ))
}

pub(super) async fn change_scope(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(path): Path<DatasetPath>,
    Json(request): Json<ChangePredictionScope>,
) -> ApiResult<axum::http::StatusCode> {
    let dataset = DatasetId::from(path.dataset_id);
    let repo = prediction_repo(&state, &headers, &dataset).await?;
    let actor = actor_from_headers(&state, &headers)?;
    state
        .prelabel_service()?
        .change_prediction_scope(&dataset, &repo, &actor.user_id, &request)
        .await
        .map_err(|e| match e {
            PrelabelFailure::Stale => {
                ApiError::ConfigConflict(vec![admin_config::field("revision", "staleRevision")])
            }
            other => failure(other),
        })?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

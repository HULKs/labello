use std::collections::BTreeSet;

use axum::{
    Json,
    body::Body,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::IntoResponse,
};
use labello_client::{
    CreateDatasetRequest, DatasetUser, ImageExplorerQuery, SetDatasetRolesRequest,
    UpdateDatasetConfigRequest,
};
use labello_contract::AuthOptions;
use labello_domain::{
    Actor, DatasetId, DatasetMetadata, DatasetRole, DatasetRoleAssignment, ImageExplorerPage,
    PrelabelConfig, TaskDefinition, TaskStatus,
};

use crate::{
    ApiState,
    auth::{
        actor_from_headers, ensure_any_dataset_role, ensure_bootstrap_admin, ensure_dataset_role,
        has_dataset_role, session_token,
    },
    error::{ApiError, ApiResult},
};

// The persisted domain uses schemars 0.8. Inline its nested schemas at the aide 0.9 boundary.
macro_rules! contract_schema {
    ($ty:ty) => {
        impl schemars::JsonSchema for $ty {
            fn schema_name() -> std::borrow::Cow<'static, str> {
                stringify!($ty).into()
            }
            fn json_schema(generator: &mut schemars::SchemaGenerator) -> schemars::Schema {
                labello_client::wire_schema::<Self>(generator)
            }
        }
    };
}

#[derive(serde::Serialize, serde::Deserialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(transparent)]
struct DatasetRead(DatasetMetadata);
contract_schema!(DatasetRead);

#[derive(serde::Serialize, serde::Deserialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(transparent)]
struct BindingRead(labello_domain::KeybindingSet);
contract_schema!(BindingRead);

#[derive(serde::Serialize, domain_schema::JsonSchema)]
#[schemars(crate = "domain_schema")]
#[serde(transparent)]
struct ModelInspection(labello_domain::PrelabelModelInspection);
contract_schema!(ModelInspection);

mod admin_config;
mod admin_schema;
mod admin_template;
mod box_objects;
mod capabilities;
mod workspace;
use admin_schema::validate_annotation_schema;
mod contract;
mod deployment;
mod events;
mod exports;
mod global;
mod imports;
mod ingest;
mod inspection;
mod jobs;
mod oauth_routes;
pub(crate) mod prelabels;
mod presence;
mod snapshots;
mod statistics;
mod tutorial;
mod workflow;

mod registration;
#[cfg(test)]
pub(crate) use registration::fixtures;
pub use registration::{openapi_document, production_service, serve};

#[derive(serde::Deserialize, schemars::JsonSchema)]
struct DatasetPath {
    dataset_id: String,
}

async fn dataset_progress(
    State(state): State<ApiState>,
    Path(path): Path<DatasetPath>,
    headers: HeaderMap,
) -> ApiResult<Json<labello_contract::progress::DatasetProgress>> {
    let actor = actor_from_headers(&state, &headers)?;
    let dataset_id = DatasetId::from(path.dataset_id);
    let repo = state.repo(&dataset_id)?;
    let (_guard, config) = repo.config_reader().await?;
    if config.dataset_id != dataset_id {
        return Err(ApiError::NotFound("dataset".into()));
    }
    ensure_any_dataset_role(&config, &actor)?;
    Ok(Json(repo.dataset_progress()))
}

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "ok": true, "service": "labello" }))
}

async fn auth_options(State(state): State<ApiState>) -> Json<AuthOptions> {
    Json(AuthOptions {
        github_oauth: state.github_oauth.is_some(),
        local_admin_login: state.local_admin_login_enabled(),
    })
}

async fn local_admin_login(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> ApiResult<axum::response::Response> {
    let user_id = state
        .local_admin_user_id()
        .cloned()
        .ok_or_else(|| ApiError::NotFound("local admin login".to_string()))?;
    crate::csrf::require_login_origin(&state, &headers)?;
    let timestamp = labello_domain::now();
    let account = if let Some(account) = state.server_store.user(&user_id)? {
        account
    } else {
        state
            .server_store
            .upsert_user(labello_domain::UserAccount {
                user_id: user_id.clone(),
                display_name: user_id.to_string(),
                github_user_id: None,
                github_login: None,
                created_at: timestamp,
                updated_at: timestamp,
            })?
    };
    if let Some(token) = session_token(&headers) {
        state.server_store.delete_session(&token)?;
    }
    let session = state.create_session(user_id)?;
    let cookie = crate::session::session_cookie(&session.cookie, state.session_cookie_secure());
    tracing::info!(
        event = "auth.local_admin.completed",
        user_id = %account.user_id,
        "local administrator login completed"
    );
    Ok((
        [
            (
                header::SET_COOKIE,
                HeaderValue::from_str(&cookie)
                    .map_err(|error| ApiError::Internal(error.to_string()))?,
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        Json(session_info(&state, account, session.csrf)),
    )
        .into_response())
}

async fn me(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> ApiResult<axum::response::Response> {
    // No cookie means signed out; a cookie the store no longer knows is an
    // ended session, so the client can tell the user why they were signed out.
    let cookie_token = session_token(&headers)
        .ok_or_else(|| ApiError::Unauthorized("login required".to_string()))?;
    let session = state
        .server_store
        .session(&cookie_token)?
        .ok_or(ApiError::SessionExpired)?;
    let account = session.account;
    tracing::info!(
        event = "auth.completed",
        auth_mode = "session",
        user_id = %account.user_id,
        "authentication completed"
    );
    Ok((
        [(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))],
        Json(session_info(&state, account, session.csrf_token)),
    )
        .into_response())
}

fn session_info(
    state: &ApiState,
    account: labello_domain::UserAccount,
    csrf_token: String,
) -> labello_contract::session::SessionInfo {
    // The wire timestamps keep the domain's serialized form.
    let timestamp = |value: &labello_domain::Timestamp| {
        serde_json::to_value(value)
            .ok()
            .and_then(|value| value.as_str().map(str::to_owned))
            .unwrap_or_default()
    };
    labello_contract::session::SessionInfo {
        can_create_datasets: state.is_bootstrap_admin(&account.user_id),
        prelabel_available: state.prelabel_available(),
        account: labello_contract::session::SessionAccount {
            user_id: account.user_id.to_string(),
            display_name: account.display_name,
            github_user_id: account.github_user_id,
            github_login: account.github_login,
            created_at: timestamp(&account.created_at),
            updated_at: timestamp(&account.updated_at),
        },
        csrf_token,
    }
}

fn wire_role(role: &DatasetRole) -> labello_contract::session::DatasetRole {
    use labello_contract::session::DatasetRole as Wire;
    match role {
        DatasetRole::Annotator => Wire::Annotator,
        DatasetRole::Reviewer => Wire::Reviewer,
        DatasetRole::LegacyAdjudicator => Wire::Adjudicator,
        DatasetRole::DataAdmin => Wire::DataAdmin,
    }
}

async fn logout(
    State(state): State<ApiState>,
    headers: HeaderMap,
    _body: axum::body::Bytes,
) -> ApiResult<axum::response::Response> {
    if let Some(token) = session_token(&headers) {
        state.server_store.delete_session(&token)?;
    }
    tracing::info!(event = "auth.session.deleted", "session deleted");
    let cookie = crate::session::expired_session_cookie(state.session_cookie_secure());
    Ok((
        [(
            header::SET_COOKIE,
            HeaderValue::from_str(&cookie)
                .map_err(|error| ApiError::Internal(error.to_string()))?,
        )],
        StatusCode::NO_CONTENT,
    )
        .into_response())
}

async fn list_dataset_users(
    State(state): State<ApiState>,
    Path(DatasetPath { dataset_id }): Path<DatasetPath>,
    headers: HeaderMap,
) -> ApiResult<Json<Vec<DatasetUser>>> {
    let dataset_id = DatasetId::from(dataset_id);
    let actor = actor_from_headers(&state, &headers)?;
    let metadata = state.repo(&dataset_id)?.load_dataset_config().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    let mut users = state
        .server_store
        .users()?
        .into_iter()
        .map(|account| (account.user_id.clone(), account))
        .collect::<std::collections::BTreeMap<_, _>>();
    for assignment in &metadata.role_assignments {
        users
            .entry(assignment.user_id.clone())
            .or_insert_with(|| labello_domain::UserAccount {
                user_id: assignment.user_id.clone(),
                display_name: assignment.user_id.to_string(),
                github_user_id: None,
                github_login: None,
                created_at: assignment.assigned_at,
                updated_at: assignment.assigned_at,
            });
    }
    Ok(Json(
        users
            .into_values()
            .map(|account| {
                let roles = metadata
                    .role_assignments
                    .iter()
                    .find(|assignment| assignment.user_id == account.user_id)
                    .map(|assignment| assignment.roles.iter().cloned().collect())
                    .unwrap_or_default();
                DatasetUser { account, roles }
            })
            .collect(),
    ))
}

async fn set_dataset_roles(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
    Json(request): Json<SetDatasetRolesRequest>,
) -> ApiResult<Json<DatasetUser>> {
    let actor = actor_from_headers(&state, &headers)?;
    request.user_id.validate_path_segment()?;
    if request.roles.contains(&DatasetRole::LegacyAdjudicator) {
        return Err(ApiError::BadRequest("unsupported dataset role".into()));
    }
    let repo = state.repo(&dataset_id)?;
    let (writer, mut metadata) = repo.config_writer().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    let account = state
        .server_store
        .user(&request.user_id)?
        .or_else(|| {
            metadata
                .role_assignments
                .iter()
                .find(|assignment| assignment.user_id == request.user_id)
                .map(|assignment| labello_domain::UserAccount {
                    user_id: assignment.user_id.clone(),
                    display_name: assignment.user_id.to_string(),
                    github_user_id: None,
                    github_login: None,
                    created_at: assignment.assigned_at,
                    updated_at: assignment.assigned_at,
                })
        })
        .ok_or_else(|| {
            ApiError::BadRequest(format!(
                "user {} has not logged in and is not in the user directory",
                request.user_id
            ))
        })?;
    let roles: BTreeSet<_> = request.roles.iter().cloned().collect();
    if roles.len() != request.roles.len() {
        return Err(ApiError::BadRequest("duplicate dataset roles".to_string()));
    }
    if request.user_id == actor.user_id && !roles.contains(&DatasetRole::DataAdmin) {
        return Err(ApiError::BadRequest(
            "cannot remove your own data_admin role through the API".to_string(),
        ));
    }
    metadata
        .role_assignments
        .retain(|assignment| assignment.user_id != request.user_id);
    if !roles.is_empty() {
        metadata.role_assignments.push(DatasetRoleAssignment {
            dataset_id: dataset_id.clone(),
            user_id: request.user_id.clone(),
            roles: roles.clone(),
            assigned_at: labello_domain::now(),
            assigned_by: Some(actor.user_id.clone()),
        });
    }
    if !metadata
        .role_assignments
        .iter()
        .any(|assignment| assignment.roles.contains(&DatasetRole::DataAdmin))
    {
        return Err(ApiError::BadRequest(
            "at least one data_admin role assignment is required".to_string(),
        ));
    }
    metadata.updated_at = labello_domain::now();
    writer.commit(&metadata).await?;
    tracing::info!(
        event = "dataset.roles.updated",
        dataset_id = %dataset_id,
        actor_user_id = %actor.user_id,
        target_user_id = %request.user_id,
        role_count = roles.len(),
        "dataset roles updated"
    );
    Ok(Json(DatasetUser {
        account,
        roles: roles.into_iter().collect(),
    }))
}

// The typed creation receipt guarantees the ID. Legacy callers also receive the full metadata.
#[derive(schemars::JsonSchema, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CreatedDataset {
    dataset_id: String,
}

async fn create_dataset(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(request): Json<CreateDatasetRequest>,
) -> ApiResult<axum::response::Response> {
    create_dataset_inner(&state, &headers, request)
        .await
        .map(|metadata| Json(metadata).into_response())
}

async fn create_dataset_inner(
    state: &ApiState,
    headers: &HeaderMap,
    request: CreateDatasetRequest,
) -> ApiResult<DatasetMetadata> {
    let actor = actor_from_headers(state, headers)?;
    ensure_bootstrap_admin(state, &actor, "create datasets")?;
    if actor.user_id != request.admin_user_id && !state.is_bootstrap_admin(&request.admin_user_id) {
        return Err(ApiError::Unauthorized(
            "bootstrap admins can only create datasets for themselves or another bootstrap admin"
                .to_string(),
        ));
    }
    request.dataset_id.validate_path_segment()?;
    if request.dataset_id.as_str() == ".labello-server" {
        return Err(ApiError::BadRequest(
            "dataset ID is reserved for server state".to_string(),
        ));
    }
    let _mutation = state.lock_datasets_root_mutation().await;
    if state
        .import_destination_reserved(&request.dataset_id)
        .await?
    {
        return Err(ApiError::Conflict(
            "dataset ID is reserved by an active import".to_string(),
        ));
    }
    let repo = state.repo(&request.dataset_id)?;
    let mut metadata = DatasetMetadata::new(
        request.dataset_id.clone(),
        request.name,
        labello_domain::now(),
    );
    metadata.role_assignments.push(DatasetRoleAssignment {
        dataset_id: request.dataset_id,
        user_id: request.admin_user_id,
        roles: BTreeSet::from([
            DatasetRole::DataAdmin,
            DatasetRole::Annotator,
            DatasetRole::Reviewer,
        ]),
        assigned_at: labello_domain::now(),
        assigned_by: None,
    });
    let source_repo;
    let _source_guard;
    if let Some(source_id) = request.schema_source_dataset_id {
        source_repo = state.repo(&source_id)?;
        let (guard, source) = source_repo.config_reader().await?;
        _source_guard = guard;
        ensure_dataset_role(&source, &actor, DatasetRole::DataAdmin)?;
        let expected = request
            .source_revision
            .ok_or_else(|| admin_config::invalid("sourceRevision", "required"))?;
        if expected != admin_config::revision(&source)? {
            return Err(ApiError::ConfigConflict(vec![admin_config::field(
                "sourceRevision",
                "sourceChanged",
            )]));
        }
        metadata.copy_annotation_schema_from(&source);
        validate_annotation_schema(
            &metadata.label_classes,
            &[],
            false,
            &metadata.tasks,
            &metadata.prelabel_configs,
        )?;
    }
    repo.initialize(metadata.clone()).await?;
    tracing::info!(
        event = "dataset.created",
        dataset_id = %metadata.dataset_id,
        actor_user_id = %actor.user_id,
        "dataset created"
    );
    Ok(metadata)
}

async fn list_datasets(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> ApiResult<Json<Vec<labello_contract::session::DatasetSummary>>> {
    let actor = actor_from_headers(&state, &headers)?;
    let mut summaries = Vec::new();
    tokio::fs::create_dir_all(state.datasets_root())
        .await
        .map_err(|source| labello_storage::StorageError::Io {
            path: state.datasets_root().to_path_buf(),
            source,
        })?;
    let mut entries = tokio::fs::read_dir(state.datasets_root())
        .await
        .map_err(|source| labello_storage::StorageError::Io {
            path: state.datasets_root().to_path_buf(),
            source,
        })?;
    while let Some(entry) =
        entries
            .next_entry()
            .await
            .map_err(|source| labello_storage::StorageError::Io {
                path: state.datasets_root().to_path_buf(),
                source,
            })?
    {
        let file_type = match entry.file_type().await {
            Ok(file_type) => file_type,
            Err(error) => {
                tracing::warn!(
                    event = "dataset.entry.skipped",
                    error_kind = %error.kind(),
                    "could not inspect dataset entry"
                );
                continue;
            }
        };
        if !file_type.is_dir() {
            continue;
        }
        if entry.file_name() == ".labello-server" {
            continue;
        }
        let dataset_id = DatasetId::from(entry.file_name().to_string_lossy().to_string());
        let repo = match state.repo(&dataset_id) {
            Ok(repo) => repo,
            Err(_) => {
                tracing::warn!(
                    event = "dataset.entry.skipped",
                    error_kind = "invalid_id",
                    "invalid dataset directory ignored"
                );
                continue;
            }
        };
        let metadata = match repo.load_dataset_config().await {
            Ok(metadata) => metadata,
            Err(error) => {
                tracing::warn!(
                    event = "dataset.entry.skipped",
                    dataset_id = %dataset_id,
                    error_kind = error.kind(),
                    "unreadable dataset ignored"
                );
                continue;
            }
        };
        let roles = actor_roles(&metadata, &actor);
        if roles.is_empty() && !state.is_bootstrap_admin(&actor.user_id) {
            continue;
        }
        let total_images = match repo.image_count().await {
            Ok(count) => count,
            Err(error) => {
                tracing::warn!(
                    event = "dataset.image_count.failed",
                    dataset_id = %dataset_id,
                    error_kind = error.kind(),
                    "could not count dataset images"
                );
                0
            }
        };
        summaries.push(labello_contract::session::DatasetSummary {
            dataset_id: metadata.dataset_id.to_string(),
            name: metadata.name,
            roles: roles.iter().map(wire_role).collect(),
            total_images: u32::try_from(total_images).unwrap_or(u32::MAX),
        });
    }
    Ok(Json(summaries))
}

async fn get_dataset(
    State(state): State<ApiState>,
    Path(DatasetPath { dataset_id }): Path<DatasetPath>,
    headers: HeaderMap,
) -> ApiResult<Json<DatasetRead>> {
    let dataset_id = DatasetId::from(dataset_id);
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    contract::exact_json(DatasetRead(sanitize_dataset(metadata, &actor)))
}

async fn get_admin_dataset(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
) -> ApiResult<Json<LegacyAdminForm>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    config_response(metadata)
}

async fn update_dataset_config(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
    Json(request): Json<UpdateDatasetConfigRequest>,
) -> ApiResult<Json<LegacyAdminForm>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    ensure_dataset_role(
        &repo.load_dataset_config().await?,
        &actor,
        DatasetRole::DataAdmin,
    )?;
    let _prelabel_guard = state.lock_prelabel_configuration(&dataset_id).await?;
    let (writer, mut metadata) = repo.config_writer().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    if request.expected_revision != admin_config::revision(&metadata)? {
        return Err(ApiError::ConfigConflict(vec![admin_config::field(
            "expectedRevision",
            "changed",
        )]));
    }
    validate_config_update(&metadata, &request, &actor, repo.colours_migrated().await?)?;
    apply_config(&repo, &mut metadata, request)?;
    writer.commit(&metadata).await?;
    drop(_prelabel_guard);
    state
        .synchronize_workflow_prelabels(&dataset_id, &repo, true)
        .await?;
    tracing::info!(
        event = "dataset.configuration.updated",
        dataset_id = %dataset_id,
        actor_user_id = %actor.user_id,
        task_count = metadata.tasks.len(),
        class_count = metadata.label_classes.len(),
        image_root_count = metadata.image_roots.len(),
        "dataset configuration updated"
    );
    config_response(metadata)
}

fn apply_config(
    repo: &labello_storage::DatasetRepository,
    metadata: &mut DatasetMetadata,
    request: UpdateDatasetConfigRequest,
) -> ApiResult<()> {
    for (i, root) in request.image_roots.iter().enumerate() {
        let path = format!("imageRoots[{i}]");
        if !admin_schema::valid_relative_path(root) {
            return Err(admin_config::invalid(&path, "invalidPath"));
        }
        repo.safe_relative_root(root)
            .map_err(|_| admin_config::invalid(&path, "invalidPath"))?;
    }
    metadata.name = request.name;
    metadata.image_roots = normalize_roots(request.image_roots);
    metadata.label_classes = request.label_classes;
    admin_schema::replace_tasks(metadata, request.tasks)?;
    metadata.role_assignments = request.role_assignments;
    metadata.imbalance = request.imbalance;
    metadata.preload_queue_size = request.preload_queue_size;
    metadata.workflow_queue = request.workflow_queue;
    metadata.bounding_box_visibility = request.bounding_box_visibility;
    metadata.prelabel_configs = request.prelabel_configs;
    metadata.updated_at = labello_domain::now();
    Ok(())
}

async fn create_snapshot(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
) -> ApiResult<Json<labello_domain::DatasetSnapshot>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    let snapshot = repo.create_snapshot().await?;
    tracing::info!(
        event = "snapshot.created",
        dataset_id = %dataset_id,
        actor_user_id = %actor.user_id,
        snapshot_id = %snapshot.snapshot_id,
        "dataset snapshot created"
    );
    Ok(Json(snapshot))
}

async fn list_snapshots(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
) -> ApiResult<Json<Vec<labello_domain::DatasetSnapshot>>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    Ok(Json(repo.list_snapshots().await?))
}

async fn download_snapshot_file(
    State(state): State<ApiState>,
    Path((dataset_id, snapshot_id, file_path)): Path<(DatasetId, String, String)>,
    headers: HeaderMap,
) -> ApiResult<impl IntoResponse> {
    let (repo, _) = snapshots::authorized(&state, &headers, &dataset_id).await?;
    let file = repo.open_snapshot_file(&snapshot_id, &file_path).await?;
    let length = file
        .metadata()
        .await
        .map_err(|_| ApiError::Internal("snapshot member unavailable".into()))?
        .len();
    let body = Body::from_stream(futures::stream::try_unfold(file, |mut file| async move {
        use tokio::io::AsyncReadExt;
        let mut buffer = vec![0; 64 * 1024];
        let n = file.read(&mut buffer).await?;
        buffer.truncate(n);
        Ok::<_, std::io::Error>((n != 0).then_some((axum::body::Bytes::from(buffer), file)))
    }));
    let media_type = mime_guess::from_path(&file_path).first_or_octet_stream();
    let file_name = file_path.rsplit('/').next().unwrap_or("snapshot-file");
    let disposition = format!("attachment; filename=\"{}\"", file_name.replace('"', ""));
    Ok((
        [
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-store"),
            ),
            (header::CONTENT_LENGTH, HeaderValue::from(length)),
            (
                header::CONTENT_TYPE,
                HeaderValue::from_str(media_type.as_ref())
                    .map_err(|error| ApiError::Internal(error.to_string()))?,
            ),
            (
                header::CONTENT_DISPOSITION,
                HeaderValue::from_str(&disposition)
                    .map_err(|error| ApiError::Internal(error.to_string()))?,
            ),
        ],
        body,
    ))
}

async fn return_to_review(
    State(state): State<ApiState>,
    Path((dataset_id, image_id)): Path<(DatasetId, labello_domain::ImageId)>,
    headers: HeaderMap,
    Json(request): Json<labello_domain::ReturnToReviewRequest>,
) -> ApiResult<Json<labello_domain::ImageState>> {
    request.validate().map_err(|_| {
        ApiError::BadRequest(
            "select workflows and enter a nonblank reason of at most 2000 bytes".into(),
        )
    })?;
    image_id.validate_path_segment()?;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    Ok(Json(
        repo.return_to_review(&actor.user_id, &image_id, request)
            .await?,
    ))
}

async fn list_images(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    Query(query): Query<ImageExplorerQuery>,
    headers: HeaderMap,
) -> ApiResult<Json<ImageExplorerPage>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    let index = repo.load_images_index().await?;
    let search = query
        .search
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_lowercase);
    let mut images: Vec<_> = index
        .images_by_hash
        .into_values()
        .filter(|image| {
            search.as_ref().is_none_or(|search| {
                image.file_name.to_lowercase().contains(search)
                    || image.canonical_path.to_lowercase().contains(search)
            })
        })
        .collect();
    images.sort_by(|a, b| {
        a.canonical_path
            .cmp(&b.canonical_path)
            .then_with(|| a.image_id.cmp(&b.image_id))
    });
    let page = query.page.max(1);
    let page_size = query.page_size.clamp(1, 100);
    let unfiltered = query.status.is_none() && query.task_id.is_none() && query.class_id.is_none();
    let indexed_total = images.len();
    if unfiltered {
        // Page membership depends only on indexed identity; replay only this page.
        images = images
            .into_iter()
            .skip(page.saturating_sub(1).saturating_mul(page_size))
            .take(page_size)
            .collect();
    }
    let mut items = Vec::new();
    for image in images {
        let item = repo.image_explorer_item(image, &metadata.tasks).await?;
        if query.status.as_ref().is_some_and(|status| {
            if let Some(task_id) = query.task_id.as_ref() {
                item.task_statuses.get(task_id) != Some(status)
            } else if *status == TaskStatus::Completed {
                metadata.tasks.is_empty()
                    || !metadata
                        .tasks
                        .iter()
                        .all(|task| item.task_statuses.get(&task.task_id) == Some(status))
            } else {
                !item
                    .task_statuses
                    .values()
                    .any(|candidate| candidate == status)
            }
        }) {
            continue;
        }
        if query
            .task_id
            .as_ref()
            .is_some_and(|task_id| !item.task_statuses.contains_key(task_id))
        {
            continue;
        }
        if query
            .class_id
            .as_ref()
            .is_some_and(|class_id| !item.class_ids.contains(class_id))
        {
            continue;
        }
        items.push(item);
    }
    items.sort_by(|left, right| {
        left.image
            .canonical_path
            .cmp(&right.image.canonical_path)
            .then_with(|| left.image.image_id.cmp(&right.image.image_id))
    });
    let total_items = if unfiltered {
        indexed_total
    } else {
        items.len()
    };
    let total_pages = total_items.div_ceil(page_size);
    let start = page
        .saturating_sub(1)
        .saturating_mul(page_size)
        .min(total_items);
    let end = start.saturating_add(page_size).min(total_items);
    Ok(Json(ImageExplorerPage {
        items: if unfiltered {
            items
        } else {
            items[start..end].to_vec()
        },
        page,
        page_size,
        total_items,
        total_pages,
    }))
}

async fn list_tasks(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
) -> ApiResult<Json<Vec<TaskDefinition>>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    Ok(Json(metadata.tasks))
}

async fn add_task(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
    Json(task): Json<TaskDefinition>,
) -> ApiResult<Json<TaskDefinition>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    ensure_dataset_role(
        &repo.load_dataset_config().await?,
        &actor,
        DatasetRole::DataAdmin,
    )?;
    let _prelabel_guard = state.lock_prelabel_configuration(&dataset_id).await?;
    let (writer, mut metadata) = repo.config_writer().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    validate_enabled_task(&task)?;
    validate_prelabel_selection(&task, None)?;
    let mut tasks = metadata.tasks.clone();
    tasks.retain(|existing| existing.task_id != task.task_id);
    tasks.push(task.clone());
    admin_schema::replace_tasks(&mut metadata, tasks)?;
    validate_annotation_schema(
        &metadata.label_classes,
        &metadata.label_classes,
        repo.colours_migrated().await?,
        &metadata.tasks,
        &metadata.prelabel_configs,
    )?;
    metadata.updated_at = labello_domain::now();
    writer.commit(&metadata).await?;
    drop(_prelabel_guard);
    state
        .synchronize_workflow_prelabels(&dataset_id, &repo, true)
        .await?;
    Ok(Json(task))
}

async fn list_prelabel_configs(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
) -> ApiResult<Json<Vec<PrelabelConfig>>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    Ok(Json(sanitize_dataset(metadata, &actor).prelabel_configs))
}

async fn add_prelabel_config(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
    Json(config): Json<PrelabelConfig>,
) -> ApiResult<Json<PrelabelConfig>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    ensure_dataset_role(
        &repo.load_dataset_config().await?,
        &actor,
        DatasetRole::DataAdmin,
    )?;
    let _prelabel_guard = state.lock_prelabel_configuration(&dataset_id).await?;
    let (writer, mut metadata) = repo.config_writer().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    config
        .validate()
        .map_err(|error| ApiError::BadRequest(error.to_string()))?;
    if config.yolo.as_ref().is_some_and(|spec| {
        spec.mapped_classes().any(|id| {
            !metadata
                .label_classes
                .iter()
                .any(|class| &class.class_id == id)
        })
    }) {
        return Err(ApiError::BadRequest(
            "model mapping references an unknown class".into(),
        ));
    }
    metadata
        .prelabel_configs
        .retain(|existing| existing.config_id != config.config_id);
    metadata.prelabel_configs.push(config.clone());
    metadata.updated_at = labello_domain::now();
    writer.commit(&metadata).await?;
    drop(_prelabel_guard);
    state
        .synchronize_workflow_prelabels(&dataset_id, &repo, true)
        .await?;
    Ok(Json(config))
}

fn sanitize_dataset(mut metadata: DatasetMetadata, actor: &Actor) -> DatasetMetadata {
    metadata.images.clear();
    if !has_dataset_role(&metadata, &actor.user_id, &DatasetRole::DataAdmin) {
        metadata.role_assignments.clear();
        metadata.image_roots.clear();
        metadata
            .prelabel_configs
            .retain(|config| config.available_to_annotators);
    }
    metadata
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LegacyAdminForm {
    expected_revision: String,
    #[serde(flatten)]
    metadata: DatasetMetadata,
}

fn config_response(mut metadata: DatasetMetadata) -> ApiResult<Json<LegacyAdminForm>> {
    metadata.images.clear();
    Ok(Json(LegacyAdminForm {
        expected_revision: admin_config::revision(&metadata)?,
        metadata,
    }))
}

fn actor_roles(metadata: &DatasetMetadata, actor: &Actor) -> Vec<DatasetRole> {
    metadata
        .role_assignments
        .iter()
        .find(|assignment| {
            assignment.dataset_id == metadata.dataset_id && assignment.user_id == actor.user_id
        })
        .map(|assignment| assignment.roles.iter().cloned().collect())
        .unwrap_or_default()
}

fn validate_config_update(
    metadata: &DatasetMetadata,
    request: &UpdateDatasetConfigRequest,
    actor: &Actor,
    colours_migrated: bool,
) -> ApiResult<()> {
    use admin_config::invalid;
    if request
        .imbalance
        .as_ref()
        .is_some_and(|balance| i64::try_from(balance.max_difference).is_err())
    {
        return Err(invalid("imbalance.maxDifference", "outOfRange"));
    }
    request
        .bounding_box_visibility
        .validate()
        .map_err(|_| invalid("boundingBoxVisibility.iouThreshold", "outOfRange"))?;
    labello_domain::validate_preload_queue_size(request.preload_queue_size)
        .map_err(|_| invalid("preloadQueueSize", "outOfRange"))?;
    if !(1..=32).contains(&request.workflow_queue.switch_dwell) {
        return Err(invalid("switchDwell", "outOfRange"));
    }
    if request
        .workflow_queue
        .max_pending_overviews
        .is_some_and(|n| !(1..=100_000).contains(&n))
    {
        return Err(invalid("maxPendingOverviews", "outOfRange"));
    }
    request
        .workflow_queue
        .validate()
        .map_err(|_| invalid("historyDepth", "outOfRange"))?;
    if request.name.trim().is_empty() {
        return Err(invalid("name", "required"));
    }
    if request
        .image_roots
        .iter()
        .all(|root| root.trim().is_empty())
    {
        return Err(invalid("imageRoots", "required"));
    }
    validate_annotation_schema(
        &request.label_classes,
        &metadata.label_classes,
        colours_migrated,
        &request.tasks,
        &request.prelabel_configs,
    )?;
    for (i, task) in request.tasks.iter().enumerate() {
        validate_prelabel_selection(task, metadata.task(&task.task_id)).map_err(|_| {
            invalid(
                &format!("tasks[{i}].prelabelConfigIds"),
                "prelabelSelection",
            )
        })?;
    }
    admin_schema::validate_prelabels(metadata, request)?;

    let mut role_users = BTreeSet::new();
    for assignment in &request.role_assignments {
        let path = format!(
            "members[{}]",
            serde_json::Value::String(assignment.user_id.to_string())
        );
        if assignment.roles.contains(&DatasetRole::LegacyAdjudicator) {
            return Err(invalid(&path, "unsupportedRole"));
        }
        assignment
            .user_id
            .validate_path_segment()
            .map_err(|_| invalid(&path, "invalidUserId"))?;
        if assignment.dataset_id != metadata.dataset_id {
            return Err(ApiError::BadRequest(format!(
                "role assignment for {} belongs to a different dataset",
                assignment.user_id
            )));
        }
        if assignment.roles.is_empty() {
            return Err(invalid(&path, "emptyRoles"));
        }
        if !role_users.insert(&assignment.user_id) {
            return Err(ApiError::BadRequest(format!(
                "duplicate role assignment for user {}",
                assignment.user_id
            )));
        }
    }
    let has_admin = request.role_assignments.iter().any(|assignment| {
        assignment.dataset_id == metadata.dataset_id
            && assignment.roles.contains(&DatasetRole::DataAdmin)
    });
    if !has_admin {
        return Err(invalid("members", "lastAdmin"));
    }
    let actor_still_admin = request.role_assignments.iter().any(|assignment| {
        assignment.dataset_id == metadata.dataset_id
            && assignment.user_id == actor.user_id
            && assignment.roles.contains(&DatasetRole::DataAdmin)
    });
    if !actor_still_admin {
        return Err(invalid("members", "selfDemotion"));
    }
    Ok(())
}

fn validate_prelabel_selection(
    task: &TaskDefinition,
    previous: Option<&TaskDefinition>,
) -> ApiResult<()> {
    if task.prelabel_config_ids.len() > 1
        && previous.is_none_or(|old| old.prelabel_config_ids != task.prelabel_config_ids)
    {
        return Err(ApiError::BadRequest(
            "select at most one prelabel configuration per workflow".into(),
        ));
    }
    Ok(())
}

fn validate_enabled_task(task: &TaskDefinition) -> ApiResult<()> {
    if !task.review.is_current() {
        return Err(ApiError::BadRequest(
            "unsupported review configuration".into(),
        ));
    }
    if task.enabled && task.class_ids.len() != 1 {
        return Err(ApiError::BadRequest(format!(
            "enabled task {} must have exactly one class",
            task.task_id
        )));
    }
    Ok(())
}

fn normalize_roots(roots: Vec<String>) -> Vec<String> {
    let mut normalized: Vec<_> = roots
        .into_iter()
        .map(|root| root.trim().trim_matches('/').to_string())
        .filter(|root| !root.is_empty())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    if normalized.is_empty() {
        normalized.push("images".to_string());
    }
    normalized
}

#[cfg(test)]
mod report_tests {
    use super::*;

    #[test]
    fn enabled_tasks_require_exactly_one_class() {
        let mut task = TaskDefinition {
            task_id: labello_domain::TaskId::from("task"),
            name: "Task".to_string(),
            annotation_type: labello_domain::AnnotationType::BoundingBox,
            class_ids: Vec::new(),
            instructions: labello_domain::TutorialContent {
                title: "Instructions".to_string(),
                example_text: "Label it".to_string(),
                example_images: Vec::new(),
            },
            skeleton: None,
            review: labello_domain::ReviewConfig::default(),
            prelabel_config_ids: Vec::new(),
            manual_box_guide_migration: None,
            enabled: true,
        };
        assert!(validate_enabled_task(&task).is_err());
        task.class_ids = vec![
            labello_domain::ClassId::from("one"),
            labello_domain::ClassId::from("two"),
        ];
        assert!(validate_enabled_task(&task).is_err());
        task.class_ids.truncate(1);
        assert!(validate_enabled_task(&task).is_ok());
        task.review.workflow = labello_domain::ReviewWorkflow::LegacyIndependentAgreement;
        assert!(validate_enabled_task(&task).is_err());
        task.enabled = false;
        assert!(validate_enabled_task(&task).is_err());
    }
}

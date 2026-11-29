use std::collections::BTreeSet;

use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::IntoResponse,
    routing::{get, post, put},
};
use labello_client::{
    CreateDatasetRequest, DatasetSummary, DatasetUser, ImageExplorerQuery, SessionInfo,
    SetDatasetRolesRequest, UpdateDatasetConfigRequest,
};
use labello_contract::AuthOptions;
use labello_domain::{
    Actor, DatasetId, DatasetMetadata, DatasetRole, DatasetRoleAssignment, ImageExplorerPage,
    PrelabelConfig, TaskDefinition, TaskStatus,
};
use tower::ServiceBuilder;
use tower_http::{
    cors::CorsLayer,
    request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer},
};

use crate::{
    ApiState,
    auth::{
        actor_from_headers, ensure_any_dataset_role, ensure_bootstrap_admin, ensure_dataset_role,
        has_dataset_role, session_token,
    },
    error::{ApiError, ApiResult},
};

mod contract;
mod deployment;
mod exports;
mod global;
mod imports;
mod ingest;
mod oauth_routes;
pub(crate) mod prelabels;
mod presence;
mod workflow;

fn documented_routes(api: &mut aide::openapi::OpenApi) -> Router<ApiState> {
    use aide::axum::{ApiRouter, routing::get_with};
    aide::generate::in_context(|ctx| {
        ctx.schema
            .subschema_for::<labello_contract::ErrorEnvelope>()
    });
    ApiRouter::new()
        .api_route(
            "/build-information",
            get_with(deployment::build_information, |op| {
                op.id("buildInformation")
                    .response_with::<200, Json<labello_contract::BuildIdentity>, _>(
                        |mut response| {
                            response.inner().headers.insert(
                                "Cache-Control".into(),
                                serde_json::from_value(serde_json::json!({
                                    "required": true,
                                    "schema": {"type": "string", "const": "no-store"}
                                }))
                                .expect("valid OpenAPI response header"),
                            );
                            response.description("Compiled build identity")
                        },
                    )
            }),
        )
        .api_route(
            "/auth/options",
            get_with(auth_options, |op| op.id("authOptions")),
        )
        .api_route(
            "/auth/github/callback",
            get_with(oauth_routes::github_callback, contract::callback),
        )
        .api_route(
            "/logout",
            aide::axum::routing::post_with(logout, contract::logout)
                .layer(DefaultBodyLimit::max(contract::LOGOUT_BODY_LIMIT)),
        )
        .api_route(
            "/datasets/{dataset_id}/exports/{job_id}/download",
            get_with(exports::download, contract::download)
                .head_with(exports::download, contract::download_head),
        )
        .finish_api_with(api, contract::shared_contract)
}

pub fn openapi_document() -> aide::openapi::OpenApi {
    let mut api = aide::openapi::OpenApi::default();
    api.info.title = "Labello bundled client".into();
    api.info.version = env!("CARGO_PKG_VERSION").into();
    let _router = documented_routes(&mut api);
    // Axum serves HEAD through GET unless a handler overrides it.
    for item in api
        .paths
        .iter_mut()
        .flat_map(|paths| paths.paths.values_mut())
    {
        let aide::openapi::ReferenceOr::Item(path) = item else {
            continue;
        };
        if path.head.is_none()
            && let Some(get) = &path.get
        {
            let mut head = get.clone();
            head.operation_id = head.operation_id.map(|id| format!("{id}Head"));
            path.head = Some(head);
        }
        if let Some(responses) = path.head.as_mut().and_then(|op| op.responses.as_mut()) {
            for response in responses
                .responses
                .values_mut()
                .chain(responses.default.iter_mut())
            {
                if let aide::openapi::ReferenceOr::Item(response) = response {
                    response.content.clear();
                }
            }
        }
    }
    api
}

pub fn router(state: ApiState) -> Router {
    let browser_origins = state.browser_origins().to_vec();
    let cors = if browser_origins.is_empty() {
        None
    } else {
        let origins = browser_origins
            .iter()
            .map(|origin| {
                HeaderValue::from_str(origin)
                    .expect("browser origins are validated when API state is configured")
            })
            .collect::<Vec<_>>();
        Some(
            CorsLayer::new()
                .allow_credentials(true)
                .allow_origin(origins)
                .allow_methods([
                    Method::GET,
                    Method::HEAD,
                    Method::POST,
                    Method::PUT,
                    Method::PATCH,
                    Method::DELETE,
                    Method::OPTIONS,
                ])
                .allow_headers([
                    header::CONTENT_TYPE,
                    header::IF_NONE_MATCH,
                    header::HeaderName::from_static(crate::csrf::HEADER),
                    header::HeaderName::from_static("idempotency-key"),
                    header::HeaderName::from_static("upload-offset"),
                    header::HeaderName::from_static("upload-length"),
                    header::HeaderName::from_static("digest"),
                ])
                .expose_headers([
                    header::HeaderName::from_static("x-image-width"),
                    header::HeaderName::from_static("x-image-height"),
                    header::HeaderName::from_static("x-original-width"),
                    header::HeaderName::from_static("x-original-height"),
                    header::HeaderName::from_static("x-preview-profile"),
                    header::HeaderName::from_static("x-request-id"),
                    header::ETAG,
                ]),
        )
    };
    let middleware = ServiceBuilder::new()
        .layer(axum::middleware::from_fn(
            crate::logging::normalize_request_id,
        ))
        .layer(SetRequestIdLayer::x_request_id(MakeRequestUuid))
        .layer(axum::middleware::from_fn(crate::logging::observe_response))
        .layer(PropagateRequestIdLayer::x_request_id())
        .option_layer(cors)
        .layer(axum::middleware::from_fn(contract::render_error));
    let chunk_limit = state
        .import_service()
        .map(|service| service.capabilities().limits.upload_chunk_bytes)
        .unwrap_or_else(|| labello_storage::ImportLimits::default().upload_chunk_bytes);
    mounted_routes(DefaultBodyLimit::max(chunk_limit))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            crate::csrf::enforce,
        ))
        .layer(DefaultBodyLimit::max(128 * 1024 * 1024))
        .with_state(state)
        .layer(middleware)
}

// Runtime state is bound after registration. The import layer controls only body size.
fn mounted_routes(chunk_limit: DefaultBodyLimit) -> Router<ApiState> {
    documented_routes(&mut Default::default())
        .route("/health", get(health))
        .route("/presence", get(presence::server_presence))
        .route("/deployment/readiness", get(deployment::readiness))
        .route("/me", get(me))
        .route("/auth/local-admin", post(local_admin_login))
        .route("/auth/github/login", get(oauth_routes::github_login))
        .merge(imports::routes(chunk_limit))
        .merge(exports::routes())
        .route("/datasets", get(list_datasets).post(create_dataset))
        .route("/datasets/{dataset_id}", get(get_dataset))
        .route("/datasets/{dataset_id}/users", get(list_dataset_users))
        .route("/datasets/{dataset_id}/roles", put(set_dataset_roles))
        .route(
            "/datasets/{dataset_id}/admin",
            get(get_admin_dataset).put(update_dataset_config),
        )
        .route(
            "/datasets/{dataset_id}/ingest",
            post(ingest::ingest_dataset),
        )
        .route(
            "/datasets/{dataset_id}/ingest-jobs",
            post(ingest::start_ingest_job),
        )
        .route(
            "/datasets/{dataset_id}/ingest-jobs/{job_id}",
            get(ingest::get_ingest_job),
        )
        .route(
            "/datasets/{dataset_id}/uploads",
            post(ingest::upload_images),
        )
        .route(
            "/datasets/{dataset_id}/snapshots",
            get(list_snapshots).post(create_snapshot),
        )
        .route(
            "/datasets/{dataset_id}/snapshots/{snapshot_id}/files/{*file_path}",
            get(download_snapshot_file),
        )
        .route(
            "/datasets/{dataset_id}/tasks",
            get(list_tasks).post(add_task),
        )
        .route(
            "/datasets/{dataset_id}/prelabels",
            get(list_prelabel_configs).post(add_prelabel_config),
        )
        .route(
            "/datasets/{dataset_id}/images/next",
            post(workflow::assign_next),
        )
        .route(
            "/datasets/{dataset_id}/work-items/claim",
            post(workflow::claim_workflow_item),
        )
        .route(
            "/datasets/{dataset_id}/work-items/availability",
            get(workflow::workflow_availability),
        )
        .route(
            "/datasets/{dataset_id}/work-items/history",
            get(workflow::workflow_history),
        )
        .route(
            "/datasets/{dataset_id}/work-items/reopen",
            post(workflow::reopen_workflow_item),
        )
        .route(
            "/datasets/{dataset_id}/work-items/leave",
            post(workflow::leave_workflow),
        )
        .route(
            "/datasets/{dataset_id}/work-items/display",
            post(workflow::display_workflow_item),
        )
        .route(
            "/datasets/{dataset_id}/work-items/draft",
            post(workflow::save_workflow_draft),
        )
        .route(
            "/datasets/{dataset_id}/assignments/availability",
            get(workflow::assignment_availability),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/assignments/revalidate",
            post(workflow::revalidate_assignment),
        )
        .route("/datasets/{dataset_id}/images", get(list_images))
        .route(
            "/datasets/{dataset_id}/images/{image_id}/return-to-review",
            post(return_to_review),
        )
        .route(
            "/datasets/{dataset_id}/assignments/release",
            post(workflow::release_assignment),
        )
        .route(
            "/datasets/{dataset_id}/assignments/complete",
            post(workflow::complete_assignment),
        )
        .route(
            "/datasets/{dataset_id}/assignments/reopen",
            post(workflow::reopen_assignment),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}",
            get(workflow::get_image_state),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/reasons",
            get(workflow::get_image_reasons),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/review-submitters",
            get(workflow::get_review_submitters),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/record",
            get(workflow::get_image_record),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/file",
            get(workflow::get_image_file),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/detail",
            get(workflow::get_original_detail),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/encoded-preview",
            get(workflow::get_encoded_preview),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/preview",
            get(workflow::get_image_preview),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/events",
            post(workflow::append_event),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/annotation-batch",
            post(workflow::apply_annotation_batch),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/migration/skeleton",
            post(workflow::save_migration_skeleton),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/migration/skeletons",
            post(workflow::add_migration_skeleton),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/migration/skeletons/edit",
            post(workflow::edit_migration_skeleton),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/migration/skeletons/delete",
            post(workflow::delete_migration_skeleton),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/migration/skeletons/reconcile",
            post(workflow::reconcile_migration_companion),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/migration/exclude",
            post(workflow::exclude_migration_target),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/migration/reopen",
            post(workflow::reopen_migration_target),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/migration/revisit",
            post(workflow::revisit_migration_target),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/migration/passes",
            post(workflow::start_migration_pass),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/migration/keep",
            post(workflow::keep_migration_target),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/migration/confirm",
            post(workflow::confirm_migration),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/migration/review",
            post(workflow::review_migration),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/admin/events",
            post(workflow::append_admin_repair_event),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/rebuild",
            post(workflow::rebuild_image),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/reviews",
            post(workflow::record_review),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/missing-object-rejections",
            post(workflow::reject_missing_objects),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/review-revisions",
            post(workflow::commit_review_revision),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/review-corrections",
            post(workflow::submit_review_corrections),
        )
        .route(
            "/datasets/{dataset_id}/images/{image_id}/corrections",
            post(workflow::record_correction),
        )
        .route(
            "/datasets/{dataset_id}/offline-bundle",
            get(workflow::offline_bundle),
        )
        .route(
            "/datasets/{dataset_id}/offline-sync",
            post(workflow::offline_sync),
        )
        .route("/datasets/{dataset_id}/stats", get(workflow::stats))
        .route(
            "/datasets/{dataset_id}/stats/me",
            get(workflow::current_user_activity),
        )
        .route("/stats", get(global::statistics))
        .route(
            "/keybindings",
            get(global::keybindings).put(global::save_keybindings),
        )
        .route("/keybindings/legacy", get(global::legacy_keybindings))
        .route(
            "/datasets/{dataset_id}/keybindings",
            get(workflow::get_keybindings).put(workflow::put_keybindings),
        )
        .route(
            "/datasets/{dataset_id}/prelabel-model-check",
            post(prelabels::inspect_model).layer(DefaultBodyLimit::max(4096)),
        )
        .route(
            "/datasets/{dataset_id}/prelabel-management",
            get(prelabels::admin_state).post(prelabels::admin_command),
        )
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
) -> ApiResult<impl IntoResponse> {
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
        Json(SessionInfo {
            can_create_datasets: state.is_bootstrap_admin(&account.user_id),
            prelabel_available: state.prelabel_available(),
            account,
            csrf_token: session.csrf,
        }),
    ))
}

async fn me(State(state): State<ApiState>, headers: HeaderMap) -> ApiResult<impl IntoResponse> {
    let cookie_token = session_token(&headers)
        .ok_or_else(|| ApiError::Unauthorized("login required".to_string()))?;
    let session = state
        .server_store
        .session(&cookie_token)?
        .ok_or_else(|| ApiError::Unauthorized("login required".to_string()))?;
    let account = session.account;
    tracing::info!(
        event = "auth.completed",
        auth_mode = "session",
        user_id = %account.user_id,
        "authentication completed"
    );
    Ok((
        [(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))],
        Json(SessionInfo {
            can_create_datasets: state.is_bootstrap_admin(&account.user_id),
            prelabel_available: state.prelabel_available(),
            account,
            csrf_token: session.csrf_token,
        }),
    ))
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
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
) -> ApiResult<Json<Vec<DatasetUser>>> {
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
    let mut metadata = repo.load_dataset_config().await?;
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
    repo.save_dataset(&metadata).await?;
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

async fn create_dataset(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(request): Json<CreateDatasetRequest>,
) -> ApiResult<Json<DatasetMetadata>> {
    let actor = actor_from_headers(&state, &headers)?;
    ensure_bootstrap_admin(&state, &actor, "create datasets")?;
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
    if let Some(source_id) = request.schema_source_dataset_id {
        let source = state.repo(&source_id)?.load_dataset_config().await?;
        ensure_dataset_role(&source, &actor, DatasetRole::DataAdmin)?;
        metadata.copy_annotation_schema_from(&source);
        validate_annotation_schema(&metadata.label_classes, &metadata.tasks)?;
    }
    repo.initialize(metadata.clone()).await?;
    tracing::info!(
        event = "dataset.created",
        dataset_id = %metadata.dataset_id,
        actor_user_id = %actor.user_id,
        "dataset created"
    );
    Ok(Json(metadata))
}

async fn list_datasets(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> ApiResult<Json<Vec<DatasetSummary>>> {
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
        summaries.push(DatasetSummary {
            dataset_id: metadata.dataset_id,
            name: metadata.name,
            roles,
            total_images,
        });
    }
    Ok(Json(summaries))
}

async fn get_dataset(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
) -> ApiResult<Json<DatasetMetadata>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_any_dataset_role(&metadata, &actor)?;
    Ok(Json(sanitize_dataset(metadata, &actor)))
}

async fn get_admin_dataset(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
) -> ApiResult<Json<DatasetMetadata>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    Ok(Json(config_response(metadata)))
}

async fn update_dataset_config(
    State(state): State<ApiState>,
    Path(dataset_id): Path<DatasetId>,
    headers: HeaderMap,
    Json(request): Json<UpdateDatasetConfigRequest>,
) -> ApiResult<Json<DatasetMetadata>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    ensure_dataset_role(
        &repo.load_dataset_config().await?,
        &actor,
        DatasetRole::DataAdmin,
    )?;
    let _prelabel_guard = state.lock_prelabel_configuration(&dataset_id).await?;
    let mut metadata = repo.load_dataset_config().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    validate_config_update(&metadata, &request, &actor)?;
    for root in &request.image_roots {
        repo.safe_relative_root(root)?;
    }
    metadata.name = request.name;
    metadata.image_roots = normalize_roots(request.image_roots);
    metadata.label_classes = request.label_classes;
    metadata.tasks = request.tasks;
    metadata.role_assignments = request.role_assignments;
    metadata.imbalance = request.imbalance;
    metadata.preload_queue_size = request.preload_queue_size;
    metadata.workflow_queue = request.workflow_queue;
    metadata.bounding_box_visibility = request.bounding_box_visibility;
    metadata.prelabel_configs = request.prelabel_configs;
    metadata.updated_at = labello_domain::now();
    repo.save_dataset(&metadata).await?;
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
    Ok(Json(config_response(metadata)))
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
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&dataset_id)?;
    let metadata = repo.load_dataset_config().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    let bytes = repo.snapshot_file(&snapshot_id, &file_path).await?;
    let media_type = mime_guess::from_path(&file_path).first_or_octet_stream();
    let file_name = file_path.rsplit('/').next().unwrap_or("snapshot-file");
    let disposition = format!("attachment; filename=\"{}\"", file_name.replace('"', ""));
    Ok((
        [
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
        Body::from(bytes),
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
    let mut metadata = repo.load_dataset_config().await?;
    ensure_dataset_role(&metadata, &actor, DatasetRole::DataAdmin)?;
    validate_enabled_task(&task)?;
    validate_prelabel_selection(&task, None)?;
    for class_id in &task.class_ids {
        if !metadata
            .label_classes
            .iter()
            .any(|class| &class.class_id == class_id)
        {
            return Err(ApiError::BadRequest(format!(
                "task {} references unknown class {class_id}",
                task.task_id
            )));
        }
    }
    metadata
        .tasks
        .retain(|existing| existing.task_id != task.task_id);
    metadata.tasks.push(task.clone());
    metadata.updated_at = labello_domain::now();
    repo.save_dataset(&metadata).await?;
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
    let mut metadata = repo.load_dataset_config().await?;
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
    repo.save_dataset(&metadata).await?;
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

fn config_response(mut metadata: DatasetMetadata) -> DatasetMetadata {
    metadata.images.clear();
    metadata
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
) -> ApiResult<()> {
    request
        .bounding_box_visibility
        .validate()
        .map_err(|error| ApiError::BadRequest(error.to_string()))?;
    labello_domain::validate_preload_queue_size(request.preload_queue_size)
        .map_err(|error| ApiError::BadRequest(error.to_string()))?;
    request
        .workflow_queue
        .validate()
        .map_err(|error| ApiError::BadRequest(error.to_string()))?;
    if request.name.trim().is_empty() {
        return Err(ApiError::BadRequest(
            "dataset name cannot be empty".to_string(),
        ));
    }
    if request
        .image_roots
        .iter()
        .all(|root| root.trim().is_empty())
    {
        return Err(ApiError::BadRequest(
            "at least one image root is required".to_string(),
        ));
    }
    validate_annotation_schema(&request.label_classes, &request.tasks)?;
    for task in &request.tasks {
        validate_prelabel_selection(task, metadata.task(&task.task_id))?;
    }
    let mut prelabel_ids = BTreeSet::new();
    for config in &request.prelabel_configs {
        if !prelabel_ids.insert(&config.config_id) {
            return Err(ApiError::BadRequest(
                "duplicate prelabel configuration".into(),
            ));
        }
        // Historical scaffold configurations remain readable until explicitly edited.
        if !metadata.prelabel_configs.contains(config) {
            config
                .validate()
                .map_err(|error| ApiError::BadRequest(error.to_string()))?;
        }
        if config.yolo.as_ref().is_some_and(|spec| {
            spec.mapped_classes().any(|id| {
                !request
                    .label_classes
                    .iter()
                    .any(|class| &class.class_id == id)
            })
        }) {
            return Err(ApiError::BadRequest(
                "model mapping references an unknown class".into(),
            ));
        }
    }

    let mut role_users = BTreeSet::new();
    for assignment in &request.role_assignments {
        if assignment.roles.contains(&DatasetRole::LegacyAdjudicator) {
            return Err(ApiError::BadRequest("unsupported dataset role".into()));
        }
        assignment.user_id.validate_path_segment()?;
        if assignment.dataset_id != metadata.dataset_id {
            return Err(ApiError::BadRequest(format!(
                "role assignment for {} belongs to a different dataset",
                assignment.user_id
            )));
        }
        if assignment.roles.is_empty() {
            return Err(ApiError::BadRequest(format!(
                "role assignment for {} must contain at least one role",
                assignment.user_id
            )));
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
        return Err(ApiError::BadRequest(
            "at least one data_admin role assignment is required".to_string(),
        ));
    }
    let actor_still_admin = request.role_assignments.iter().any(|assignment| {
        assignment.dataset_id == metadata.dataset_id
            && assignment.user_id == actor.user_id
            && assignment.roles.contains(&DatasetRole::DataAdmin)
    });
    if !actor_still_admin {
        return Err(ApiError::BadRequest(
            "cannot remove your own data_admin role through the API".to_string(),
        ));
    }
    Ok(())
}

fn validate_annotation_schema(
    classes: &[labello_domain::LabelClass],
    tasks: &[TaskDefinition],
) -> ApiResult<()> {
    let class_ids: BTreeSet<_> = classes.iter().map(|class| class.class_id.clone()).collect();
    if class_ids.len() != classes.len() {
        return Err(ApiError::BadRequest("duplicate class ids".to_string()));
    }
    let task_ids: BTreeSet<_> = tasks.iter().map(|task| task.task_id.clone()).collect();
    if task_ids.len() != tasks.len() {
        return Err(ApiError::BadRequest("duplicate task ids".to_string()));
    }
    for task in tasks {
        validate_enabled_task(task)?;
        for class_id in &task.class_ids {
            if !class_ids.contains(class_id) {
                return Err(ApiError::BadRequest(format!(
                    "task {} references unknown class {class_id}",
                    task.task_id
                )));
            }
        }
    }
    for class in classes {
        class.class_id.validate_path_segment()?;
    }
    for task in tasks {
        task.task_id.validate_path_segment()?;
        if let Some(migration) = &task.manual_box_guide_migration {
            let guide = tasks
                .iter()
                .find(|guide| guide.task_id == migration.guide_task_id)
                .ok_or_else(|| ApiError::BadRequest("unknown migration guide workflow".into()))?;
            task.validate_manual_migration(guide)
                .map_err(|_| ApiError::BadRequest("invalid migration guide workflow".into()))?;
        }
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

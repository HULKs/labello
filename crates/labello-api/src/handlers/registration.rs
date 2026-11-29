//! The application route table. Runtime configuration supplies request middleware and body limits.
#![allow(clippy::disallowed_methods)] // Sole production owner of Axum and aide registration.
use super::*;
use axum::routing::{get, post, put};
use tower::ServiceBuilder;
use tower_http::request_id::{MakeRequestUuid, PropagateRequestIdLayer, SetRequestIdLayer};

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

// A legacy declaration registers exactly the methods checked against the allow-list.
macro_rules! legacy_routes {
    ($($path:literal => $first:ident($handler:path) $(.$method:ident($next:path))* $(, $limit:expr)?;)+) => {{
        let router = Router::new();
        $(
            for method in [stringify!($first), $(stringify!($method)),*] {
                assert!(contract::is_legacy(&method.to_ascii_uppercase(), $path),
                    "missing legacy entry for {method} {}", $path);
                if method == "get" {
                    assert!(contract::is_legacy("HEAD", $path));
                }
            }
            let router = router.route($path, $first($handler) $(.$method($next))* $(.layer($limit))?);
        )+
        router
    }};
}

pub(super) fn mounted_routes(
    policy: PolicyLayer,
    cors: Option<CorsLayer>,
    chunk_limit: DefaultBodyLimit,
) -> Router<ApiState> {
    let legacy = legacy_routes! {
        "/health" => get(health);
        "/presence" => get(presence::server_presence);
        "/deployment/readiness" => get(deployment::readiness);
        "/me" => get(me);
        "/auth/local-admin" => post(local_admin_login);
        "/auth/github/login" => get(oauth_routes::github_login);
        "/datasets" => get(list_datasets).post(create_dataset);
        "/datasets/{dataset_id}" => get(get_dataset);
        "/datasets/{dataset_id}/users" => get(list_dataset_users);
        "/datasets/{dataset_id}/roles" => put(set_dataset_roles);
        "/datasets/{dataset_id}/admin" => get(get_admin_dataset).put(update_dataset_config);
        "/datasets/{dataset_id}/ingest" => post(ingest::ingest_dataset);
        "/datasets/{dataset_id}/ingest-jobs" => post(ingest::start_ingest_job);
        "/datasets/{dataset_id}/ingest-jobs/{job_id}" => get(ingest::get_ingest_job);
        "/datasets/{dataset_id}/uploads" => post(ingest::upload_images);
        "/datasets/{dataset_id}/snapshots" => get(list_snapshots).post(create_snapshot);
        "/datasets/{dataset_id}/snapshots/{snapshot_id}/files/{*file_path}" => get(download_snapshot_file);
        "/datasets/{dataset_id}/tasks" => get(list_tasks).post(add_task);
        "/datasets/{dataset_id}/prelabels" => get(list_prelabel_configs).post(add_prelabel_config);
        "/datasets/{dataset_id}/images/next" => post(workflow::assign_next);
        "/datasets/{dataset_id}/work-items/claim" => post(workflow::claim_workflow_item);
        "/datasets/{dataset_id}/work-items/availability" => get(workflow::workflow_availability);
        "/datasets/{dataset_id}/work-items/history" => get(workflow::workflow_history);
        "/datasets/{dataset_id}/work-items/reopen" => post(workflow::reopen_workflow_item);
        "/datasets/{dataset_id}/work-items/leave" => post(workflow::leave_workflow);
        "/datasets/{dataset_id}/work-items/display" => post(workflow::display_workflow_item);
        "/datasets/{dataset_id}/work-items/draft" => post(workflow::save_workflow_draft);
        "/datasets/{dataset_id}/assignments/availability" => get(workflow::assignment_availability);
        "/datasets/{dataset_id}/images/{image_id}/assignments/revalidate" => post(workflow::revalidate_assignment);
        "/datasets/{dataset_id}/images" => get(list_images);
        "/datasets/{dataset_id}/images/{image_id}/return-to-review" => post(return_to_review);
        "/datasets/{dataset_id}/assignments/release" => post(workflow::release_assignment);
        "/datasets/{dataset_id}/assignments/complete" => post(workflow::complete_assignment);
        "/datasets/{dataset_id}/assignments/reopen" => post(workflow::reopen_assignment);
        "/datasets/{dataset_id}/images/{image_id}" => get(workflow::get_image_state);
        "/datasets/{dataset_id}/images/{image_id}/reasons" => get(workflow::get_image_reasons);
        "/datasets/{dataset_id}/images/{image_id}/review-submitters" => get(workflow::get_review_submitters);
        "/datasets/{dataset_id}/images/{image_id}/record" => get(workflow::get_image_record);
        "/datasets/{dataset_id}/images/{image_id}/file" => get(workflow::get_image_file);
        "/datasets/{dataset_id}/images/{image_id}/detail" => get(workflow::get_original_detail);
        "/datasets/{dataset_id}/images/{image_id}/encoded-preview" => get(workflow::get_encoded_preview);
        "/datasets/{dataset_id}/images/{image_id}/preview" => get(workflow::get_image_preview);
        "/datasets/{dataset_id}/images/{image_id}/events" => post(workflow::append_event);
        "/datasets/{dataset_id}/images/{image_id}/annotation-batch" => post(workflow::apply_annotation_batch);
        "/datasets/{dataset_id}/images/{image_id}/migration/skeleton" => post(workflow::save_migration_skeleton);
        "/datasets/{dataset_id}/images/{image_id}/migration/skeletons" => post(workflow::add_migration_skeleton);
        "/datasets/{dataset_id}/images/{image_id}/migration/skeletons/edit" => post(workflow::edit_migration_skeleton);
        "/datasets/{dataset_id}/images/{image_id}/migration/skeletons/delete" => post(workflow::delete_migration_skeleton);
        "/datasets/{dataset_id}/images/{image_id}/migration/skeletons/reconcile" => post(workflow::reconcile_migration_companion);
        "/datasets/{dataset_id}/images/{image_id}/migration/exclude" => post(workflow::exclude_migration_target);
        "/datasets/{dataset_id}/images/{image_id}/migration/reopen" => post(workflow::reopen_migration_target);
        "/datasets/{dataset_id}/images/{image_id}/migration/revisit" => post(workflow::revisit_migration_target);
        "/datasets/{dataset_id}/images/{image_id}/migration/passes" => post(workflow::start_migration_pass);
        "/datasets/{dataset_id}/images/{image_id}/migration/keep" => post(workflow::keep_migration_target);
        "/datasets/{dataset_id}/images/{image_id}/migration/confirm" => post(workflow::confirm_migration);
        "/datasets/{dataset_id}/images/{image_id}/migration/review" => post(workflow::review_migration);
        "/datasets/{dataset_id}/images/{image_id}/admin/events" => post(workflow::append_admin_repair_event);
        "/datasets/{dataset_id}/images/{image_id}/rebuild" => post(workflow::rebuild_image);
        "/datasets/{dataset_id}/images/{image_id}/reviews" => post(workflow::record_review);
        "/datasets/{dataset_id}/images/{image_id}/missing-object-rejections" => post(workflow::reject_missing_objects);
        "/datasets/{dataset_id}/images/{image_id}/review-revisions" => post(workflow::commit_review_revision);
        "/datasets/{dataset_id}/images/{image_id}/review-corrections" => post(workflow::submit_review_corrections);
        "/datasets/{dataset_id}/images/{image_id}/corrections" => post(workflow::record_correction);
        "/datasets/{dataset_id}/offline-bundle" => get(workflow::offline_bundle);
        "/datasets/{dataset_id}/offline-sync" => post(workflow::offline_sync);
        "/datasets/{dataset_id}/stats" => get(workflow::stats);
        "/datasets/{dataset_id}/stats/me" => get(workflow::current_user_activity);
        "/stats" => get(global::statistics);
        "/keybindings" => get(global::keybindings).put(global::save_keybindings);
        "/keybindings/legacy" => get(global::legacy_keybindings);
        "/datasets/{dataset_id}/keybindings" => get(workflow::get_keybindings).put(workflow::put_keybindings);
        "/datasets/{dataset_id}/prelabel-model-check" => post(prelabels::inspect_model),
            DefaultBodyLimit::max(4096);
        "/datasets/{dataset_id}/prelabel-management" => get(prelabels::admin_state).post(prelabels::admin_command);
    };
    documented_routes(&mut Default::default())
        .merge(legacy)
        .merge(imports_routes(chunk_limit))
        .merge(exports_routes())
        // Installing the method fallback after the route layer leaves CSRF on every
        // handler and keeps unsupported methods out of application middleware.
        .route_layer(policy)
        .method_not_allowed_fallback(move |request| unsupported_method(cors.clone(), request))
        .fallback(|| async { StatusCode::NOT_FOUND })
        .layer(DefaultBodyLimit::max(128 * 1024 * 1024))
        .layer(
            ServiceBuilder::new()
                .layer(axum::middleware::from_fn(
                    crate::logging::normalize_request_id,
                ))
                .layer(SetRequestIdLayer::x_request_id(MakeRequestUuid))
                .layer(axum::middleware::from_fn(crate::logging::observe_response))
                .layer(PropagateRequestIdLayer::x_request_id())
                .layer(axum::middleware::from_fn(contract::render_error)),
        )
}

async fn unsupported_method(
    cors: Option<CorsLayer>,
    request: axum::extract::Request,
) -> axum::response::Response {
    use tower::{Layer, ServiceExt};
    let requested_method = request
        .headers()
        .get(header::ACCESS_CONTROL_REQUEST_METHOD)
        .and_then(|value| value.to_str().ok());
    if request.method() == Method::OPTIONS
        && let Some(cors) = cors
        && requested_method.is_some_and(|method| contract::is_registered(method, &request))
    {
        // CorsLayer supplies the preflight headers. Its inner service has no route handler.
        let fallback = tower::service_fn(|_| async {
            Ok::<_, std::convert::Infallible>(StatusCode::METHOD_NOT_ALLOWED.into_response())
        });
        return cors
            .layer(fallback)
            .oneshot(request)
            .await
            .unwrap()
            .into_response();
    }
    StatusCode::METHOD_NOT_ALLOWED.into_response()
}

fn imports_routes(chunk_limit: DefaultBodyLimit) -> Router<ApiState> {
    let control = legacy_routes! {
        "/import-capabilities" => get(imports::capabilities);
        "/import-roots/{root_id}/browse" => post(imports::browse_import_root);
        "/imports" => get(imports::list_imports).post(imports::create_import);
        "/imports/{import_id}" => get(imports::get_import);
        "/imports/{import_id}/source/browse" => post(imports::browse_import_source);
        "/imports/{import_id}/yolo-descriptor/inspect" => post(imports::inspect_yolo_descriptor);
        "/imports/{import_id}/seal" => post(imports::seal_import);
        "/imports/{import_id}/preflight" => post(imports::preflight_import);
        "/imports/{import_id}/plan" => get(imports::get_import_plan).put(imports::update_import_plan);
        "/imports/{import_id}/diagnostics" => get(imports::import_diagnostics);
        "/imports/{import_id}/commit" => post(imports::commit_import);
        "/imports/{import_id}/cancel" => post(imports::cancel_import);
    }
        .layer(DefaultBodyLimit::max(imports::MAX_JSON_BODY));
    let registration = legacy_routes! {
        "/imports/{import_id}/files/register" => post(imports::register_files);
    }
    .layer(DefaultBodyLimit::max(imports::MAX_REGISTRATION_BODY));
    let chunks = legacy_routes! {
        "/imports/{import_id}/files/{file_id}/chunks" => post(imports::upload_chunk);
    }
    .layer(chunk_limit);
    control.merge(registration).merge(chunks)
}

fn exports_routes() -> Router<ApiState> {
    legacy_routes! {
        "/datasets/{dataset_id}/exports/capabilities" => get(exports::capabilities);
        "/datasets/{dataset_id}/exports" => get(exports::list).post(exports::preflight);
        "/datasets/{dataset_id}/exports/{job_id}" => get(exports::status);
        "/datasets/{dataset_id}/exports/{job_id}/start" => post(exports::start);
        "/datasets/{dataset_id}/exports/{job_id}/cancel" => post(exports::cancel);
    }
    .layer(DefaultBodyLimit::max(1024 * 1024))
}

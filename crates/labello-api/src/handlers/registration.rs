//! The application route table. Runtime configuration supplies request middleware and body limits.
#![allow(clippy::disallowed_methods)] // Sole production owner of Axum and aide registration.
use super::*;
use axum::{Router, extract::DefaultBodyLimit, http::Method};
use tower_http::cors::CorsLayer;
#[cfg(test)]
pub(crate) mod fixtures;
use axum::routing::{get, post, put};
use tracing::Instrument;

fn documented_routes(
    api: &mut aide::openapi::OpenApi,
    chunk_limit: DefaultBodyLimit,
) -> Router<ApiState> {
    use aide::axum::{
        ApiRouter,
        routing::{get_with, post_with},
    };
    aide::generate::in_context(|ctx| {
        ctx.schema.subschema_for::<labello_contract::SessionEvent>();
        ctx.schema
            .subschema_for::<labello_contract::ErrorEnvelope>()
    });
    use labello_domain::reads::{CurrentUserActivity, RankedPage, StatisticsRead};
    ApiRouter::new()
        .api_route(
            "/datasets/{dataset_id}/inspect/{image_id}/return",
            post_with(inspection::return_work, |op| {
                contract::work_command(op).id("returnInspectionWork")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/inspect/{image_id}/timeline",
            get_with(inspection::timeline, |op| {
                op.security_requirement("session").id("inspectionTimeline")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/progress/images",
            get_with(inspection::progress_images, |op| {
                op.security_requirement("session")
                    .id("datasetProgressImages")
                    .response::<409, Json<labello_contract::ErrorEnvelope>>()
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/inspect/{image_id}/annotations",
            get_with(inspection::annotations, |op| {
                op.security_requirement("session")
                    .id("inspectionAnnotations")
                    .response::<409, Json<labello_contract::ErrorEnvelope>>()
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/inspect/{image_id}/metadata",
            get_with(inspection::detail, |op| {
                op.security_requirement("session").id("inspectionMetadata")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/inspect",
            get_with(inspection::list, |op| {
                op.security_requirement("session")
                    .id("inspectDataset")
                    .response::<409, Json<labello_contract::ErrorEnvelope>>()
            }),
        )
        .api_route(
            "/jobs/import/capabilities",
            get_with(imports::source_capabilities, |op| {
                op.security_requirement("session")
                    .id("importSourceCapabilities")
            }),
        )
        .api_route(
            "/import-roots/{root_id}/browse",
            post_with(imports::browse_import_root, |op| {
                contract::work_command(op).id("browseImportRoot")
            })
            .layer(DefaultBodyLimit::max(imports::MAX_JSON_BODY)),
        )
        .api_route(
            "/imports/{import_id}/source/browse",
            post_with(imports::browse_import_source, |op| {
                contract::work_command(op).id("browseImportSource")
            })
            .layer(DefaultBodyLimit::max(imports::MAX_JSON_BODY)),
        )
        .api_route(
            "/datasets/{dataset_id}/images/{image_id}/review-submitters",
            get_with(workflow::get_review_submitters, |op| {
                op.security_requirement("session")
                    .id("imageReviewSubmitters")
            }),
        )
        .api_route(
            "/imports/{import_id}/diagnostics",
            get_with(imports::import_diagnostics, |op| {
                op.security_requirement("session")
                    .id("importDiagnosticExamples")
            }),
        )
        .layer(axum::middleware::map_response(inspection::private_response))
        .api_route(
            "/presence",
            get_with(presence::server_presence, |op| {
                op.id("serverPresence")
                    .security_requirement("session")
                    .response::<200, Json<labello_client::ServerPresence>>()
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/tasks/{task_id}/tutorial-images/{index}",
            get_with(tutorial::image, contract::tutorial_image),
        )
        .api_route(
            "/statistics/summary",
            get_with(statistics::summary, |op| {
                statistics::operation::<StatisticsRead<statistics::SummaryRead>>(
                    op,
                    "statisticsSummary",
                )
            }),
        )
        .api_route(
            "/statistics/rankings",
            get_with(statistics::rankings, |op| {
                statistics::operation::<StatisticsRead<Option<RankedPage>>>(
                    op,
                    "statisticsRankings",
                )
            }),
        )
        .api_route(
            "/statistics/chart",
            get_with(statistics::chart, |op| {
                statistics::operation::<StatisticsRead<labello_domain::reads::StatisticsChart>>(
                    op,
                    "statisticsChart",
                )
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/stats/me",
            get_with(workflow::current_user_activity, |op| {
                statistics::operation::<CurrentUserActivity>(op, "workspaceStatisticsHeader")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/exports/dry-run",
            post_with(exports::dry_run, |op| {
                contract::work_command(op).id("previewExport")
            }),
        )
        .api_route(
            "/jobs/export",
            post_with(exports::submit, |op| {
                contract::work_command(op).id("createExport")
            }),
        )
        .api_route(
            "/jobs/snapshot",
            post_with(snapshots::submit, |op| {
                contract::work_command(op).id("createSnapshot")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/snapshots/catalog",
            get_with(snapshots::catalog, |op| {
                op.id("snapshotCatalog").security_requirement("session")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/snapshots/{snapshot_id}/files/{*file_path}",
            get_with(snapshots::member, |op| {
                contract::snapshot_download(op, "snapshotMember", "*/*")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/snapshots/{snapshot_id}/manifest",
            get_with(snapshots::manifest, |op| {
                contract::snapshot_download(op, "snapshotManifest", "application/json")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/snapshots/{snapshot_id}/archive",
            get_with(snapshots::archive, |op| {
                contract::snapshot_download(op, "snapshotArchive", "application/x-tar")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/exports/{job_id}/diagnostics",
            get_with(exports::diagnostics, |op| {
                op.id("exportDiagnostics").security_requirement("session")
            }),
        )
        .api_route(
            "/jobs/import",
            post_with(imports::start_job, |op| {
                contract::import_idempotency(op).id("startImport")
            }),
        )
        .api_route(
            "/jobs/import/{id}/detection",
            get_with(imports::detection, |op| {
                op.security_requirement("session").id("detectImport")
            }),
        )
        .api_route(
            "/jobs/import/{id}/files/resume",
            post_with(imports::resume_files, |op| {
                contract::work_command(op).id("resumeImportFiles")
            }),
        )
        .api_route(
            "/jobs/import/{id}/files/register",
            post_with(imports::register_batch, |op| {
                contract::import_idempotency(op).id("registerImportBatch")
            }),
        )
        .api_route(
            "/jobs/import/{id}/files/{file_id}/chunks",
            post_with(imports::chunk, contract::import_chunk).layer(chunk_limit),
        )
        .api_route(
            "/jobs/import/{id}/dry-run",
            post_with(imports::dry_run, |op| {
                contract::work_command(op).id("dryRunImport")
            }),
        )
        .api_route(
            "/jobs/import/{id}/draft",
            get_with(imports::draft, |op| {
                op.security_requirement("session")
                    .id("importDraft")
                    .response::<404, Json<labello_contract::ErrorEnvelope>>()
                    .response::<409, Json<labello_contract::ErrorEnvelope>>()
            }),
        )
        .api_route(
            "/jobs/import/{id}/commit",
            post_with(imports::publish, |op| {
                contract::work_command(op).id("publishImportRevision")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/progress",
            get_with(dataset_progress, |op| {
                op.id("datasetProgress").security_requirement("session")
            }),
        )
        .api_route("/events", get_with(events::events, contract::events))
        .api_route(
            "/jobs",
            get_with(jobs::list, |op| {
                op.id("listJobs").security_requirement("session")
            }),
        )
        .api_route(
            "/jobs/conversion/dry-run",
            post_with(jobs::preview_conversion, |op| {
                contract::work_command(op).id("previewConversion")
            }),
        )
        .api_route(
            "/jobs/conversion",
            post_with(jobs::start_conversion, |op| {
                contract::work_command(op).id("startConversion")
            }),
        )
        .api_route(
            "/jobs/ingest",
            post_with(jobs::start, |op| {
                contract::work_command(op).id("startIngest")
            }),
        )
        .api_route(
            "/jobs/{id}",
            get_with(jobs::get, |op| {
                op.id("getJob").security_requirement("session")
            }),
        )
        .api_route(
            "/jobs/{id}/diagnostics",
            get_with(jobs::diagnostics, |op| {
                op.id("jobDiagnostics").security_requirement("session")
            }),
        )
        .api_route(
            "/jobs/{id}/cancel",
            post_with(jobs::cancel, |op| {
                contract::work_command(op).id("cancelJob")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/predictions",
            get_with(prelabels::predictions, |op| {
                op.id("listPredictions").security_requirement("session")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/predictions/dry-run",
            post_with(prelabels::dry_run, |op| {
                contract::work_command(op).id("predictionDryRun")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/predictions/scope/preview",
            post_with(prelabels::scope_preview, |op| {
                contract::work_command(op).id("previewPredictionScope")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/predictions/scope",
            post_with(prelabels::change_scope, |op| {
                contract::work_command(op)
                    .id("changePredictionScope")
                    .response::<204, ()>()
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/predictions/generate",
            post_with(prelabels::generate, |op| {
                contract::work_command(op).id("generatePredictions")
            }),
        )
        .api_route(
            "/capabilities",
            get_with(capabilities::manifest, |op| op.id("kindCapabilities")),
        )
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
            "/datasets/{dataset_id}/configuration",
            get_with(admin_config::get, |op| {
                op.id("getConfiguration").security_requirement("session")
            })
            .put_with(admin_config::save, |op| {
                contract::csrf_header(op)
                    .id("saveConfiguration")
                    .security_requirement("session")
                    .response::<409, Json<labello_contract::ErrorEnvelope>>()
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/configuration/templates/{task_id}",
            get_with(admin_template::get, |op| {
                op.id("getPoseTemplate").security_requirement("session")
            })
            .put_with(admin_template::save, |op| {
                contract::csrf_header(op)
                    .id("savePoseTemplate")
                    .security_requirement("session")
                    .response::<409, Json<labello_contract::ErrorEnvelope>>()
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/schema-preview",
            get_with(admin_config::preview, |op| {
                op.id("previewSchema").security_requirement("session")
            }),
        )
        .api_route(
            "/dataset-schema-copies",
            aide::axum::routing::post_with(admin_config::copy, |op| {
                contract::csrf_header(op)
                    .id("copySchema")
                    .security_requirement("session")
                    .response::<409, Json<labello_contract::ErrorEnvelope>>()
            }),
        )
        .api_route(
            "/auth/options",
            get_with(auth_options, |op| op.id("authOptions")),
        )
        .api_route("/me", get_with(me, contract::session))
        .api_route(
            "/auth/local-admin",
            post_with(local_admin_login, contract::local_admin_login),
        )
        .api_route(
            "/datasets",
            get_with(list_datasets, |op| {
                op.id("listDatasets").security_requirement("session")
            })
            .post_with(create_dataset, |op| {
                contract::work_command(op)
                    .id("createDataset")
                    .response::<200, Json<CreatedDataset>>()
            }),
        )
        .api_route(
            "/auth/github/callback",
            get_with(oauth_routes::github_callback, contract::callback),
        )
        .api_route(
            "/workspaces",
            post_with(workspace::open, |op| {
                contract::work_command(op).id("openWorkspace")
            }),
        )
        .api_route(
            "/work/queue-choices",
            post_with(workspace::queue_choices, |op| {
                contract::work_command(op).id("workspaceQueueChoices")
            }),
        )
        .api_route(
            "/work/review-previous",
            post_with(workspace::previous_review, |op| {
                contract::work_command(op).id("previousReview")
            }),
        )
        .api_route(
            "/work/acquire",
            post_with(workspace::acquire, |op| {
                contract::work_command(op).id("acquireWorkspaceItem")
            }),
        )
        .api_route(
            "/work/display",
            post_with(workspace::display, |op| {
                contract::work_command(op).id("displayWorkspaceItem")
            }),
        )
        .api_route(
            "/work/takeover",
            post_with(workspace::takeover, |op| {
                contract::work_command(op).id("takeoverWorkspaceItem")
            }),
        )
        .api_route(
            "/work/release",
            post_with(workspace::release, |op| {
                contract::work_command(op).id("releaseWorkspaceItem")
            }),
        )
        .api_route(
            "/work/skip",
            post_with(workspace::release, |op| {
                contract::work_command(op).id("skipWorkspaceItem")
            }),
        )
        .api_route(
            "/work/command",
            post_with(workspace::command, |op| {
                contract::work_command(op).id("annotationCommand")
            }),
        )
        .api_route(
            "/work/confirm",
            post_with(workspace::confirm, |op| {
                contract::work_command(op).id("confirmWorkspaceItem")
            }),
        )
        .api_route(
            "/work/leave",
            post_with(workspace::leave, |op| {
                contract::work_command(op).id("leaveWorkspaceItem")
            }),
        )
        .api_route(
            "/work/box-objects/acquire",
            post_with(box_objects::acquire, |op| {
                contract::work_command(op).id("acquireBoxObject")
            }),
        )
        .api_route(
            "/work/box-objects/display",
            post_with(box_objects::display, |op| {
                contract::work_command(op).id("displayBoxObject")
            }),
        )
        .api_route(
            "/work/box-objects/confirm",
            post_with(box_objects::confirm, |op| {
                contract::work_command(op).id("confirmBoxObject")
            }),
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
        .api_route(
            "/datasets/{dataset_id}",
            get_with(get_dataset, |op| {
                op.security_requirement("session").id("getDataset")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/users",
            get_with(list_dataset_users, |op| {
                op.security_requirement("session").id("listDatasetUsers")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/images/{image_id}/reasons",
            get_with(workflow::get_image_reasons, |op| {
                op.security_requirement("session").id("imageReasons")
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/prelabel-model-check",
            post_with(prelabels::inspect_model, |op| {
                contract::csrf_header(op)
                    .security_requirement("session")
                    .id("inspectModel")
            })
            .layer(DefaultBodyLimit::max(4096)),
        )
        .api_route(
            "/datasets/{dataset_id}/uploads",
            post_with(ingest::upload_images, |op| {
                contract::upload_images(op).id("uploadDatasetImages")
            }),
        )
        .api_route(
            "/keybindings",
            get_with(global::keybindings, |op| {
                op.security_requirement("session")
                    .id("getKeybindings")
                    .response::<200, Json<BindingRead>>()
            })
            .put_with(global::save_keybindings, |op| {
                contract::csrf_header(op)
                    .security_requirement("session")
                    .id("saveKeybindings")
            }),
        )
        .api_route(
            "/keybindings/legacy",
            get_with(global::legacy_keybindings, |op| {
                op.security_requirement("session")
                    .id("legacyKeybindings")
                    .response::<200, Json<Vec<labello_client::LegacyKeybindings>>>()
            }),
        )
        .api_route(
            "/datasets/{dataset_id}/keybindings",
            get_with(workflow::get_keybindings, |op| {
                op.security_requirement("session").id("datasetKeybindings")
            })
            .put_with(workflow::put_keybindings, |op| {
                contract::csrf_header(op)
                    .security_requirement("session")
                    .id("saveDatasetKeybindings")
            }),
        )
        .finish_api_with(api, contract::shared_contract)
}

pub fn openapi_document() -> aide::openapi::OpenApi {
    let mut api = aide::openapi::OpenApi::default();
    api.info.title = "Labello bundled client".into();
    api.info.version = env!("CARGO_PKG_VERSION").into();
    let _router = documented_routes(&mut api, DefaultBodyLimit::disable());
    // OpenAPI template variables use the extractor name, without Axum's catch-all marker.
    if let Some(paths) = &mut api.paths {
        paths.paths = std::mem::take(&mut paths.paths)
            .into_iter()
            .map(|(path, item)| (path.replace("{*", "{"), item))
            .collect();
    }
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

fn mounted_routes(
    policy: PolicyLayer,
    cors: Option<CorsLayer>,
    chunk_limit: DefaultBodyLimit,
) -> Router<ApiState> {
    let legacy = legacy_routes! {
        "/health" => get(health);

        "/deployment/readiness" => get(deployment::readiness);
        "/auth/github/login" => get(oauth_routes::github_login);

        "/datasets/{dataset_id}/roles" => put(set_dataset_roles);
        "/datasets/{dataset_id}/admin" => get(get_admin_dataset).put(update_dataset_config);
        "/datasets/{dataset_id}/ingest" => post(ingest::ingest_dataset);
        "/datasets/{dataset_id}/ingest-jobs" => post(ingest::start_ingest_job);
        "/datasets/{dataset_id}/ingest-jobs/{job_id}" => get(ingest::get_ingest_job);
        "/datasets/{dataset_id}/snapshots" => get(list_snapshots).post(create_snapshot);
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
        "/stats" => get(global::statistics);
        "/datasets/{dataset_id}/prelabel-management" => get(prelabels::admin_state).post(prelabels::admin_command);
    };
    let router = documented_routes(&mut Default::default(), chunk_limit)
        .merge(legacy)
        .merge(imports_routes(chunk_limit))
        .merge(exports_routes())
        // Installing the method fallback after the route layer leaves CSRF on every
        // handler and keeps unsupported methods out of application middleware.
        .route_layer(policy)
        .method_not_allowed_fallback(|| async { StatusCode::METHOD_NOT_ALLOWED })
        .fallback(|| async { StatusCode::NOT_FOUND })
        .layer(DefaultBodyLimit::max(128 * 1024 * 1024));
    guard_operations(router, cors)
}

fn guard_operations<S: Clone + Send + Sync + 'static>(
    router: Router<S>,
    cors: Option<CorsLayer>,
) -> Router<S> {
    router.layer(axum::middleware::from_fn_with_state(cors, guard_request))
}

async fn guard_request(
    State(cors): State<Option<CorsLayer>>,
    mut request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let id = crate::logging::normalize_request_id(&mut request);
    let span = crate::logging::request_span(&request);
    async move {
        let started = std::time::Instant::now();
        let method = request.method().clone();
        let template = contract::template(&request);
        let discovery = method == Method::GET && template == Some("/me");
        let legacy = template.is_some_and(|path| contract::is_legacy(method.as_str(), path));
        let mut response = match template.and_then(contract::registered_methods) {
            Some(methods) if methods.contains(method.as_str()) => next.run(request).await,
            Some(methods) => unsupported_method(cors, methods, request).await,
            None => StatusCode::NOT_FOUND.into_response(),
        };
        if !legacy {
            response = contract::render_error(response, method, id.to_str().unwrap().to_owned());
        }
        response.headers_mut().insert("x-request-id", id);
        crate::logging::record_response(&response, started, discovery);
        response
    }
    .instrument(span)
    .await
}

async fn unsupported_method(
    cors: Option<CorsLayer>,
    methods: &std::collections::HashSet<String>,
    request: axum::extract::Request,
) -> axum::response::Response {
    use tower::{Layer, ServiceExt};
    let requested_method = request
        .headers()
        .get(header::ACCESS_CONTROL_REQUEST_METHOD)
        .and_then(|value| value.to_str().ok());
    if request.method() == Method::OPTIONS
        && let Some(cors) = cors
        && requested_method.is_some_and(|method| methods.contains(method))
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
        "/imports" => get(imports::list_imports).post(imports::create_import);
        "/imports/{import_id}" => get(imports::get_import);
        "/imports/{import_id}/yolo-descriptor/inspect" => post(imports::inspect_yolo_descriptor);
        "/imports/{import_id}/seal" => post(imports::seal_import);
        "/imports/{import_id}/preflight" => post(imports::preflight_import);
        "/imports/{import_id}/plan" => get(imports::get_import_plan).put(imports::update_import_plan);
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

pub fn production_service(state: ApiState) -> Router {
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
    let policy = tower::ServiceBuilder::new()
        .option_layer(cors.clone())
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            crate::csrf::enforce,
        ));
    let chunk_limit = state
        .import_service()
        .map(|service| service.capabilities().limits.upload_chunk_bytes)
        .unwrap_or_else(|| labello_storage::ImportLimits::default().upload_chunk_bytes);
    mounted_routes(
        PolicyLayer::new(policy),
        cors,
        DefaultBodyLimit::max(chunk_limit),
    )
    .with_state(state)
}

type PolicyLayer = tower::util::BoxCloneSyncServiceLayer<
    axum::routing::Route,
    axum::extract::Request,
    axum::response::Response,
    std::convert::Infallible,
>;

/// Serve the registered application, including its routing fallbacks and request policy.
pub async fn serve(
    listener: tokio::net::TcpListener,
    state: ApiState,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    let streams = state.shutdown.clone();
    axum::serve(listener, production_service(state))
        .with_graceful_shutdown(async move {
            shutdown.await;
            streams.send_replace(true);
        })
        .await
}

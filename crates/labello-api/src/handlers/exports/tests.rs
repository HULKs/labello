use super::*;
use axum::{Router, body::to_bytes, http::Request};
use labello_domain::{
    DatasetMetadata, DatasetRoleAssignment, EventLogEntry, EventPayload, ExportClassSelection,
    ExportProfile, ExportSplit, ImageId, ImageRecord, ImagesIndex, TaskOutcome, TaskState,
    TaskStatus, UserAccount, UserId, now,
};
use std::collections::{BTreeMap, BTreeSet};
use tower::ServiceExt;

async fn fixture() -> (
    tempfile::TempDir,
    ApiState,
    Router,
    HeaderMap,
    ExportOptions,
) {
    let root = tempfile::tempdir().unwrap();
    let service = ExportService::new(root.path(), Default::default())
        .await
        .unwrap();
    let state = ApiState::new(root.path()).with_export_service(service);
    let dataset = DatasetId::from("export");
    let repository = state.repo(&dataset).unwrap();
    let mut metadata = DatasetMetadata::new(dataset.clone(), "Export", now());
    metadata.role_assignments.push(DatasetRoleAssignment {
        dataset_id: dataset,
        user_id: "admin".into(),
        roles: BTreeSet::from([DatasetRole::DataAdmin]),
        assigned_at: now(),
        assigned_by: None,
    });
    metadata.label_classes = serde_json::from_value(serde_json::json!([
        {"classId":"person","name":"Person","color":"#ff9a2e","description":null}
    ]))
    .unwrap();
    metadata.tasks = serde_json::from_value(serde_json::json!([
        {"taskId":"boxes","name":"Boxes","annotationType":"bounding_box","classIds":["person"],
        "instructions":{"title":"Boxes","exampleText":"","exampleImages":[]},"skeleton":null,
        "review":{"workflow":"none","allowReviewerCorrections":false},
        "prelabelConfigIds":[],"enabled":true}
    ]))
    .unwrap();
    repository.initialize(metadata).await.unwrap();
    let original = repository.root().join("images/original.png");
    image::RgbImage::from_pixel(20, 20, image::Rgb([30, 60, 90]))
        .save(&original)
        .unwrap();
    let bytes = std::fs::read(original).unwrap();
    let hash = blake3::hash(&bytes).to_hex().to_string();
    let image_id = ImageId::from("image");
    repository
        .save_images_index(&ImagesIndex {
            images_by_hash: BTreeMap::from([(
                hash.clone(),
                ImageRecord {
                    image_id: image_id.clone(),
                    blake3: hash,
                    canonical_path: "images/original.png".into(),
                    known_paths: vec![],
                    duplicate_paths: vec![],
                    file_name: "original.png".into(),
                    byte_size: bytes.len() as u64,
                    width: 20,
                    height: 20,
                    media_type: "image/png".into(),
                    source_memberships: None,
                },
            )]),
            ..ImagesIndex::default()
        })
        .await
        .unwrap();
    let complete = EventLogEntry::new(
        1,
        image_id.clone(),
        "author".into(),
        DatasetRole::Annotator,
        now(),
        EventPayload::TaskStateChanged {
            task_state: TaskState {
                task_id: "boxes".into(),
                status: TaskStatus::Completed,
                outcome: Some(TaskOutcome::AnnotationCompleted),
                assigned_to: None,
                completed_by: Some("author".into()),
                completed_at: Some(now()),
                updated_at: now(),
            },
        },
    );
    std::fs::create_dir_all(repository.annotations_dir(&image_id)).unwrap();
    std::fs::write(
        repository.events_path(&image_id),
        serde_json::to_string(&complete).unwrap() + "\n",
    )
    .unwrap();
    let headers = credentials(&state, "admin");
    let options = ExportOptions {
        class_order: None,
        profile: ExportProfile::UltralyticsYoloDetectV1,
        classes: BTreeSet::from([ExportClassSelection {
            task_id: "boxes".into(),
            class_id: "person".into(),
        }]),
        fallback_split: ExportSplit::Train,
        splits: labello_domain::ExportSplit::all(),
        split_choices: BTreeMap::new(),
    };
    let app = crate::production_service(state.clone());
    (root, state, app, headers, options)
}

fn credentials(state: &ApiState, user: &str) -> HeaderMap {
    let user_id = UserId::from(user);
    state
        .server_store
        .upsert_user(UserAccount {
            user_id: user_id.clone(),
            display_name: "Test user".into(),
            github_user_id: None,
            github_login: None,
            created_at: now(),
            updated_at: now(),
        })
        .unwrap();
    let session = state.create_session(user_id).unwrap();
    HeaderMap::from_iter([
        (
            header::COOKIE,
            format!("labello_session={}", session.cookie)
                .parse()
                .unwrap(),
        ),
        (
            axum::http::HeaderName::from_static(crate::csrf::HEADER),
            session.csrf.parse().unwrap(),
        ),
    ])
}

async fn request(
    app: &Router,
    method: &str,
    path: &str,
    headers: &HeaderMap,
    body: Option<serde_json::Value>,
) -> Response {
    let mut request = Request::builder().method(method).uri(path);
    *request.headers_mut().unwrap() = headers.clone();
    if body.is_some() {
        request = request.header(header::CONTENT_TYPE, "application/json");
    }
    app.clone()
        .oneshot(
            request
                .body(body.map_or_else(Body::empty, |body| Body::from(body.to_string())))
                .unwrap(),
        )
        .await
        .unwrap()
}

async fn job(response: Response) -> labello_client::ExportJob {
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap()).unwrap()
}

async fn settle(app: &Router, headers: &HeaderMap, path: &str) -> labello_client::ExportJob {
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            let value = job(request(app, "GET", path, headers, None).await).await;
            if !value.phase.is_active() {
                return value;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn download_after_lowering_archive_limit_reports_stored_artifact_failure() {
    let (root, state, app, admin, options) = fixture().await;
    let path = "/datasets/export/exports";
    let created = job(request(
        &app,
        "POST",
        path,
        &admin,
        Some(serde_json::to_value(options).unwrap()),
    )
    .await)
    .await;
    let path = format!("{path}/{}", created.job_id);
    assert_eq!(
        settle(&app, &admin, &path).await.phase,
        labello_client::ExportPhase::Ready
    );
    job(request(&app, "POST", &format!("{path}/start"), &admin, None).await).await;
    let completed = settle(&app, &admin, &path).await;
    assert_eq!(completed.phase, labello_client::ExportPhase::Succeeded);

    drop(app);
    drop(state);
    let limits = labello_storage::export::ExportLimits {
        max_archive_bytes: Some(completed.archive_bytes.unwrap() - 1),
        ..Default::default()
    };
    let service = ExportService::new(root.path(), limits).await.unwrap();
    let state = ApiState::new(root.path()).with_export_service(service);
    let admin = credentials(&state, "admin");
    let app = crate::production_service(state);
    let response = request(&app, "GET", &format!("{path}/download"), &admin, None).await;
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let request_id = response.headers()["x-request-id"]
        .to_str()
        .unwrap()
        .to_owned();
    let body: serde_json::Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(
        body,
        serde_json::json!({
            "code":"archiveTooLarge","message":"Stored export archive exceeds the configured size limit",
            "fieldErrors":[],"requestId":request_id,
        })
    );
}

#[tokio::test]
async fn export_api_requires_current_admin_and_csrf_and_streams_verified_attachments() {
    let (_root, state, app, admin, options) = fixture().await;
    let path = "/datasets/export/exports";
    let anonymous = HeaderMap::new();
    let member = credentials(&state, "member");
    for headers in [&anonymous, &member] {
        assert_eq!(
            request(
                &app,
                "POST",
                path,
                headers,
                Some(serde_json::to_value(&options).unwrap())
            )
            .await
            .status(),
            StatusCode::UNAUTHORIZED
        );
    }
    let mut no_csrf = admin.clone();
    no_csrf.remove(crate::csrf::HEADER);
    assert_eq!(
        request(
            &app,
            "POST",
            path,
            &no_csrf,
            Some(serde_json::to_value(&options).unwrap())
        )
        .await
        .status(),
        StatusCode::UNAUTHORIZED
    );
    let created = job(request(
        &app,
        "POST",
        path,
        &admin,
        Some(serde_json::to_value(&options).unwrap()),
    )
    .await)
    .await;
    let path = format!("{path}/{}", created.job_id);
    assert_eq!(
        settle(&app, &admin, &path).await.phase,
        labello_client::ExportPhase::Ready
    );
    for (method, suffix) in [
        ("GET", ""),
        ("POST", "/start"),
        ("POST", "/cancel"),
        ("GET", "/download"),
        ("HEAD", "/download"),
    ] {
        assert_eq!(
            request(&app, method, &format!("{path}{suffix}"), &member, None)
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }
    job(request(&app, "POST", &format!("{path}/start"), &admin, None).await).await;
    let completed = settle(&app, &admin, &path).await;
    assert_eq!(completed.phase, labello_client::ExportPhase::Succeeded);
    let spec = serde_json::to_value(crate::handlers::openapi_document()).unwrap();
    let operations = &spec["paths"]["/datasets/{dataset_id}/exports/{job_id}/download"];
    let response = request(&app, "HEAD", &format!("{path}/download"), &admin, None).await;
    let head = &operations["head"]["responses"][response.status().as_str()];
    assert!(head.get("content").is_none());
    let etag = response.headers()[header::ETAG].clone();
    for name in head["headers"].as_object().unwrap().keys() {
        assert!(response.headers().contains_key(name));
    }
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "application/zip");
    assert!(to_bytes(response.into_body(), 1).await.unwrap().is_empty());
    let response = request(&app, "GET", &format!("{path}/download"), &admin, None).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::CACHE_CONTROL],
        "private, no-store"
    );
    assert!(
        response.headers()[header::CONTENT_DISPOSITION]
            .to_str()
            .unwrap()
            .starts_with("attachment; filename=\"labello-export-")
    );
    let media_type = response.headers()[header::CONTENT_TYPE].to_str().unwrap();
    assert_eq!(
        operations["get"]["responses"][response.status().as_str()]["content"][media_type]["schema"]
            ["format"],
        "binary"
    );
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    let mut conditional = admin.clone();
    conditional.insert(header::IF_NONE_MATCH, etag.clone());
    for method in ["GET", "HEAD"] {
        let response = request(
            &app,
            method,
            &format!("{path}/download"),
            &conditional,
            None,
        )
        .await;
        assert_eq!(response.status(), StatusCode::NOT_MODIFIED);
        let contract = &operations[method.to_lowercase()]["responses"][response.status().as_str()];
        assert!(contract.is_object() && contract.get("content").is_none());
        assert_eq!(response.headers()[header::ETAG], etag);
        assert!(to_bytes(response.into_body(), 1).await.unwrap().is_empty());
    }
    assert_eq!(Some(bytes.len() as u64), completed.archive_bytes);
    assert_eq!(
        Some(blake3::hash(&bytes).to_hex().to_string()),
        completed.archive_blake3
    );
    let repo = state.repo(&DatasetId::from("export")).unwrap();
    let mut metadata = repo.load_dataset().await.unwrap();
    metadata.role_assignments.clear();
    repo.save_dataset(&metadata).await.unwrap();
    for (method, suffix) in [
        ("GET", ""),
        ("POST", "/start"),
        ("POST", "/cancel"),
        ("GET", "/download"),
        ("HEAD", "/download"),
    ] {
        assert_eq!(
            request(&app, method, &format!("{path}{suffix}"), &admin, None)
                .await
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }
}

#[tokio::test]
async fn export_api_validation_is_bounded_and_failures_do_not_include_source_content() {
    let (_root, state, app, admin, mut options) = fixture().await;
    options.classes.clear();
    let response = request(
        &app,
        "POST",
        "/datasets/export/exports",
        &admin,
        Some(serde_json::to_value(&options).unwrap()),
    )
    .await;
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let body =
        String::from_utf8(to_bytes(response.into_body(), 4096).await.unwrap().to_vec()).unwrap();
    assert!(body.contains("export input is invalid"));
    assert!(!body.contains("original.png"));
    let response = request(
        &app,
        "POST",
        "/datasets/export/exports",
        &admin,
        Some(serde_json::json!({"secret": "x".repeat(1024 * 1024)})),
    )
    .await;
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(
        request(
            &app,
            "GET",
            "/datasets/export/exports/not-a-job",
            &admin,
            None
        )
        .await
        .status(),
        StatusCode::NOT_FOUND
    );
    // Disabled service advertises unavailability through the same closed client DTO.
    let disabled = crate::production_service(ApiState::new(state.datasets_root()));
    let response = request(
        &disabled,
        "GET",
        "/datasets/export/exports/capabilities",
        &admin,
        None,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let capabilities: labello_client::ExportCapabilities =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    assert!(!capabilities.available);
}

async fn json_body(response: Response) -> serde_json::Value {
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap()).unwrap()
}

#[tokio::test]
async fn stale_task_or_incompatible_profile_leaves_no_activity() {
    use serde_json::json;
    let (_root, state, app, headers, options) = fixture().await;
    let repo = state.repo(&"export".into()).unwrap();
    for rename in [false, true] {
        let preview = json_body(
            request(
                &app,
                "POST",
                "/datasets/export/exports/dry-run",
                &headers,
                Some(json!({"options":options})),
            )
            .await,
        )
        .await;
        let mut submitted = options.clone();
        if rename {
            let mut metadata = repo.load_dataset().await.unwrap();
            metadata.tasks[0].task_id = "renamed".into();
            repo.save_dataset(&metadata).await.unwrap();
        } else {
            submitted.profile = ExportProfile::UltralyticsYoloPoseV1;
        }
        let response = request(
            &app,
            "POST",
            "/jobs/export",
            &headers,
            Some(json!({"datasetId":"export","options":submitted,"revision":preview["revision"]})),
        )
        .await;
        assert_eq!(response.status(), StatusCode::CONFLICT);
        let error: serde_json::Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(error["fieldErrors"][0]["path"], "revision");
        assert_eq!(error["fieldErrors"][0]["code"], "staleRevision");
        assert!(
            state
                .export_service()
                .unwrap()
                .activity()
                .await
                .unwrap()
                .is_empty()
        );
    }
}

#[tokio::test]
async fn preview_reports_archive_quota_and_missing_original() {
    use serde_json::json;
    let (root, state, _, headers, options) = fixture().await;
    let service = ExportService::new(
        root.path(),
        labello_storage::export::ExportLimits {
            max_archive_bytes: Some(1024),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let state = state.with_export_service(service);
    let app = crate::production_service(state.clone());
    let preview = || {
        request(
            &app,
            "POST",
            "/datasets/export/exports/dry-run",
            &headers,
            Some(json!({"options":options})),
        )
    };
    let summary = json_body(preview().await).await;
    let blocker = &summary["blockers"][0];
    assert_eq!(blocker["reason"], "archiveQuota");
    assert_eq!(blocker["limitBytes"], "1024");
    assert!(
        blocker["projectedBytes"]
            .as_str()
            .unwrap()
            .parse::<u64>()
            .unwrap()
            > 1024
    );
    let response = request(
        &app,
        "POST",
        "/jobs/export",
        &headers,
        Some(json!({
            "datasetId":"export","options":options,"revision":summary["revision"]
        })),
    )
    .await;
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert!(
        state
            .export_service()
            .unwrap()
            .activity()
            .await
            .unwrap()
            .is_empty()
    );
    std::fs::remove_file(
        state
            .repo(&"export".into())
            .unwrap()
            .root()
            .join("images/original.png"),
    )
    .unwrap();
    let missing = json_body(preview().await).await;
    assert_eq!(missing["blockingImages"], 1);
    assert_eq!(missing["blockers"][0]["reason"], "unavailable_original");
    assert_eq!(missing["blockers"][0]["imageId"], "image");
}

#[tokio::test]
async fn preview_pins_selection_and_shared_jobs_deliver_only_to_dataset_admins() {
    use serde_json::json;
    let (_root, state, app, headers, options) = fixture().await;
    let dataset = DatasetId::from("export");
    let outsider = credentials(&state, "outsider");
    let peer = credentials(&state, "peer");
    let repo = state.repo(&dataset).unwrap();
    let mut metadata = repo.load_dataset().await.unwrap();
    let mut grant = metadata.role_assignments[0].clone();
    grant.user_id = "peer".into();
    metadata.role_assignments.push(grant);
    repo.save_dataset(&metadata).await.unwrap();
    let preview = "/datasets/export/exports/dry-run";
    assert_eq!(
        request(
            &app,
            "POST",
            preview,
            &outsider,
            Some(json!({"options":options}))
        )
        .await
        .status(),
        StatusCode::UNAUTHORIZED
    );
    let summary = json_body(
        request(
            &app,
            "POST",
            preview,
            &headers,
            Some(json!({"options":options})),
        )
        .await,
    )
    .await;
    assert_eq!(summary["includedImages"], 1);
    assert!(
        state
            .export_service()
            .unwrap()
            .activity()
            .await
            .unwrap()
            .is_empty()
    );
    let mut input = json!({"datasetId":"export","options":options,"revision":summary["revision"]});
    let created =
        json_body(request(&app, "POST", "/jobs/export", &headers, Some(input.clone())).await).await;
    let id = created["id"].as_str().unwrap();
    let detail = format!("/datasets/export/exports/{id}");
    let finished = settle(&app, &headers, &detail).await;
    assert_eq!(finished.summary.unwrap().included_images, 1);
    let resource = json_body(request(&app, "GET", &format!("/jobs/{id}"), &peer, None).await).await;
    assert_eq!(resource["creator"], "admin");
    assert_eq!(resource["outcome"], "completed");
    assert_eq!(
        request(&app, "GET", &format!("/jobs/{id}"), &outsider, None)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    input["options"]["fallbackSplit"] = json!("test");
    let stale = request(&app, "POST", "/jobs/export", &headers, Some(input)).await;
    assert_eq!(stale.status(), StatusCode::CONFLICT);
    let error: serde_json::Value =
        serde_json::from_slice(&to_bytes(stale.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(error["fieldErrors"][0]["code"], "staleRevision");

    let key = uuid::Uuid::new_v4();
    let input = json!({"datasetId":"export","idempotencyKey":key});
    let (first, retry) = tokio::join!(
        request(
            &app,
            "POST",
            "/jobs/snapshot",
            &headers,
            Some(input.clone())
        ),
        request(
            &app,
            "POST",
            "/jobs/snapshot",
            &headers,
            Some(input.clone())
        )
    );
    let first = json_body(first).await;
    let retry = json_body(retry).await;
    assert_eq!(first["id"], retry["id"]);
    state.shutdown_snapshots().await;
    let catalog = json_body(
        request(
            &app,
            "GET",
            "/datasets/export/snapshots/catalog",
            &peer,
            None,
        )
        .await,
    )
    .await;
    assert_eq!(catalog["snapshots"].as_array().unwrap().len(), 1);
    let row = &catalog["snapshots"][0];
    assert_eq!(row["snapshotId"], first["id"]);
    assert!(row["files"].is_number());
    let archive = format!(
        "/datasets/export/snapshots/{}/archive",
        first["id"].as_str().unwrap()
    );
    assert_eq!(
        request(&app, "GET", &archive, &outsider, None)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let bytes = to_bytes(
        request(&app, "GET", &archive, &peer, None)
            .await
            .into_body(),
        1024 * 1024,
    )
    .await
    .unwrap();
    assert!(
        bytes
            .windows(b"annotations/image/events.jsonl".len())
            .any(|w| w == b"annotations/image/events.jsonl")
    );

    // Crash after the directory rename but before the terminal control is committed.
    let snapshot_id = first["id"].as_str().unwrap();
    let member_path = "annotations/image/events.jsonl";
    let member = request(
        &app,
        "GET",
        &format!("/datasets/export/snapshots/{snapshot_id}/files/{member_path}"),
        &peer,
        None,
    )
    .await;
    assert_eq!(member.status(), StatusCode::OK);
    let expected = std::fs::read(repo.events_path(&"image".into())).unwrap();
    assert_eq!(
        member.headers()[header::CONTENT_LENGTH],
        expected.len().to_string()
    );
    assert_eq!(
        to_bytes(member.into_body(), 1024 * 1024)
            .await
            .unwrap()
            .as_ref(),
        expected
    );
    let control = state
        .datasets_root()
        .join(".labello-server/jobs/v1/snapshot")
        .join(format!("{snapshot_id}.json"));
    let mut saved: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&control).unwrap()).unwrap();
    saved["resource"]["phase"] = json!("publishing");
    saved["resource"]["outcome"] = serde_json::Value::Null;
    std::fs::write(control, serde_json::to_vec(&saved).unwrap()).unwrap();
    let restart = ApiState::new(state.datasets_root());
    restart.recover_snapshots().await.unwrap();
    let recovered = restart
        .snapshot_jobs
        .get(uuid::Uuid::parse_str(snapshot_id).unwrap())
        .await
        .unwrap();
    assert_eq!(
        recovered.resource.outcome,
        Some(labello_contract::jobs::JobOutcome::Completed)
    );

    // Fix identifiers, timestamps and sizes that vary with the fixture's event cut.
    let mut summary = summary;
    summary["revision"] = json!("0".repeat(64));
    let mut job = resource;
    assert!(job["createdAtMs"].is_i64());
    job["createdAtMs"] = json!(1767225600000_i64);
    job["id"] = json!("export-job");
    job["diagnosticsLink"] = json!("datasets/export/exports/export-job/diagnostics");
    job["payload"]["export"]["expiresAt"] = json!("2026-01-01T00:00:00+00:00");
    let mut row = row.clone();
    row["snapshotId"] = json!("snapshot-job");
    row["createdAt"] = json!("2026-01-01T00:00:00+00:00");
    row["totalBytes"] = json!("2048");
    let event = labello_contract::SessionEvent::JobProgress {
        dataset_id: dataset.to_string(),
        job_id: "export-job".into(),
        phase: labello_contract::jobs::JobPhase::Finished,
        progress: serde_json::from_value(job["progress"].clone()).unwrap(),
    };
    let sample = json!({"preview":summary,"job":job,"event":event,"catalogRow":row,"memberPath":member_path});
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../labello-contract/fixtures/export-snapshot-activity.json"
    ))
    .unwrap();
    assert_eq!(sample, fixture);
}

#[tokio::test]
async fn export_attachment_streams_a_large_original_in_bounded_chunks() {
    use futures::StreamExt;
    let (_root, state, app, admin, options) = fixture().await;
    let dataset = DatasetId::from("export");
    let repo = state.repo(&dataset).unwrap();
    let mut index = repo.load_images_index().await.unwrap();
    let (_, mut record) = index.images_by_hash.pop_first().unwrap();
    // BMP stores uncompressed pixels, so this valid original spans several download buffers.
    let path = "images/large.bmp";
    image::RgbImage::new(512, 512)
        .save(repo.root().join(path))
        .unwrap();
    let original = std::fs::read(repo.root().join(path)).unwrap();
    record.canonical_path = path.into();
    record.file_name = "large.bmp".into();
    record.media_type = "image/bmp".into();
    record.width = 512;
    record.height = 512;
    record.byte_size = original.len() as u64;
    record.blake3 = blake3::hash(&original).to_hex().to_string();
    index.images_by_hash.insert(record.blake3.clone(), record);
    repo.save_images_index(&index).await.unwrap();
    let service = state.export_service().unwrap();
    let (revision, _) = service
        .dry_run(&dataset, repo.as_ref().clone(), options.clone())
        .await
        .unwrap();
    let job = service
        .admit(
            &dataset,
            repo.as_ref().clone(),
            options,
            Some("admin".into()),
            Some(revision),
        )
        .await
        .unwrap();
    let path = format!("/datasets/export/exports/{}", job.job_id);
    let completed = settle(&app, &admin, &path).await;
    assert_eq!(completed.phase, labello_client::ExportPhase::Succeeded);
    let download = request(&app, "GET", &format!("{path}/download"), &admin, None).await;
    assert_eq!(download.status(), StatusCode::OK);
    let mut stream = download.into_body().into_data_stream();
    let mut received = 0u64;
    let mut digest = blake3::Hasher::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.unwrap();
        assert!(chunk.len() <= 64 * 1024);
        received += chunk.len() as u64;
        digest.update(&chunk);
    }
    assert!(received > 512 * 1024);
    assert_eq!(Some(received), completed.archive_bytes);
    assert_eq!(
        Some(digest.finalize().to_hex().to_string()),
        completed.archive_blake3
    );
}

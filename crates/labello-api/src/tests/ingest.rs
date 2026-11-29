#[tokio::test]
async fn starts_and_polls_ingest_job() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;

    let started = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets/ds/ingest-jobs")
                .header("x-test-user-id", "admin")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(started.status(), StatusCode::OK);
    let body = to_bytes(started.into_body(), usize::MAX).await.unwrap();
    let job: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let job_id = job["jobId"].as_str().unwrap();
    assert_eq!(job["status"], "running");

    let mut status = serde_json::Value::Null;
    for _ in 0..16 {
        let polled = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/datasets/ds/ingest-jobs/{job_id}"))
                    .header("x-test-user-id", "admin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(polled.status(), StatusCode::OK);
        let body = to_bytes(polled.into_body(), usize::MAX).await.unwrap();
        status = serde_json::from_slice(&body).unwrap();
        if status["status"] == "completed" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(status["status"], "completed");
}

#[tokio::test]
async fn uploads_images_and_serves_record_and_preview() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    let png = png_bytes(2, 3);
    let image_id = ImageId::from_blake3_hex(blake3::hash(&png).to_hex().as_ref());

    let upload = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets/ds/uploads?root=uploads/test&ingest=true")
                .header("x-test-user-id", "admin")
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={}", TEST_BOUNDARY),
                )
                .body(Body::from(multipart_body("nested/pixel.png", &png)))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(upload.status(), StatusCode::OK);
    let body = to_bytes(upload.into_body(), usize::MAX).await.unwrap();
    let report: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(report["discoveredFiles"], 1);
    assert_eq!(report["newImages"], 1);

    let admin = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/datasets/ds/admin")
                .header("x-test-user-id", "admin")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(admin.status(), StatusCode::OK);
    let body = to_bytes(admin.into_body(), usize::MAX).await.unwrap();
    let metadata: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(metadata["imageRoots"], json!(["images", "uploads/test"]));
    assert_eq!(metadata["images"].as_object().unwrap().len(), 0);

    let record = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/datasets/ds/images/{image_id}/record"))
                .header("x-test-user-id", "admin")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(record.status(), StatusCode::OK);
    let body = to_bytes(record.into_body(), usize::MAX).await.unwrap();
    let record: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(record["canonicalPath"], "uploads/test/nested/pixel.png");
    assert_eq!(record["width"], 2);
    assert_eq!(record["height"], 3);

    let preview = app
        .oneshot(
            Request::builder()
                .uri(format!("/datasets/ds/images/{image_id}/preview?max=256"))
                .header("x-test-user-id", "admin")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(preview.status(), StatusCode::OK);
    assert_eq!(preview.headers()["x-image-width"].to_str().unwrap(), "2");
    assert_eq!(preview.headers()["x-image-height"].to_str().unwrap(), "3");
    let body = to_bytes(preview.into_body(), usize::MAX).await.unwrap();
    assert_eq!(body.len(), 2 * 3 * 4);
}

#[tokio::test]
async fn explorer_tracks_removal_and_restoration_of_a_configured_root() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    let repo = state.repo(&DatasetId::from("ds")).unwrap();
    let png = png_bytes(2, 2);
    repo.publish_uploads(
        "admin".into(),
        "uploads".into(),
        vec![("uploads/pixel.png".into(), png.clone())],
        true,
    )
    .await
    .unwrap();
    let root = repo.root().join("uploads");
    let path = root.join("pixel.png");
    let check_page = async |count: usize| {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/datasets/ds/images")
                    .header("x-test-user-id", "admin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let page = response_json(response).await;
        assert_eq!(page["totalItems"], count);
        assert_eq!(page["items"].as_array().unwrap().len(), count);
    };
    check_page(1).await;
    std::fs::remove_file(&path).unwrap();
    std::fs::remove_dir(&root).unwrap();
    repo.ingest_images().await.unwrap();
    check_page(0).await;
    std::fs::create_dir(&root).unwrap();
    std::fs::write(path, png).unwrap();
    repo.ingest_images().await.unwrap();
    check_page(1).await;
}

#[tokio::test]
async fn upload_requires_admin_and_rejects_unsafe_paths() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    let png = png_bytes(1, 1);

    let non_admin = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets/ds/uploads?root=uploads/test&ingest=true")
                .header("x-test-user-id", "intruder")
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={}", TEST_BOUNDARY),
                )
                .body(Body::from(multipart_body("pixel.png", &png)))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(non_admin.status(), StatusCode::UNAUTHORIZED);

    let unsafe_root = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets/ds/uploads?root=../escape&ingest=true")
                .header("x-test-user-id", "admin")
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={}", TEST_BOUNDARY),
                )
                .body(Body::from(multipart_body("pixel.png", &png)))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unsafe_root.status(), StatusCode::BAD_REQUEST);

    let unsafe_file_name = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets/ds/uploads?root=uploads/test&ingest=true")
                .header("x-test-user-id", "admin")
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={}", TEST_BOUNDARY),
                )
                .body(Body::from(multipart_body("../escape.png", &png)))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unsafe_file_name.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn deferred_upload_reconciles_indexed_path_and_notifies() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    let original = png_bytes(2, 2);
    let replacement = png_bytes(3, 3);
    let repo = state.repo(&DatasetId::from("ds")).unwrap();
    tokio::fs::write(repo.image_path("images/pixel.png").unwrap(), &original)
        .await
        .unwrap();
    repo.ingest_images().await.unwrap();
    let mut changes = state.changes.subscribe();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets/ds/uploads?root=images&ingest=false")
                .header("x-test-user-id", "admin")
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={TEST_BOUNDARY}"),
                )
                .body(Body::from(multipart_body("pixel.png", &replacement)))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        tokio::time::timeout(std::time::Duration::from_secs(1), changes.recv())
            .await
            .unwrap()
            .unwrap(),
        labello_storage::changes::Change::Dataset(DatasetId::from("ds"))
    );
    let index = repo.load_images_index().await.unwrap();
    assert_eq!(index.images_by_hash.len(), 1);
    let hash = blake3::hash(&replacement).to_hex();
    let record = &index.images_by_hash[hash.as_str()];
    assert_eq!(record.image_id, ImageId::from_blake3_hex(hash.as_str()));
    assert_eq!(record.canonical_path, "images/pixel.png");
    assert_eq!(record.width, 3);
    let read_file = |id: &ImageId| {
        app.clone().oneshot(
            Request::builder()
                .uri(format!("/datasets/ds/images/{id}/file"))
                .header("x-test-user-id", "admin")
                .body(Body::empty())
                .unwrap(),
        )
    };
    let original_id = ImageId::from_blake3_hex(blake3::hash(&original).to_hex().as_ref());
    assert_eq!(
        read_file(&original_id).await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
    let file = read_file(&record.image_id).await.unwrap();
    assert_eq!(file.status(), StatusCode::OK);
    assert_eq!(
        to_bytes(file.into_body(), usize::MAX)
            .await
            .unwrap()
            .as_ref(),
        replacement.as_slice()
    );
}

async fn check_imported_multipart_swap(root: &std::path::Path, dataset: &str) {
    let repo = labello_storage::DatasetRepository::new(root.join(dataset));
    let mut uninterrupted = std::collections::BTreeMap::new();
    for (ingest, interrupted) in [(false, false), (true, false), (false, true), (true, true)] {
        // Reopen to read the durable index independently of the server cache.
        let mut expected = labello_storage::DatasetRepository::new(repo.root())
            .load_images_index()
            .await
            .unwrap();
        let mut records: Vec<_> = expected.images_by_hash.values_mut().collect();
        records.sort_by_key(|record| record.source_memberships.clone());
        let [train, val] = records.as_mut_slice() else {
            panic!("expected two imported images")
        };
        assert_eq!(train.source_memberships, Some(vec!["train".into()]));
        assert_eq!(val.source_memberships, Some(vec!["val".into()]));
        let mut paths = [train.canonical_path.as_str(), val.canonical_path.as_str()];
        paths.sort();
        let duplicate = "images/zz-copy.png";
        let fields = [
            (paths[0], paths[1]),
            (paths[1], paths[0]),
            (duplicate, paths[1]),
        ];
        let duplicate_hash = if paths[1] == train.canonical_path {
            train.blake3.clone()
        } else {
            val.blake3.clone()
        };
        let mut body = Vec::new();
        let mut contents = Vec::new();
        for (target, source) in fields {
            let filename = target.strip_prefix("images/").unwrap();
            let bytes = std::fs::read(repo.image_path(source).unwrap()).unwrap();
            let mut field = multipart_body(filename, &bytes);
            field.truncate(field.len() - format!("--{TEST_BOUNDARY}--\r\n").len());
            body.extend(field);
            contents.push((repo.image_path(target).unwrap(), bytes));
        }
        body.extend(format!("--{TEST_BOUNDARY}--\r\n").bytes());
        if interrupted {
            // Durable crash cut: the first sorted destination has been renamed,
            // and the previous index is still published.
            let staged = contents
                .iter()
                .map(|(target, bytes)| {
                    let temporary = target.with_extension("tmp-interrupted");
                    std::fs::write(&temporary, bytes).unwrap();
                    temporary
                })
                .collect::<Vec<_>>();
            std::fs::rename(&staged[0], &contents[0].0).unwrap();
        }
        let app = router(ApiState::new(root));
        if interrupted {
            let scan = app
                .clone()
                .oneshot(
                    Request::post(format!("/datasets/{dataset}/ingest"))
                        .header("x-test-user-id", "admin")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(scan.status(), StatusCode::OK);
        }
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!(
                        "/datasets/{dataset}/uploads?root=images&ingest={ingest}"
                    ))
                    .header("x-test-user-id", "admin")
                    .header(
                        header::CONTENT_TYPE,
                        format!("multipart/form-data; boundary={TEST_BOUNDARY}"),
                    )
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        std::mem::swap(&mut train.canonical_path, &mut val.canonical_path);
        std::mem::swap(&mut train.known_paths, &mut val.known_paths);
        let copied = expected.images_by_hash.get_mut(&duplicate_hash).unwrap();
        copied.known_paths.push(duplicate.into());
        copied.duplicate_paths.push(duplicate.into());
        for (path, bytes) in contents {
            assert_eq!(std::fs::read(path).unwrap(), bytes);
        }
        let reopened = labello_storage::DatasetRepository::new(repo.root());
        let actual = reopened.load_images_index().await.unwrap();
        assert_eq!(actual, expected);
        if interrupted {
            assert_eq!(actual, uninterrupted[&ingest]);
        } else {
            uninterrupted.insert(ingest, actual);
        }
        std::fs::remove_file(repo.image_path(duplicate).unwrap()).unwrap();
        reopened.ingest_images().await.unwrap();
    }
}

#[tokio::test]
async fn restart_ingest_recovers_managed_inputs_and_filters_activity() {
    use labello_contract::jobs::{JobOutcome, JobPhase};
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    create_dataset(&router(state.clone())).await;
    let repo = state.repo(&DatasetId::from("ds")).unwrap();
    let mut metadata = repo.load_dataset_config().await.unwrap();
    let mut peer = metadata.role_assignments[0].clone();
    peer.user_id = "peer".into();
    metadata.role_assignments.push(peer);
    repo.save_dataset(&metadata).await.unwrap();
    let job = state
        .ingest_jobs
        .admit(&metadata, "admin".into(), None)
        .await
        .unwrap();
    let filename = "private-capture.png";
    std::fs::write(
        repo.image_path(&format!("images/{filename}")).unwrap(),
        b"unreadable",
    )
    .unwrap();
    // Simulate the last synced scan checkpoint left by a killed process.
    let control = temp
        .path()
        .join(format!(".labello-server/jobs/v1/ingest/{}.json", job.id));
    let mut saved = serde_json::to_value(&job).unwrap();
    saved["phase"] = json!("scanning");
    saved["progress"] = json!({"processed":32,"total":64});
    std::fs::write(control, serde_json::to_vec(&saved).unwrap()).unwrap();
    drop(state);
    let restarted = ApiState::new(temp.path());
    restarted.recover_ingests().await.unwrap();
    restarted.shutdown_ingests().await;
    let terminal = restarted.ingest_jobs.get(job.id).await.unwrap();
    assert_eq!(terminal.phase, JobPhase::Finished);
    assert_eq!(terminal.outcome, Some(JobOutcome::Completed));
    let app = router(restarted);
    for (user, endpoint, expected) in [
        ("admin", "/jobs".to_owned(), StatusCode::OK),
        ("peer", format!("/jobs/{}", job.id), StatusCode::OK),
        ("outsider", "/jobs".to_owned(), StatusCode::OK),
        (
            "outsider",
            format!("/jobs/{}", job.id),
            StatusCode::NOT_FOUND,
        ),
        (
            "admin",
            format!("/jobs/{}/diagnostics", job.id),
            StatusCode::OK,
        ),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(endpoint)
                    .header("x-test-user-id", user)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), expected);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body = std::str::from_utf8(&bytes).unwrap();
        assert!(!body.contains(filename));
        if user == "admin" {
            assert!(body.contains("\"unreadable\":1"))
        }
        if user == "outsider" && expected == StatusCode::OK {
            assert_eq!(body, "[]")
        }
    }
}

#[tokio::test]
async fn ingest_restart_acknowledges_pending_cancel_and_reports_uncertain_publication() {
    use labello_contract::jobs::{JobOutcome, JobPhase};
    for (phase, outcome) in [
        (JobPhase::CancelPending, JobOutcome::Cancelled),
        (JobPhase::Publishing, JobOutcome::Interrupted),
    ] {
        let temp = tempfile::tempdir().unwrap();
        let state = ApiState::new(temp.path());
        let app = router(state.clone());
        create_dataset(&app).await;
        let metadata = state
            .repo(&"ds".into())
            .unwrap()
            .load_dataset_config()
            .await
            .unwrap();
        let job = state
            .ingest_jobs
            .admit(&metadata, "admin".into(), None)
            .await
            .unwrap();
        if phase == JobPhase::CancelPending {
            for (user, expected) in [
                ("outsider", StatusCode::NOT_FOUND),
                ("admin", StatusCode::OK),
            ] {
                let response = app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(format!("/jobs/{}/cancel", job.id))
                            .header("x-test-user-id", user)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(response.status(), expected);
            }
        } else {
            let mut persisted = serde_json::to_value(&job).unwrap();
            persisted["phase"] = json!(phase);
            std::fs::write(
                temp.path()
                    .join(format!(".labello-server/jobs/v1/ingest/{}.json", job.id)),
                serde_json::to_vec(&persisted).unwrap(),
            )
            .unwrap();
        }
        for _ in 0..2 {
            let restarted = ApiState::new(temp.path());
            restarted.recover_ingests().await.unwrap();
            let recovered = restarted.ingest_jobs.get(job.id).await.unwrap();
            assert_eq!(recovered.phase, JobPhase::Finished);
            assert_eq!(recovered.outcome, Some(outcome));
        }
    }
}

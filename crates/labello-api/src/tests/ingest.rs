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

async fn check_imported_multipart_swap(app: &axum::Router, root: &std::path::Path, dataset: &str) {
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
        let mut body = Vec::new();
        for (target, source) in [
            (&val.canonical_path, &train.canonical_path),
            (&train.canonical_path, &val.canonical_path),
        ] {
            let filename = target.strip_prefix("images/").unwrap();
            let bytes = std::fs::read(repo.image_path(source).unwrap()).unwrap();
            let mut field = multipart_body(filename, &bytes);
            field.truncate(field.len() - format!("--{TEST_BOUNDARY}--\r\n").len());
            body.extend(field);
        }
        body.extend(format!("--{TEST_BOUNDARY}--\r\n").bytes());
        if interrupted {
            // Durable crash cut: the first sorted destination has been renamed,
            // and the previous index is still published.
            let mut paths = [&train.canonical_path, &val.canonical_path];
            paths.sort();
            std::fs::copy(
                repo.image_path(paths[1]).unwrap(),
                repo.image_path(paths[0]).unwrap(),
            )
            .unwrap();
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
        let reopened = labello_storage::DatasetRepository::new(repo.root());
        let actual = reopened.load_images_index().await.unwrap();
        assert_eq!(actual, expected);
        if interrupted {
            assert_eq!(actual, uninterrupted[&ingest]);
        } else {
            uninterrupted.insert(ingest, actual);
        }
    }
}

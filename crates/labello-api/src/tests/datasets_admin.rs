#[tokio::test]
async fn creates_dataset_and_requires_authentication() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets")
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "datasetId": "ds",
                        "name": "Dataset",
                        "adminUserId": "admin"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(response.headers().contains_key("x-request-id"));

    let create_without_identity = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "datasetId": "ds2",
                        "name": "Dataset 2",
                        "adminUserId": "admin"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(create_without_identity.status(), StatusCode::UNAUTHORIZED);

    let unauthorized = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/datasets/ds")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);

    let authorized = app
        .oneshot(
            Request::builder()
                .uri("/datasets/ds")
                .header("x-test-user-id", "admin")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(authorized.status(), StatusCode::OK);
    let body = to_bytes(authorized.into_body(), usize::MAX).await.unwrap();
    let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(value["datasetId"], "ds");
    assert!(value["roleAssignments"].is_array());
}

#[tokio::test]
async fn rejects_unsafe_dataset_ids_and_existing_datasets() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;

    let duplicate = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets")
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "datasetId": "ds",
                        "name": "Replacement",
                        "adminUserId": "admin"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(duplicate.status(), StatusCode::CONFLICT);

    let unsafe_id = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets")
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "datasetId": "../escape",
                        "name": "Escape",
                        "adminUserId": "admin"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unsafe_id.status(), StatusCode::BAD_REQUEST);
    assert!(!temp.path().parent().unwrap().join("escape").exists());

    let unsafe_image_id = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/datasets/ds/images/bad%5Cid/record")
                .header("x-test-user-id", "admin")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unsafe_image_id.status(), StatusCode::BAD_REQUEST);

    let unsafe_user_id = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/keybindings")
                .header("x-test-user-id", "../escape")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unsafe_user_id.status(), StatusCode::UNAUTHORIZED);

    let existing = app
        .oneshot(
            Request::builder()
                .uri("/datasets/ds/admin")
                .header("x-test-user-id", "admin")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let body = to_bytes(existing.into_body(), usize::MAX).await.unwrap();
    let metadata: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(metadata["name"], "Dataset");
}

#[tokio::test]
async fn protects_admin_dataset_config() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    let created = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets")
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "datasetId": "ds",
                        "name": "Dataset",
                        "adminUserId": "admin"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(created.status(), StatusCode::OK);

    let non_admin = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/datasets/ds/admin")
                .header("x-test-user-id", "intruder")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(non_admin.status(), StatusCode::UNAUTHORIZED);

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
    let mut value: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(value["imageRoots"], json!(["images"]));

    value["name"] = json!("Updated Dataset");
    value["imageRoots"] = json!(["images", "imports/batch-1"]);
    let update = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/datasets/ds/admin")
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "expectedRevision": value["expectedRevision"],
                        "name": value["name"],
                        "imageRoots": value["imageRoots"],
                        "labelClasses": value["labelClasses"],
                        "tasks": value["tasks"],
                        "roleAssignments": value["roleAssignments"],
                        "imbalance": value["imbalance"],
                        "prelabelConfigs": value["prelabelConfigs"]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(update.status(), StatusCode::OK);

    let value = response_json(update).await;
    let mut duplicate_roles = value["roleAssignments"].as_array().unwrap().clone();
    duplicate_roles.push(duplicate_roles[0].clone());
    let duplicate = app
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/datasets/ds/admin")
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "expectedRevision": value["expectedRevision"],
                        "name": value["name"],
                        "imageRoots": value["imageRoots"],
                        "labelClasses": value["labelClasses"],
                        "tasks": value["tasks"],
                        "roleAssignments": duplicate_roles,
                        "imbalance": value["imbalance"],
                        "prelabelConfigs": value["prelabelConfigs"]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(duplicate.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn config_endpoints_do_not_parse_image_index() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    tokio::fs::write(
        temp.path().join("ds").join("images-index.json"),
        b"not json",
    )
    .await
    .unwrap();

    for uri in ["/datasets/ds", "/datasets/ds/admin", "/keybindings"] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(uri)
                    .header("x-test-user-id", "admin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{uri}");
    }
}

#[tokio::test]
async fn data_admin_lists_discovered_users_and_assigns_roles() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    let discover = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/me")
                .header("x-test-user-id", "worker")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(discover.status(), StatusCode::OK);

    let assigned = app
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/datasets/ds/roles")
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "userId": "worker", "roles": ["annotator", "reviewer"] }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(assigned.status(), StatusCode::OK);

    let path = "/datasets/ds/admin";
    let (status, baseline) =
        import_json_request(&app, "GET", path, "admin", None, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    let metadata: DatasetMetadata = serde_json::from_value(baseline).unwrap();
    let revision = labello_domain::DatasetConfig::revision(&metadata).unwrap();
    let update = labello_wire::UpdateDatasetConfigRequest::from_metadata(&metadata, revision);
    let (status, _) = import_json_request(&app, "PUT", path, "admin", None, json!(update)).await;
    assert_eq!(status, StatusCode::OK);

    let users = app
        .oneshot(
            Request::builder()
                .uri("/datasets/ds/users")
                .header("x-test-user-id", "admin")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(users.status(), StatusCode::OK);
    let body = to_bytes(users.into_body(), usize::MAX).await.unwrap();
    let users: Vec<serde_json::Value> = serde_json::from_slice(&body).unwrap();
    let worker = users
        .iter()
        .find(|user| user["account"]["userId"] == "worker")
        .unwrap();
    assert_eq!(worker["roles"], json!(["annotator", "reviewer"]));
}

#[tokio::test]
async fn data_admin_explores_images_with_bounded_pagination_and_filters() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "alpha.png", &png_bytes(2, 2)).await;
    upload_test_image(&app, "beta.png", &png_bytes(3, 2)).await;

    let unauthorized = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/datasets/ds/images")
                .header("x-test-user-id", "intruder")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);

    let first_page = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/datasets/ds/images?page=1&pageSize=1&status=pending&taskId=bounding_box%3Apixel")
                .header("x-test-user-id", "admin")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(first_page.status(), StatusCode::OK);
    let body = to_bytes(first_page.into_body(), usize::MAX).await.unwrap();
    let page: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    assert_eq!(page["totalItems"], 2);
    assert_eq!(page["totalPages"], 2);
    assert_eq!(
        page["items"][0]["taskStatuses"]["bounding_box:pixel"],
        "pending"
    );

    let searched = app
        .oneshot(
            Request::builder()
                .uri("/datasets/ds/images?pageSize=500&search=BETA")
                .header("x-test-user-id", "admin")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(searched.status(), StatusCode::OK);
    let body = to_bytes(searched.into_body(), usize::MAX).await.unwrap();
    let page: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(page["pageSize"], 100);
    assert_eq!(page["totalItems"], 1);
    assert_eq!(page["items"][0]["image"]["fileName"], "beta.png");
}

#[tokio::test]
async fn inspector_browsing_and_return_permissions_are_separate() {
    let temp = tempfile::tempdir().unwrap();
    let api = ApiState::new(temp.path());
    let app = router(api.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "inspected.png", &png_bytes(3, 2)).await;
    let repo = api.repo(&DatasetId::from("ds")).unwrap();
    let metadata = repo.load_dataset().await.unwrap();
    let image = metadata.images.values().next().unwrap().image_id.clone();
    let task = TaskId::from("bounding_box:pixel");
    repo.append_payload(
        &image,
        &Actor {
            user_id: UserId::from("admin"),
            role: DatasetRole::Annotator,
        },
        EventPayload::TaskStateChanged {
            task_state: TaskState {
                task_id: task.clone(),
                status: TaskStatus::Completed,
                outcome: Some(TaskOutcome::Approved),
                assigned_to: None,
                completed_by: Some(UserId::from("admin")),
                completed_at: Some(now()),
                updated_at: now(),
            },
        },
    )
    .await
    .unwrap();
    let before = repo.load_events(&image).await.unwrap();
    for user in ["admin", "other_annotator", "reviewer_2"] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/datasets/ds/images?status=completed&pageSize=1")
                    .header("x-test-user-id", user)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap())
                .unwrap();
        assert_eq!(body["totalItems"], 1);
    }
    assert_eq!(repo.load_events(&image).await.unwrap(), before);
    let request = labello_domain::ReturnToReviewRequest {
        request_id: labello_domain::EventId::generate(),
        expected_sequence: before.len() as u64,
        task_ids: vec![task.clone()],
        reason: "Please inspect again".into(),
    };
    let uri = format!("/datasets/ds/images/{image}/return-to-review");
    for user in ["other_annotator", "intruder"] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(&uri)
                    .header("x-test-user-id", user)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(serde_json::to_vec(&request).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(&uri)
                .header("x-test-user-id", "reviewer_2")
                .header("x-csrf-token", "invalid")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::to_vec(&request).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(repo.load_events(&image).await.unwrap(), before);
    for user in ["reviewer_2", "admin"] {
        let state = repo.load_image_state(&image).await.unwrap();
        let mut body = request.clone();
        body.expected_sequence = state.current_sequence;
        body.request_id = labello_domain::EventId::generate();
        let mut blank = body.clone();
        blank.reason = "  ".into();
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(&uri)
                    .header("x-test-user-id", user)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(serde_json::to_vec(&blank).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        for _ in 0..2 {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(&uri)
                        .header("x-test-user-id", user)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(serde_json::to_vec(&body).unwrap()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
        }
        let after = repo.load_image_state(&image).await.unwrap();
        assert_eq!(after.current_sequence, state.current_sequence + 1);
        assert_eq!(after.task_states[&task].status, TaskStatus::Submitted);
        let mut task_state = after.task_states[&task].clone();
        task_state.status = TaskStatus::Completed;
        repo.append_payload(
            &image,
            &Actor {
                user_id: UserId::from(user),
                role: DatasetRole::Reviewer,
            },
            EventPayload::TaskStateChanged { task_state },
        )
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn unfiltered_gallery_loads_only_requested_page_states() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    upload_test_image(&app, "alpha.png", &png_bytes(2, 2)).await;
    upload_test_image(&app, "beta.png", &png_bytes(3, 2)).await;
    let repo = state.repo(&"ds".into()).unwrap();
    let index = repo.load_images_index().await.unwrap();
    let other = index.images_by_hash.values().find(|r| r.file_name == "beta.png").unwrap();
    // Reading off-page history is both unnecessary work and an unrelated failure.
    tokio::fs::create_dir_all(repo.events_path(&other.image_id).parent().unwrap()).await.unwrap();
    tokio::fs::write(repo.events_path(&other.image_id), b"invalid event\n").await.unwrap();
    for (query, expected) in [("page=1&pageSize=1", StatusCode::OK), ("page=2&pageSize=1", StatusCode::INTERNAL_SERVER_ERROR), ("page=1&pageSize=1&status=pending", StatusCode::INTERNAL_SERVER_ERROR)] {
        let response = app.clone().oneshot(Request::builder()
            .uri(format!("/datasets/ds/images?{query}"))
            .header("x-test-user-id", "admin").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(), expected);
        if expected == StatusCode::OK {
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let page: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(page["totalItems"], 2);
            assert_eq!(page["items"][0]["image"]["fileName"], "alpha.png");
        }
    }
}

#[tokio::test]
async fn inspector_filters_and_totals_follow_warm_annotation_and_status_changes() {
    use labello_domain::{Actor, AnnotationGeometry, AnnotationType, AnnotationVersion, BoundingBox, ClassId, TaskState};
    let temp = tempfile::tempdir().unwrap();
    let api = ApiState::new(temp.path());
    let app = router(api.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "alpha.png", &png_bytes(2, 2)).await;
    upload_test_image(&app, "beta.png", &png_bytes(3, 2)).await;
    let repo = api.repo(&DatasetId::from("ds")).unwrap();
    let index = repo.load_images_index().await.unwrap();
    let image = index.images_by_hash.values().find(|r| r.file_name == "alpha.png").unwrap();
    let actor = Actor { user_id: "admin".into(), role: DatasetRole::Annotator };
    let task = TaskId::from("bounding_box:pixel");
    let mut annotation = AnnotationVersion::native("box".into(), task.clone(), ClassId::from("pixel"), AnnotationType::BoundingBox,
        AnnotationGeometry::BoundingBox(BoundingBox { x: 0.1, y: 0.1, width: 0.5, height: 0.5 }), actor.user_id.clone(), now());
    repo.append_payload(&image.image_id, &actor, EventPayload::AnnotationVersionCreated { annotation: annotation.clone(), previous_version: None, reason: None }).await.unwrap();
    let mut task_state = TaskState::new(task.clone(), now());
    task_state.status = TaskStatus::Completed;
    repo.append_payload(&image.image_id, &actor, EventPayload::TaskStateChanged { task_state }).await.unwrap();
    for _ in 0..2 {
        for (query, count) in [
            ("", 2), ("search=ALPHA", 1), ("classId=pixel", 1), ("status=completed", 1),
            ("taskId=bounding_box%3Apixel&status=pending", 1),
            ("search=ALPHA&classId=pixel&status=completed&taskId=bounding_box%3Apixel", 1),
            ("search=BETA&classId=pixel", 0), ("classId=missing", 0),
        ] {
            let response = app.clone().oneshot(Request::builder().uri(format!("/datasets/ds/images?pageSize=1&{query}"))
                .header("x-test-user-id", "admin").body(Body::empty()).unwrap()).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let page: Value = serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
            assert_eq!(page["totalItems"], count, "query {query}");
            assert_eq!(page["items"].as_array().unwrap().len(), count.min(1) as usize);
        }
    }
    annotation.version = 2;
    annotation.deleted = true;
    annotation.revision_source = labello_domain::RevisionSource::Human { action: labello_domain::HumanRevisionKind::Edited };
    repo.append_payload(&image.image_id, &actor, EventPayload::AnnotationVersionCreated { annotation, previous_version: Some(1), reason: None }).await.unwrap();
    let response = app.oneshot(Request::builder().uri("/datasets/ds/images?classId=pixel")
        .header("x-test-user-id", "admin").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let page: Value = serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(page["totalItems"], 0);
}

async fn create_with_schema(
    app: &axum::Router,
    id: &str,
    source: Option<&str>,
    actor: &str,
) -> axum::response::Response {
    let mut body = json!({"datasetId": id, "name": "New dataset", "adminUserId": actor});
    if let Some(source) = source {
        let (_, preview) = import_json_request(
            app,
            "GET",
            &format!("/datasets/{source}/schema-preview"),
            actor,
            None,
            Value::Null,
        )
        .await;
        body["sourceRevision"] = json!(preview["sourceRevision"].as_str().unwrap_or("unavailable"));
        body["schemaSourceDatasetId"] = json!(source);
    }
    app.clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets")
                .header("x-test-user-id", actor)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap()
}

#[tokio::test]
async fn schema_copy_preserves_definitions_and_isolates_dataset_data() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    let source_repo = state.repo(&DatasetId::from("ds")).unwrap();
    let mut source = source_repo.load_dataset().await.unwrap();
    source.tasks[0].instructions.example_images = vec!["private/example.png".into()];
    source.tasks[0].prelabel_config_ids = vec!["source-model".into()];
    source.image_roots = vec!["source-images".into()];
    let mut skeleton = source.tasks[0].clone();
    skeleton.task_id = "pose:pixel".into();
    skeleton.annotation_type = AnnotationType::Skeleton;
    skeleton.skeleton = Some(SkeletonSpec {
        keypoints: vec![KeypointSpec { name: "tail".into(), required: false }, KeypointSpec { name: "nose".into(), required: true }],
        edges: vec![labello_domain::SkeletonEdge { from: "tail".into(), to: "nose".into() }],
        allow_hidden: true, allow_absent: true,
    });
    skeleton.manual_box_guide_migration = Some(ManualBoxGuideMigration {
        guide_task_id: source.tasks[0].task_id.clone(),
        cardinality: MigrationCardinality::ExactlyOne,
        sequence: MigrationSequence::ImportedSpatialOrderV1,
        allow_exclusion: true,
    });
    source.tasks.push(skeleton);
    source_repo.save_dataset(&source).await.unwrap();
    let response = create_with_schema(&app, "copied", Some("ds"), "admin").await;
    assert_eq!(response.status(), StatusCode::OK);
    let copied_repo = state.repo(&DatasetId::from("copied")).unwrap();
    let copied = copied_repo.load_dataset().await.unwrap();
    assert_eq!(copied.label_classes, source.label_classes);
    let mut expected_tasks = source.tasks.clone();
    for task in &mut expected_tasks {
        task.instructions.example_images.clear();
        task.prelabel_config_ids.clear();
        task.manual_box_guide_migration = None;
    }
    assert_eq!(copied.tasks, expected_tasks);
    for (profile, task_id) in [
        (labello_domain::ExportProfile::UltralyticsYoloDetectV1, "bounding_box:pixel"),
        (labello_domain::ExportProfile::UltralyticsYoloPoseV1, "pose:pixel"),
    ] {
        let options = labello_domain::ExportOptions {
            class_order: None,
            profile,
            classes: BTreeSet::from([labello_domain::ExportClassSelection {
                task_id: task_id.into(), class_id: "pixel".into(),
            }]),
            fallback_split: labello_domain::ExportSplit::Train,
            splits: labello_domain::ExportSplit::all(),
            split_choices: BTreeMap::new(),
        };
        assert_eq!(options.class_mapping(&copied).unwrap(), options.class_mapping(&source).unwrap());
    }
    assert_eq!(copied.image_roots, ["images"]);
    assert!(copied.images.is_empty());
    assert!(copied.migration_history.is_empty());
    assert!(copied.prelabel_configs.is_empty());
    assert!(copied.imbalance.is_none());
    assert_eq!(copied.role_assignments.len(), 1);
    assert_eq!(copied.role_assignments[0].dataset_id, DatasetId::from("copied"));
    assert_eq!(source_repo.load_dataset().await.unwrap(), source);
    let mut edited = copied.clone();
    edited.label_classes[0].name = "Independent".into();
    copied_repo.save_dataset(&edited).await.unwrap();
    assert_eq!(source_repo.load_dataset().await.unwrap(), source);
    let blank = create_with_schema(&app, "blank", None, "admin").await;
    assert_eq!(blank.status(), StatusCode::OK);
    assert!(state.repo(&DatasetId::from("blank")).unwrap().load_dataset().await.unwrap().tasks.is_empty());
}

#[tokio::test]
async fn schema_copy_rejects_unavailable_unauthorized_and_invalid_sources_without_creation() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    for (destination, source, actor, expected) in [
        ("missing-copy", "missing", "admin", StatusCode::NOT_FOUND),
        ("unsafe-copy", "../ds", "admin", StatusCode::BAD_REQUEST),
        ("non-bootstrap", "ds", "reviewer_2", StatusCode::UNAUTHORIZED),
    ] {
        assert_eq!(create_with_schema(&app, destination, Some(source), actor).await.status(), expected);
        assert!(!temp.path().join(destination).exists());
    }
    let repo = state.repo(&DatasetId::from("ds")).unwrap();
    let mut source = repo.load_dataset_config().await.unwrap();
    source.role_assignments.retain(|assignment| assignment.user_id != UserId::from("admin"));
    repo.save_dataset(&source).await.unwrap();
    assert_eq!(create_with_schema(&app, "denied-copy", Some("ds"), "admin").await.status(), StatusCode::UNAUTHORIZED);
    assert!(!temp.path().join("denied-copy").exists());
    source.role_assignments.push(DatasetRoleAssignment { dataset_id: "ds".into(), user_id: "admin".into(), roles: BTreeSet::from([DatasetRole::DataAdmin]), assigned_at: now(), assigned_by: None });
    source.tasks[0].class_ids = vec!["missing-class".into()];
    repo.save_dataset(&source).await.unwrap();
    assert_eq!(create_with_schema(&app, "invalid-copy", Some("ds"), "admin").await.status(), StatusCode::BAD_REQUEST);
    assert!(!temp.path().join("invalid-copy").exists());
}

#[tokio::test]
async fn completed_inspector_filter_requires_every_current_workflow_before_pagination() {
    let temp = tempfile::tempdir().unwrap();
    let api = ApiState::new(temp.path());
    let app = router(api.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    for (name, width) in [("all.png", 2), ("some.png", 3), ("none.png", 4)] {
        upload_test_image(&app, name, &png_bytes(width, 2)).await;
    }
    let repo = api.repo(&DatasetId::from("ds")).unwrap();
    let mut config = repo.load_dataset_config().await.unwrap();
    let first = config.tasks[0].task_id.clone();
    let mut second = config.tasks[0].clone();
    second.task_id = "second".into();
    second.enabled = false;
    config.tasks.push(second.clone());
    repo.save_dataset(&config).await.unwrap();
    let actor = labello_domain::Actor { user_id: "admin".into(), role: DatasetRole::Annotator };
    for image in repo.load_images_index().await.unwrap().images_by_hash.values() {
        for task_id in [first.clone(), second.task_id.clone(), TaskId::from("retired")] {
            let completed = image.file_name == "all.png" && task_id != TaskId::from("retired")
                || image.file_name == "some.png" && task_id == first;
            if completed || task_id == TaskId::from("retired") {
                let mut task_state = labello_domain::TaskState::new(task_id, now());
                if completed { task_state.status = TaskStatus::Completed; }
                repo.append_payload(&image.image_id, &actor, EventPayload::TaskStateChanged { task_state }).await.unwrap();
            }
        }
    }
    for _ in 0..2 {
        for (query, count) in [("status=completed", 1), ("status=completed&taskId=bounding_box%3Apixel", 2), ("status=pending", 3)] {
            let response = app.clone().oneshot(Request::builder().uri(format!("/datasets/ds/images?pageSize=1&{query}"))
                .header("x-test-user-id", "admin").body(Body::empty()).unwrap()).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            let page: Value = serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
            assert_eq!(page["totalItems"], count, "{query}");
            assert_eq!(page["items"].as_array().unwrap().len(), 1);
            if query == "status=completed" { assert_eq!(page["items"][0]["image"]["fileName"], "all.png"); }
        }
    }
    config.tasks.clear();
    repo.save_dataset(&config).await.unwrap();
    let response = app.oneshot(Request::builder().uri("/datasets/ds/images?status=completed")
        .header("x-test-user-id", "admin").body(Body::empty()).unwrap()).await.unwrap();
    let page: Value = serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(page["totalItems"], 0);
}

#[tokio::test]
async fn copied_migration_schema_allows_fresh_skeleton_annotation_and_review() {
    for workflow in [ReviewWorkflow::None, ReviewWorkflow::Approval] {
        let fixture = api_migration_fixture().await;
        let mut source = fixture.repository.load_dataset().await.unwrap();
        source
            .tasks
            .iter_mut()
            .find(|task| task.task_id == fixture.task_id)
            .unwrap()
            .review
            .workflow = workflow.clone();
        fixture.repository.save_dataset(&source).await.unwrap();
        let source_events = fixture
            .repository
            .load_events(&fixture.image_id)
            .await
            .unwrap();
        let response = create_with_schema(&fixture.app, "copied", Some("ds"), "admin").await;
        assert_eq!(response.status(), StatusCode::OK);

        let png = png_bytes(5, 5);
        let image_id = ImageId::from_blake3_hex(blake3::hash(&png).to_hex().as_ref());
        let upload = fixture
            .app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/datasets/copied/uploads?root=uploads/test&ingest=true")
                    .header("x-test-user-id", "admin")
                    .header(
                        header::CONTENT_TYPE,
                        format!("multipart/form-data; boundary={TEST_BOUNDARY}"),
                    )
                    .body(Body::from(multipart_body("fresh.png", &png)))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(upload.status(), StatusCode::OK);
        let admin = fixture.state.create_session("admin".into()).unwrap();
        let task = fixture.task_id.as_str();
        let (target, visit) = display_test_work(
            &fixture.app,
            &admin,
            "copied",
            task,
            "annotation",
            "overview",
        )
        .await;
        assert_eq!(target["item"]["imageId"], image_id.as_str());
        let geometry = json!({"kind":"pose","templateRevision":visit["editor"]["template"]["revision"],"slots":[{"state":"positioned","x":0.5,"y":0.5}]});
        let intent = json!({"kind":"confirm","changes":[{"kind":"add","annotationId":"fresh-pose","classId":"person","geometry":geometry}]});
        let (status,body)=workspace_post(&fixture.app,&admin,"/work/command",json!({"target":target,"expectedRevision":visit["revision"],"operationId":"submit","intent":intent})).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        if workflow == ReviewWorkflow::Approval {
            for variant in ["objects", "overview"] {
                let (target, visit) =
                    display_test_work(&fixture.app, &admin, "copied", task, "review", variant)
                        .await;
                let (status,body)=workspace_post(&fixture.app,&admin,"/work/command",json!({"target":target,"expectedRevision":visit["revision"],"operationId":variant,"intent":{"kind":"approveUnchanged"}})).await;
                assert_eq!(status, StatusCode::OK, "{body}");
            }
        }
        let final_state = fixture
            .state
            .repo(&"copied".into())
            .unwrap()
            .rebuild_image_state(&image_id)
            .await
            .unwrap();
        assert_eq!(
            final_state.task_states[&fixture.task_id].status,
            TaskStatus::Completed
        );
        assert_eq!(final_state.active_annotations().count(), 1);
        assert!(final_state.migration_target_sets.is_empty());
        assert!(final_state.migration_confirmations.is_empty());
        assert_eq!(fixture.repository.load_dataset().await.unwrap(), source);
        assert_eq!(
            fixture
                .repository
                .load_events(&fixture.image_id)
                .await
                .unwrap(),
            source_events
        );
    }
}

#[tokio::test]
async fn d07_stale_admin_form_preserves_the_first_save() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    let path = "/datasets/ds/configuration";
    let (status, mut first) =
        import_json_request(&app, "GET", path, "admin", None, json!(null)).await;
    assert_eq!(status, StatusCode::OK);
    let (_, legacy) = import_json_request(
        &app,
        "GET",
        "/datasets/ds/admin",
        "admin",
        None,
        Value::Null,
    )
    .await;
    let mut second = first.clone();
    first["members"]["worker"] = json!(["reviewer"]);
    first["name"] = json!("First save");
    second["preloadQueueSize"] = json!(3);
    let (status, _) = import_json_request(&app, "PUT", path, "admin", None, first).await;
    assert_eq!(status, StatusCode::OK);
    let (status, saved) = import_json_request(&app, "GET", path, "admin", None, json!(null)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved["name"], "First save");
    assert_eq!(saved["members"]["worker"], json!(["reviewer"]));
    assert_eq!(
        import_json_request(&app, "PUT", "/datasets/ds/admin", "admin", None, legacy)
            .await
            .0,
        StatusCode::CONFLICT
    );
    let (status, _) = import_json_request(&app, "PUT", path, "admin", None, second).await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, after) = import_json_request(&app, "GET", path, "admin", None, json!(null)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(after, saved);
}

#[tokio::test]
async fn configuration_concurrent_admins_commit_one_complete_form() {
    let dir = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(dir.path()));
    create_dataset(&app).await;
    let path = "/datasets/ds/configuration";
    let (_, mut form) = import_json_request(&app, "GET", path, "admin", None, json!(null)).await;
    form["members"]["second"] = json!(["data_admin"]);
    let (status, mut first) = import_json_request(&app, "PUT", path, "admin", None, form).await;
    assert_eq!(status, StatusCode::OK);
    let mut second = first.clone();
    first["name"] = json!("First");
    first["members"]["worker"] = json!(["annotator"]);
    second["name"] = json!("Second");
    second["members"]["worker"] = json!(["reviewer"]);
    let (one, two) = tokio::join!(
        import_json_request(&app, "PUT", path, "admin", None, first),
        import_json_request(&app, "PUT", path, "second", None, second)
    );
    let (winner, loser) = if one.0 == StatusCode::OK {
        (one, two)
    } else {
        (two, one)
    };
    assert_eq!(winner.0, StatusCode::OK);
    assert_eq!(loser.0, StatusCode::CONFLICT);
    assert!(
        loser.1["fieldErrors"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["path"] == "name" && e["code"] == "changed")
    );
    let (_, saved) = import_json_request(&app, "GET", path, "admin", None, json!(null)).await;
    assert_eq!(saved, winner.1);
    assert_eq!(
        saved["members"]["worker"],
        if saved["name"] == "First" {
            json!(["annotator"])
        } else {
            json!(["reviewer"])
        }
    );
}

#[tokio::test]
async fn configuration_field_errors_leave_members_and_config_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(dir.path()));
    create_dataset(&app).await;
    let path = "/datasets/ds/configuration";
    let (_, original) = import_json_request(&app, "GET", path, "admin", None, json!(null)).await;
    for (key, value, code) in [
        ("members", json!({"worker":["data_admin"]}), "selfDemotion"),
        ("members", json!({}), "lastAdmin"),
        ("maxPendingOverviews", json!("-1"), "outOfRange"),
        ("maxPendingOverviews", json!(-1), "outOfRange"),
        ("maxPendingOverviews", json!("18446744073709551616"), "outOfRange"),
        ("maxPendingOverviews", json!("one"), "invalidValue"),
        ("preloadQueueSize", json!(-1), "outOfRange"),
        ("preloadQueueSize", json!(0), "outOfRange"),
        ("preloadQueueSize", json!(1.5), "invalidValue"),
        ("historyDepth", json!(-1), "outOfRange"),
        ("historyDepth", json!("one"), "invalidValue"),
        ("switchDwell", json!(-1), "outOfRange"),
        ("switchDwell", json!(0), "outOfRange"),
        ("switchDwell", json!(256), "outOfRange"),
        ("switchDwell", json!(33), "outOfRange"),
        ("maxPendingOverviews", json!("0"), "outOfRange"),
        ("maxPendingOverviews", json!("100001"), "outOfRange"),
        (
            "maxPendingOverviews",
            json!(u64::MAX.to_string()),
            "outOfRange",
        ),
        ("preloadQueueSize", json!(201), "outOfRange"),
        ("historyDepth", json!(101), "outOfRange"),
        ("switchDwell", json!("invalid"), "invalidValue"),
    ] {
        let mut form = original.clone();
        form["name"] = json!("Staged");
        form[key] = value;
        let (status, error) = import_json_request(&app, "PUT", path, "admin", None, form).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(
            error["fieldErrors"][0],
            json!({"path":key,"code":code,"params": if code == "outOfRange" {
                let (min, max) = match key {
                    "maxPendingOverviews" => ("1", "100000"),
                    "historyDepth" => ("0", "100"),
                    "preloadQueueSize" => ("1", "200"),
                    "switchDwell" => ("1", "32"),
                    _ => unreachable!(),
                };
                json!({"min":min,"max":max})
            } else { json!({}) }})
        );
        let (_, saved) = import_json_request(&app, "GET", path, "admin", None, json!(null)).await;
        assert_eq!(saved, original);
    }
    // Build the request body directly so the client JSON encoder cannot narrow the integer.
    let mut oversized = original.clone();
    oversized["preloadQueueSize"] = json!("oversized");
    let body = oversized.to_string().replace("\"oversized\"", &"9".repeat(400));
    let response = app.clone().oneshot(
        Request::put(path)
            .header("x-test-user-id", "admin")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body))
            .unwrap(),
    ).await.unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(response_json(response).await["fieldErrors"][0],
        json!({"path":"preloadQueueSize","code":"outOfRange","params":{"min":"1","max":"200"}}));

    let mut form = original;
    for (preload, history, dwell, limit) in [(1, 0, 1, "1"), (200, 100, 32, "100000")] {
        form["preloadQueueSize"] = json!(preload);
        form["historyDepth"] = json!(history);
        form["switchDwell"] = json!(dwell);
        form["maxPendingOverviews"] = json!(limit);
        let (status, saved) = import_json_request(&app, "PUT", path, "admin", None, form).await;
        assert_eq!(status, StatusCode::OK, "{saved}");
        form = saved;
    }

}

#[tokio::test]
async fn configuration_copy_requires_the_previewed_revision() {
    let dir = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(dir.path()));
    create_dataset(&app).await;
    let unpinned = json!({"datasetId":"unpinned","name":"Copy","adminUserId":"admin","schemaSourceDatasetId":"ds"});
    let (status, error) =
        import_json_request(&app, "POST", "/datasets", "admin", None, unpinned).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        error["fieldErrors"][0],
        json!({"path":"sourceRevision","code":"required","params":{}})
    );
    assert!(!dir.path().join("unpinned").exists());
    let preview = "/datasets/ds/schema-preview";
    let (_, source) = import_json_request(&app, "GET", preview, "admin", None, json!(null)).await;
    let path = "/datasets/ds/configuration";
    let (_, mut form) = import_json_request(&app, "GET", path, "admin", None, json!(null)).await;
    form["name"] = json!("Changed");
    assert_eq!(
        import_json_request(&app, "PUT", path, "admin", None, form)
            .await
            .0,
        StatusCode::OK
    );
    let mut copy = json!({"datasetId":"copy","sourceDatasetId":"ds","sourceRevision":source["sourceRevision"],"name":"Copy","adminUserId":"admin"});
    let (status, error) = import_json_request(
        &app,
        "POST",
        "/dataset-schema-copies",
        "admin",
        None,
        copy.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(error["fieldErrors"][0]["code"], "sourceChanged");
    assert!(!dir.path().join("copy").exists());
    let (_, source) = import_json_request(&app, "GET", preview, "admin", None, json!(null)).await;
    copy["sourceRevision"] = source["sourceRevision"].clone();
    assert_eq!(
        import_json_request(&app, "POST", "/dataset-schema-copies", "admin", None, copy)
            .await
            .0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn configuration_save_preserves_retained_review_policy_on_restart() {
    let dir = tempfile::tempdir().unwrap();
    let state = ApiState::new(dir.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    let repo = state.repo(&DatasetId::from("ds")).unwrap();
    let (writer, mut metadata) = repo.config_writer().await.unwrap();
    metadata.tasks[0].review.allow_reviewer_corrections = true;
    writer.commit(&metadata).await.unwrap();
    let path = "/datasets/ds/configuration";
    let (_, mut form) = import_json_request(&app, "GET", path, "admin", None, json!(null)).await;
    assert!(!form.to_string().contains("allowReviewerCorrections"));
    assert!(form.get("imbalance").is_none());
    form["switchDwell"] = json!(32);
    let (status, saved) = import_json_request(&app, "PUT", path, "admin", None, form).await;
    assert_eq!(status, StatusCode::OK);
    let fresh = ApiState::new(dir.path());
    let metadata = fresh.repo(&DatasetId::from("ds")).unwrap().load_dataset_config().await.unwrap();
    assert!(metadata.tasks[0].review.allow_reviewer_corrections);
    assert_eq!(metadata.workflow_queue.switch_dwell, 32);
    let app = router(fresh);
    let (_, read_back) = import_json_request(&app, "GET", path, "admin", None, json!(null)).await;
    assert_eq!(read_back, saved);
    let (status, denied) = import_json_request(&app, "PUT", path, "stranger", None, saved).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(denied["fieldErrors"], json!([]));
}

#[tokio::test]
async fn configuration_rejects_invalid_schema_at_the_edited_field() {
    let dir = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(dir.path()));
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    let path = "/datasets/ds/configuration";
    let (_, original) = import_json_request(&app, "GET", path, "admin", None, Value::Null).await;
    for (pointer, value, field, code) in [
        (
            "/labelClasses/0/color",
            json!("blue"),
            "labelClasses[0].color",
            "classColor.syntax",
        ),
        (
            "/tasks/0/annotationType",
            json!("skeleton"),
            "tasks[0].skeleton",
            "required",
        ),
        (
            "/tasks/0/classIds/0",
            json!("missing"),
            "tasks[0].classIds[0]",
            "unknownClass",
        ),
        (
            "/tasks/0/prelabelConfigIds",
            json!(["missing"]),
            "tasks[0].prelabelConfigIds[0]",
            "unknownModel",
        ),
        (
            "/tasks/0/instructions/exampleImages",
            json!(["../outside"]),
            "tasks[0].instructions.exampleImages[0]",
            "invalidPath",
        ),
        (
            "/tasks/0/instructions/exampleImages",
            json!(["tutorial/a.svg"]),
            "tasks[0].instructions.exampleImages[0]",
            "invalidPath",
        ),
    ] {
        let mut form = original.clone();
        *form.pointer_mut(pointer).unwrap() = value;
        let (status, error) = import_json_request(&app, "PUT", path, "admin", None, form).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let params = if code == "classColor.syntax" { json!({"nearest": "#fc9934"}) } else { json!({}) };
        assert_eq!(
            error["fieldErrors"][0],
            json!({"path":field,"code":code,"params":params})
        );
    }
    let mut form = original.clone();
    form["tasks"][0]["annotationType"] = json!("skeleton");
    form["tasks"][0]["skeleton"] = json!({
        "keypoints":[{"name":"nose","required":true},{"name":"tail","required":false}],
        "edges":[{"from":"nose","to":"tail"},{"from":"tail","to":"nose"}],
        "allowHidden":true,"allowAbsent":false
    });
    let (status, error) = import_json_request(&app, "PUT", path, "admin", None, form).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        error["fieldErrors"][0],
        json!({"path":"tasks[0].skeleton.edges[1]","code":"duplicateEdge","params":{}})
    );
    assert_eq!(
        import_json_request(&app, "GET", path, "admin", None, Value::Null)
            .await
            .1,
        original
    );
}

#[tokio::test]
async fn schema_copy_from_v4_keeps_current_skeleton_without_template_history() {
    let dir = tempfile::tempdir().unwrap();
    let state = ApiState::new(dir.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    let repo = state.repo(&"ds".into()).unwrap();
    let mut metadata = repo.load_dataset().await.unwrap();
    let mut pose = metadata.tasks[0].clone();
    pose.task_id = "skeleton:pixel".into();
    pose.annotation_type = AnnotationType::Skeleton;
    pose.skeleton = Some(SkeletonSpec {
        keypoints: vec![KeypointSpec {
            name: "nose".into(),
            required: true,
        }],
        edges: vec![],
        allow_absent: true,
        allow_hidden: true,
    });
    metadata.tasks.push(pose.clone());
    repo.save_dataset(&metadata).await.unwrap();
    repo.upgrade_v4().await.unwrap();
    repo.activate_v4().await.unwrap();
    let state = ApiState::new(dir.path());
    let app = router(state.clone());
    let (status, preview) = import_json_request(
        &app,
        "GET",
        "/datasets/ds/schema-preview",
        "admin",
        None,
        json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = import_json_request(
        &app,
        "POST",
        "/dataset-schema-copies",
        "admin",
        None,
        json!({
            "datasetId": "copy",
            "sourceDatasetId": "ds",
            "sourceRevision": preview["sourceRevision"],
            "name": "Copy",
            "adminUserId": "admin"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let alternate = create_with_schema(&app, "alternate", Some("ds"), "admin").await;
    assert_eq!(alternate.status(), StatusCode::OK);
    for id in ["copy", "alternate"] {
        let copy = state
            .repo(&id.into())
            .unwrap()
            .load_dataset()
            .await
            .unwrap();
        assert_eq!(copy.schema_version, labello_domain::SCHEMA_VERSION);
        assert_eq!(copy.task(&pose.task_id).unwrap().skeleton, pose.skeleton);
        assert!(copy.pose_templates.is_empty());
    }
    assert!(
        repo.load_dataset()
            .await
            .unwrap()
            .pose_templates
            .contains_key(&pose.task_id)
    );
}

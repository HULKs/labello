#[tokio::test]
async fn config_rejects_retired_review_settings_and_roles() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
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
    let body = to_bytes(admin.into_body(), usize::MAX).await.unwrap();
    let metadata: serde_json::Value = serde_json::from_slice(&body).unwrap();
    for case in 0..5 {
    let mut metadata = metadata.clone();
    match case {
        0 => metadata["tasks"][0]["review"]["workflow"] = json!("independent_agreement"),
        1 => metadata["tasks"][0]["review"]["requiredReviews"] = json!(1),
        2 => {
            metadata["tasks"][0]["enabled"] = json!(false);
            metadata["tasks"][0]["review"]["requiredReviews"] = json!(3);
        }
        3 => metadata["tasks"][0]["review"]["agreementThreshold"] = json!(null),
        _ => metadata["roleAssignments"][0]["roles"] = json!(["data_admin", "adjudicator"]),
    }

    let update = app.clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/datasets/ds/admin")
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "expectedRevision": metadata["expectedRevision"],
                        "name": metadata["name"],
                        "imageRoots": metadata["imageRoots"],
                        "labelClasses": metadata["labelClasses"],
                        "tasks": metadata["tasks"],
                        "roleAssignments": metadata["roleAssignments"],
                        "imbalance": metadata["imbalance"],
                        "prelabelConfigs": metadata["prelabelConfigs"]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(update.status(), if case == 3 { StatusCode::UNPROCESSABLE_ENTITY } else { StatusCode::BAD_REQUEST }, "case {case}");
    }
}

#[tokio::test]
async fn config_rejects_ratio_imbalance_configuration() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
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
    let body = to_bytes(admin.into_body(), usize::MAX).await.unwrap();
    let metadata: serde_json::Value = serde_json::from_slice(&body).unwrap();

    let update = app
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/datasets/ds/admin")
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "expectedRevision": metadata["expectedRevision"],
                        "name": metadata["name"],
                        "imageRoots": metadata["imageRoots"],
                        "labelClasses": metadata["labelClasses"],
                        "tasks": metadata["tasks"],
                        "roleAssignments": metadata["roleAssignments"],
                        "imbalance": {
                            "maxRatio": 2.0,
                            "enforce": true
                        },
                        "prelabelConfigs": metadata["prelabelConfigs"]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(update.status(), StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn config_accepts_only_absolute_completion_windows() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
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
    let body = to_bytes(admin.into_body(), usize::MAX).await.unwrap();
    let metadata: serde_json::Value = serde_json::from_slice(&body).unwrap();

    let update = app
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/datasets/ds/admin")
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "expectedRevision": metadata["expectedRevision"],
                        "name": metadata["name"],
                        "imageRoots": metadata["imageRoots"],
                        "labelClasses": metadata["labelClasses"],
                        "tasks": metadata["tasks"],
                        "roleAssignments": metadata["roleAssignments"],
                        "imbalance": {
                            "maxDifference": 3,
                            "enforce": true
                        },
                        "prelabelConfigs": metadata["prelabelConfigs"]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(update.status(), StatusCode::OK);
    let body = to_bytes(update.into_body(), usize::MAX).await.unwrap();
    let saved: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        saved["imbalance"],
        json!({ "maxDifference": 3, "enforce": true })
    );
}

#[tokio::test]
async fn preload_configuration_is_admin_owned_validated_and_persisted() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    let response = app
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
    let mut config: serde_json::Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(config["preloadQueueSize"], 2);
    for (actor, size, expected) in [
        ("admin", 100, StatusCode::OK),
        ("intruder", 5, StatusCode::UNAUTHORIZED),
        ("other_annotator", 5, StatusCode::UNAUTHORIZED),
        ("admin", 0, StatusCode::BAD_REQUEST),
        (
            "admin",
            labello_domain::MAX_PRELOAD_QUEUE_SIZE + 1,
            StatusCode::BAD_REQUEST,
        ),
    ] {
        config["preloadQueueSize"] = json!(size);
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/datasets/ds/admin")
                    .header("x-test-user-id", actor)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(config.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), expected);
        if expected == StatusCode::OK {
            config = response_json(response).await;
        }
    }
    let reopened = labello_storage::DatasetRepository::new(temp.path().join("ds"));
    assert_eq!(
        reopened
            .load_dataset_config()
            .await
            .unwrap()
            .preload_queue_size,
        100
    );
}

#[tokio::test]
async fn bounding_box_visibility_configuration_is_admin_owned_validated_and_persisted() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    let response = app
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
    let mut config: serde_json::Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(config["boundingBoxVisibility"]["iouThreshold"], json!(0.9));
    for (actor, threshold, expected) in [
        ("admin", 0.95, StatusCode::OK),
        ("intruder", 0.5, StatusCode::UNAUTHORIZED),
        ("other_annotator", 0.5, StatusCode::UNAUTHORIZED),
        ("admin", -0.1, StatusCode::UNPROCESSABLE_ENTITY),
        ("admin", 1.1, StatusCode::UNPROCESSABLE_ENTITY),
    ] {
        config["boundingBoxVisibility"]["iouThreshold"] = json!(threshold);
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/datasets/ds/admin")
                    .header("x-test-user-id", actor)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(config.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), expected);
        if expected == StatusCode::OK {
            config = response_json(response).await;
        }
    }
    let reopened = labello_storage::DatasetRepository::new(temp.path().join("ds"));
    assert_eq!(
        reopened
            .load_dataset_config()
            .await
            .unwrap()
            .bounding_box_visibility.iou_threshold,
        0.95
    );
}

#[tokio::test]
async fn restarted_image_read_returns_replayed_pose_history() {
    let fixture = historical_review(HistoricalCase::Missing).await;
    let log = concat!(
        include_str!("../../../labello-domain/tests/fixtures/mixed-events.jsonl"),
        include_str!("../../../labello-domain/tests/fixtures/pose-v4.jsonl")
    )
    .replace("img_1", fixture.image_id.as_str());
    let path = fixture.repository.events_path(&fixture.image_id);
    std::fs::write(&path, &log).unwrap();
    let cache = fixture.repository.state_path(&fixture.image_id);
    let before = std::fs::read(&cache).ok();
    let app = router(ApiState::new(fixture._temp.path()));
    let state: ImageState =
        serde_json::from_value(load_test_image_state(&app, &fixture.image_id).await).unwrap();
    assert_eq!(state.schema_version, 4);
    assert_eq!(state.current_sequence, 7);
    assert_eq!(
        state.resumed_pose_drafts(&"b".into()).unwrap().unwrap()[0]
            .slots
            .len(),
        4
    );
    assert_eq!(std::fs::read_to_string(path).unwrap(), log);
    assert_eq!(std::fs::read(cache).ok(), before);
}

#[tokio::test]
async fn repeated_admin_repairs_after_v4_activation_replay_every_prefix() {
    let root = tempfile::tempdir().unwrap();
    let state = ApiState::new(root.path());
    let repo = state.repo(&"ds".into()).unwrap();
    let app = router(state);
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "repair.png", &png_bytes(2, 2)).await;
    let mut metadata = repo.load_dataset().await.unwrap();
    let image = metadata.images.keys().next().unwrap().clone();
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
    metadata.tasks.push(pose);
    repo.save_dataset(&metadata).await.unwrap();
    repo.upgrade_v4().await.unwrap();
    repo.activate_v4().await.unwrap();
    let state = ApiState::new(root.path());
    let repo = state.repo(&"ds".into()).unwrap();
    let app = router(state);
    let mut prefixes = Vec::new();
    for (kind, shape) in [
        (
            "bounding_box",
            json!({"x":0.1,"y":0.1,"width":0.5,"height":0.5}),
        ),
        (
            "skeleton",
            json!({"keypoints":[{"name":"nose","state":"visible","point":{"x":0.2,"y":0.4}}]}),
        ),
    ] {
        for index in 0..2 {
            let id = format!("ann_{kind}_{index}");
            let annotation = AnnotationVersion::native(
                id.clone().into(),
                format!("{kind}:pixel").into(),
                "pixel".into(),
                serde_json::from_value(json!(kind)).unwrap(),
                serde_json::from_value(json!({"type":kind,"geometry":shape})).unwrap(),
                "admin".into(),
                now(),
            );
            for payload in [
                json!({"kind":"annotation_version_created","annotation":annotation}),
                json!({"kind":"annotation_version_created","annotation":annotation,"previous_version":1}),
                json!({"kind":"annotation_deleted","annotation_id":id,"version":2}),
            ] {
                append_test_event(&app, &image, payload).await;
                prefixes.push(repo.load_image_state(&image).await.unwrap());
            }
        }
    }
    let events = repo.load_events(&image).await.unwrap();
    assert_eq!(events.len(), prefixes.len());
    for (index, expected) in prefixes.iter().enumerate() {
        assert_eq!(events[index].schema_version, 4);
        let replay = labello_domain::rebuild_state(image.clone(), &events[..=index]).unwrap();
        assert_eq!(&replay, expected);
        assert_eq!(
            blake3::hash(&serde_json::to_vec(&replay).unwrap()),
            blake3::hash(&serde_json::to_vec(expected).unwrap())
        );
        if let Some(labello_domain::PoseFacts::Annotations { assignment_id, .. }) =
            &events[index].pose
        {
            assert!(assignment_id.is_none());
            let mut forged = events[index].clone();
            forged.actor_role = DatasetRole::Annotator;
            let before = labello_domain::rebuild_state(image.clone(), &events[..index]).unwrap();
            assert!(before.clone().apply_event(&forged).is_err());
            if let EventPayload::AnnotationVersionCreated {
                previous_version: Some(_),
                ..
            } = &forged.payload
            {
                let mut changed_pin = events[index].clone();
                if let Some(labello_domain::PoseFacts::Annotations { revisions, .. }) =
                    &mut changed_pin.pose
                {
                    revisions.values_mut().next().unwrap().template_id = "unrelated".into();
                }
                assert!(before.clone().apply_event(&changed_pin).is_err());
            }
        }
    }
}

fn replay_every_prefix(image: &ImageId, events: &[labello_domain::EventLogEntry]) -> ImageState {
    let mut incremental = ImageState::new(image.clone());
    for (index, event) in events.iter().enumerate() {
        incremental.apply_event(event).unwrap();
        let replay = labello_domain::rebuild_state(image.clone(), &events[..=index]).unwrap();
        assert_eq!(replay, incremental);
        assert_eq!(
            blake3::hash(&serde_json::to_vec(&replay).unwrap()),
            blake3::hash(&serde_json::to_vec(&incremental).unwrap())
        );
    }
    incremental
}

#[tokio::test]
async fn conversion_admission_and_activity_require_current_dataset_admin() {
    let f = api_migration_fixture().await;
    let mut input: Value = serde_json::from_str(include_str!(
        "../../../labello-contract/tests/fixtures/start-conversion.json"
    ))
    .unwrap();
    for (route, body) in [
        ("/jobs/conversion/dry-run", &input["task"]),
        ("/jobs/conversion", &input),
    ] {
        assert_eq!(
            import_json_request(&f.app, "POST", route, "annotator", None, body.clone())
                .await
                .0,
            StatusCode::UNAUTHORIZED
        );
    }
    let (status, preview) = import_json_request(
        &f.app,
        "POST",
        "/jobs/conversion/dry-run",
        "admin",
        None,
        input["task"].clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(preview["blockerCodes"], json!(["upgradeRequired"]));
    assert_eq!(
        preview["blockers"],
        json!([{"ineligible":"Upgrade the dataset to v4 before converting a task"}])
    );
    f.repository.upgrade_v4().await.unwrap();
    f.repository.activate_v4().await.unwrap();
    let state = ApiState::new(f._temp.path());
    let app = router(state.clone());
    let (status, preview) = import_json_request(
        &app,
        "POST",
        "/jobs/conversion/dry-run",
        "admin",
        None,
        input["task"].clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(preview["pending"], 2);
    let (status, error) = import_json_request(&app,"POST","/jobs/conversion","admin",None,input.clone()).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(error["fieldErrors"][0]["code"], "staleRevision");
    input["revision"] = preview["revision"].clone();
    let (status, job) = import_json_request(
        &app,
        "POST",
        "/jobs/conversion",
        "admin",
        None,
        input.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(job["kind"], "conversion");
    state.shutdown_conversions().await;
    let id = job["id"].as_str().unwrap();
    for path in [format!("/jobs/{id}"), format!("/jobs/{id}/diagnostics")] {
        assert_eq!(
            import_json_request(&app, "GET", &path, "reviewer_1", None, Value::Null)
                .await
                .0,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            import_json_request(&app, "GET", &path, "admin", None, Value::Null)
                .await
                .0,
            StatusCode::OK
        );
    }
    let (_, retry) =
        import_json_request(&app, "POST", "/jobs/conversion", "admin", None, input).await;
    assert_eq!(retry["id"], id);
    assert_eq!(retry["outcome"], "completed");
}

#[tokio::test]
async fn v4_admin_pose_configuration_pins_new_work_and_preserves_history() {
    check_revised_pose_target(false).await;
    check_revised_pose_target(true).await;
}

async fn check_revised_pose_target(remove: bool) {
    let f = api_migration_fixture().await;
    f.repository.upgrade_v4().await.unwrap();
    f.repository.activate_v4().await.unwrap();
    let current = ApiState::new(f._temp.path());
    let app = router(current.clone());
    let path = "/datasets/ds/configuration";
    let (_, mut form) = import_json_request(&app, "GET", path, "admin", None, Value::Null).await;
    let tasks = form["tasks"].as_array_mut().unwrap();
    let mut pose = tasks
        .iter()
        .find(|t| t["annotationType"] == "skeleton")
        .unwrap()
        .clone();
    pose["taskId"] = json!("new-pose");
    pose["manualBoxGuideMigration"] = Value::Null;
    pose["skeleton"]["keypoints"] = json!([{"name":"nose","required":false},{"name":"tail","required":false},{"name":"foot","required":false}]);
    let index = tasks.len();
    tasks.push(pose);
    let (status, saved) = import_json_request(&app, "PUT", path, "admin", None, form).await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    let worker = test_session(&current, "annotator".into());
    let (reservation, _) =
        display_test_work(&app, &worker, "ds", "new-pose", "annotation", "overview").await;
    for remove in [false, true] {
        let mut edited = saved.clone();
        if remove {
            edited["tasks"].as_array_mut().unwrap().pop();
        } else {
            edited["tasks"][index]["skeleton"]["edges"] = json!([]);
            edited["tasks"][index]["skeleton"]["keypoints"][0]["name"] = json!("changed");
        }
        let (status, error) = import_json_request(&app, "PUT", path, "admin", None, edited).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
        assert_eq!(error["fieldErrors"][0]["code"], "pinnedTemplate");
    }
    let path = "/datasets/ds/configuration/templates/new-pose";
    upload_test_image(&app, "prior.png", &png_bytes(7, 9)).await;
    let metadata = f.repository.load_dataset().await.unwrap();
    let old_image = metadata
        .images
        .keys()
        .find(|image| *image != &f.image_id)
        .unwrap()
        .clone();
    let task = metadata.task(&"new-pose".into()).unwrap();
    let old_pose = AnnotationVersion::native(
        "prior-pose".into(),
        task.task_id.clone(),
        task.class_ids[0].clone(),
        AnnotationType::Skeleton,
        serde_json::from_value(json!({"type":"skeleton","geometry":{"keypoints":[
            {"name":"nose","state":"visible","point":{"x":0.2,"y":0.4}},
            {"name":"tail","state":"hidden","point":{"x":0.5,"y":0.6}},
            {"name":"foot","state":"absent","point":null}
        ]}}))
        .unwrap(),
        "admin".into(),
        now(),
    );
    append_test_event(
        &app,
        &old_image,
        json!({"kind":"annotation_version_created","annotation":old_pose}),
    )
    .await;
    let old_events = f.repository.load_events(&old_image).await.unwrap();
    let (status, before) = import_json_request(&app, "GET", path, "admin", None, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    let history = f.repository.load_events(&f.image_id).await.unwrap();
    let mut layout = before["history"]["revisions"][0]["layout"].clone();
    layout["keypoints"] = json!([{"name":"tail","required":false},{"name":"ear","required":false},{"name":"snout","required":false}]);
    let change = json!({"expectedRevision":before["expectedRevision"],"expectedPin":before["currentPin"],
        "change":{"kind":"revision","layout":layout,"previous":{"nose":{"kind":"keep","slot":"snout"},"tail":{"kind":"keep","slot":"tail"},"foot":{"kind":"drop"}},"added":["ear"],"presentation":{}}});
    let state = ApiState::new(f._temp.path());
    let session = state.create_session(UserId::from("admin")).unwrap();
    let without_csrf = production_router(state)
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(path)
                .header(
                    header::COOKIE,
                    format!("labello_session={}", session.cookie),
                )
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(change.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(without_csrf.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(response_json(without_csrf).await["code"], "csrfFailure");
    let mut wrong_pin = change.clone();
    wrong_pin["expectedPin"]["revision"] = "0".repeat(64).into();
    let (status, error) = import_json_request(&app, "PUT", path, "admin", None, wrong_pin).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(error["fieldErrors"][0]["path"], "expectedPin");
    for (method, body) in [("GET", Value::Null), ("PUT", change.clone())] {
        let (status, error) =
            import_json_request(&app, method, path, "annotator", None, body).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(error["code"], "forbidden");
    }
    let mut wrong = change.clone();
    wrong["change"]["added"] = json!([]);
    assert_eq!(
        import_json_request(&app, "PUT", path, "admin", None, wrong)
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    let apply = || import_json_request(&app, "PUT", path, "admin", None, change.clone());
    let (first, second) = tokio::join!(apply(), apply());
    let (winner, stale) = if first.0 == StatusCode::OK {
        (first, second)
    } else {
        (second, first)
    };
    assert_eq!(winner.0, StatusCode::OK);
    assert_eq!(stale.0, StatusCode::CONFLICT);
    let saved = winner.1;
    assert_eq!(
        saved["history"]["revisions"][0],
        before["history"]["revisions"][0]
    );
    assert_eq!(
        saved["history"]["mappings"][0]["from"],
        before["currentPin"]
    );
    assert_eq!(saved["history"]["mappings"][0]["to"], saved["currentPin"]);
    assert_eq!(
        import_json_request(&app, "PUT", path, "admin", None, change)
            .await
            .0,
        StatusCode::CONFLICT
    );
    let display = json!({"expectedRevision":saved["expectedRevision"],"expectedPin":saved["currentPin"],
        "change":{"kind":"presentation","presentation":{"ear":{"label":"Ear","color":"#11AA44","description":"Optional"}}}});
    let (status, updated) = import_json_request(&app, "PUT", path, "admin", None, display).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["currentPin"], saved["currentPin"]);
    assert_eq!(
        updated["history"]["revisions"],
        saved["history"]["revisions"]
    );
    assert!(f.repository.load_events(&f.image_id).await.unwrap() == history);
    upload_test_image(&app, "fresh.png", &png_bytes(11, 7)).await;
    let (status, fresh) = workspace_post(&app,&worker,"/work/acquire",
        json!({"selection":{"workspaceToken":reservation["workspaceToken"],"datasetId":"ds","taskId":"new-pose","kind":"annotation","variant":"overview"},"excludedAssignmentIds":[reservation["item"]["assignmentId"]]})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(fresh["outcome"], "claimed");
    assert_ne!(
        fresh["item"]["assignmentId"],
        reservation["item"]["assignmentId"]
    );
    let old_state = f.repository.rebuild_image_state(&old_image).await.unwrap();
    let pin = &old_state.pose_history.as_ref().unwrap().annotations[&old_pose.annotation_id][&1];
    assert_eq!(
        serde_json::to_value(pin.pin().unwrap()).unwrap(),
        before["currentPin"]
    );
    assert_eq!(pin.layout.keypoints.len(), 3);
    assert_eq!(pin.layout.keypoints[0].name, "nose");
    assert_eq!(
        old_state
            .current_annotation(&old_pose.annotation_id)
            .unwrap()
            .geometry,
        old_pose.geometry
    );
    let events = f.repository.load_events(&old_image).await.unwrap();
    assert!(events.starts_with(&old_events));
    assert_eq!(replay_every_prefix(&old_image, &events), old_state);
    let state = ApiState::new(f._temp.path());
    let session = state.create_session("annotator".into()).unwrap();
    let real = production_router(state);
    let (status, tab) = workspace_post(&real, &session, "/workspaces", Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    let selection = json!({"workspaceToken":tab["workspaceToken"], "datasetId":"ds", "taskId":"new-pose", "kind":"annotation","variant":"objects"});
    let (status, next) = workspace_post(
        &real,
        &session,
        "/work/acquire",
        json!({"selection":selection}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(next["outcome"], "claimed");
    let item = &next["item"];
    assert_eq!(item["imageId"], old_image.as_str());
    let (status, displayed) = workspace_post(
        &real,
        &session,
        "/work/display",
        annotation_target(&selection, item),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let annotation = displayed["editor"]["annotations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["annotationId"] == old_pose.annotation_id.as_str())
        .unwrap();
    assert!(
        annotation["geometry"]["templateRevision"] == before["currentPin"]["revision"],
        "historical annotation projected under another revision"
    );
    assert_eq!(
        displayed["editor"]["template"]["keypoints"],
        json!(["tail", "ear", "snout"])
    );
    assert_eq!(
        displayed["editor"]["historicalTemplates"][0]["keypoints"],
        json!(["nose", "tail", "foot"])
    );
    assert_eq!(annotation["geometry"]["slots"][0]["state"], "positioned");
    assert_eq!(annotation["geometry"]["slots"][1]["state"], "occluded");
    assert_eq!(annotation["geometry"]["slots"][2]["state"], "absent");
    let target = annotation_target(&selection, item);
    let command = async |revision: &Value, id: &str, intent: Value| {
        workspace_post(
            &real,
            &session,
            "/work/command",
            json!({"target":target,"expectedRevision":revision,"operationId":id,"intent":intent}),
        )
        .await
    };
    let mut geometry = annotation["geometry"].clone();
    geometry["slots"][0]["x"] = json!(0.75);
    let mut wrong = geometry.clone();
    wrong["templateRevision"] = updated["currentPin"]["revision"].clone();
    assert_eq!(
        command(
            &displayed["revision"],
            "wrong-layout",
            json!({"kind":"saveDraft","draft":{"kind":"object","geometry":wrong}})
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        command(
            &displayed["revision"],
            "save-pose",
            json!({"kind":"saveDraft","draft":{"kind":"object","geometry":geometry}})
        )
        .await
        .0,
        StatusCode::OK
    );
    let (status, reloaded) = workspace_post(&real, &session, "/work/display", target.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reloaded["editor"]["draft"]["geometry"], geometry);
    let change = if remove {
        json!({"kind":"remove","expectedVersion":1,"annotationId":old_pose.annotation_id})
    } else {
        json!({"kind":"edit","expectedVersion":1,"annotationId":old_pose.annotation_id,"geometry":geometry})
    };
    let (status, outcome) = command(
        &reloaded["revision"],
        "confirm-pose",
        json!({"kind":"confirm","changes":[change]}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(outcome["outcome"], "confirmed");
    let durable = f.repository.rebuild_image_state(&old_image).await.unwrap();
    let versions = &durable.pose_history.as_ref().unwrap().annotations[&old_pose.annotation_id];
    let changed = durable.current_annotation(&old_pose.annotation_id).unwrap();
    assert_eq!(changed.origin, old_pose.origin);
    assert_eq!(changed.deleted, remove);
    assert_eq!(versions[&1], *pin);
    if remove {
        assert_eq!(versions.len(), 1);
        assert_eq!(changed.geometry, old_pose.geometry);
    } else {
        assert_eq!(versions[&1], versions[&2]);
        let nose = &changed.geometry.as_skeleton().unwrap().keypoints[0];
        assert_eq!(nose.name, "nose");
        assert_eq!(nose.point.unwrap().x, 0.75);
    }
    assert_eq!(
        replay_every_prefix(
            &old_image,
            &f.repository.load_events(&old_image).await.unwrap()
        ),
        durable
    );
    for (item, expected) in [(&reservation["item"], before), (&fresh["item"], updated)] {
        let image = ImageId::from(item["imageId"].as_str().unwrap());
        let id = labello_domain::AssignmentId::from(item["assignmentId"].as_str().unwrap());
        let state = f.repository.rebuild_image_state(&image).await.unwrap();
        let pin = state.pose_history.unwrap().assignments[&id].pin().unwrap();
        assert_eq!(serde_json::to_value(pin).unwrap(), expected["currentPin"]);
    }
}

#[tokio::test]
async fn disabled_pose_template_checks_selected_model_shape_without_enabling_execution() {
    use labello_domain::{
        ModelSpec, OutputProcessing, PrelabelConfig, PrelabelExecution, YoloModelSpec,
    };
    let f = api_migration_fixture().await;
    let mut metadata = f.repository.load_dataset().await.unwrap();
    let mut task = metadata.tasks[1].clone();
    task.task_id = "disabled-pose".into();
    task.enabled = false;
    task.manual_box_guide_migration = None;
    task.skeleton
        .as_mut()
        .unwrap()
        .keypoints
        .push(KeypointSpec {
            name: "tail".into(),
            required: false,
        });
    task.prelabel_config_ids.push("pose-model".into());
    let config = PrelabelConfig {
        config_id: "pose-model".into(),
        name: "Pose model".into(),
        model: ModelSpec {
            model_id: "pose".into(),
            display_name: "Pose".into(),
            version: None,
            location: "pose.onnx".into(),
        },
        execution: PrelabelExecution::ServerSide { command: vec![] },
        output_processing: OutputProcessing {
            confidence_threshold: 0.25,
            suppress_overlaps_iou: None,
        },
        available_to_annotators: true,
        yolo: Some(YoloModelSpec {
            input_size: 320,
            class_ids: vec![Some("person".into())],
            keypoints: vec!["nose".into(), "tail".into()],
            ..Default::default()
        }),
    };
    assert!(config.validate_for_task(&task).is_err());
    metadata.tasks.push(task);
    metadata.prelabel_configs.push(config);
    f.repository.save_dataset(&metadata).await.unwrap();
    f.repository.upgrade_v4().await.unwrap();
    f.repository.activate_v4().await.unwrap();
    let app = router(ApiState::new(f._temp.path()));
    let path = "/datasets/ds/configuration/templates/disabled-pose";
    let (status, before) = import_json_request(&app, "GET", path, "admin", None, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    let mut layout = before["history"]["revisions"][0]["layout"].clone();
    layout["edges"] = json!([{"from":"nose","to":"tail"}]);
    let mut change = json!({"expectedRevision":before["expectedRevision"],"expectedPin":before["currentPin"],"change":{"kind":"revision","layout":layout,"previous":{"nose":{"kind":"keep","slot":"nose"},"tail":{"kind":"keep","slot":"tail"}},"added":[],"presentation":{}}});
    let (status, saved) =
        import_json_request(&app, "PUT", path, "admin", None, change.clone()).await;
    assert_eq!(status, StatusCode::OK, "compatible edge change");
    change["expectedRevision"] = saved["expectedRevision"].clone();
    change["expectedPin"] = saved["currentPin"].clone();
    change["change"]["layout"]["keypoints"]
        .as_array_mut()
        .unwrap()
        .reverse();
    let (status, error) = import_json_request(&app, "PUT", path, "admin", None, change).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error["fieldErrors"][0]["code"], "incompatibleModel");
    let metadata = f.repository.load_dataset().await.unwrap();
    assert!(!metadata.task(&"disabled-pose".into()).unwrap().enabled);
    assert_eq!(
        metadata.pose_templates[&TaskId::from("disabled-pose")]
            .revisions
            .len(),
        2
    );
}

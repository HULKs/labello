async fn seed_box_object(
    app: &axum::Router,
    repo: &labello_storage::DatasetRepository,
    width: u32,
) {
    upload_test_image(app, &format!("box-{width}.png"), &png_bytes(width, 2)).await;
    let index = repo.load_images_index().await.unwrap();
    let image = index
        .images_by_hash
        .values()
        .find(|image| image.file_name == format!("box-{width}.png"))
        .unwrap();
    let actor = Actor {
        user_id: "admin".into(),
        role: DatasetRole::Annotator,
    };
    let annotation = AnnotationVersion::native(
        "box".into(),
        "bounding_box:pixel".into(),
        "pixel".into(),
        AnnotationType::BoundingBox,
        AnnotationGeometry::BoundingBox(BoundingBox {
            x: 0.1,
            y: 0.1,
            width: 0.5,
            height: 0.5,
        }),
        actor.user_id.clone(),
        now(),
    );
    repo.append_payload(
        &image.image_id,
        &actor,
        EventPayload::AnnotationVersionCreated {
            annotation,
            previous_version: None,
            reason: None,
        },
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn box_object_reacquisition_after_config_change() {
    for (rename, prefetch) in [(true, false), (true, true), (false, true)] {
        let temp = tempfile::tempdir().unwrap();
        let state = ApiState::new(temp.path());
        let app = router(state.clone());
        create_dataset(&app).await;
        configure_pixel_task(&app).await;
        let repo = state.repo(&"ds".into()).unwrap();
        seed_box_object(&app, &repo, 2).await;
        let mut config = repo.load_dataset_config().await.unwrap();
        config.preload_queue_size = 1;
        repo.save_dataset(&config).await.unwrap();
        let acquire = "/work/box-objects/acquire";
        let mut request = json!({"datasetId":"ds", "taskId":"bounding_box:pixel", "prefetch":true});
        let (status, first) =
            import_json_request(&app, "POST", acquire, "admin", None, request.clone()).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(first["outcome"], "claimed");

        let target = |claim: &Value| {
            json!({
                "datasetId": "ds",
                "taskId": claim["taskId"],
                "imageId": claim["imageId"],
                "assignmentId": claim["assignmentId"],
            })
        };
        let display = "/work/box-objects/display";
        if rename {
            let mut task = serde_json::to_value(&config.tasks[0]).unwrap();
            task["name"] = json!("Renamed pixel task");
            let (status, _) =
                import_json_request(&app, "POST", "/datasets/ds/tasks", "admin", None, task).await;
            assert_eq!(status, StatusCode::OK);
            let (status, _) =
                import_json_request(&app, "POST", display, "admin", None, target(&first)).await;
            assert_eq!(status, StatusCode::CONFLICT);
        } else {
            config.preload_queue_size = 2;
            repo.save_dataset(&config).await.unwrap();
        }
        request["prefetch"] = json!(prefetch);
        let (status, next) =
            import_json_request(&app, "POST", acquire, "admin", None, request).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(next["outcome"], "claimed");
        if rename {
            assert_ne!(next["assignmentId"], first["assignmentId"]);
            let state = repo
                .load_image_state(&ImageId::from(first["imageId"].as_str().unwrap()))
                .await
                .unwrap();
            let old = state
                .assignments
                .iter()
                .find(|a| a.assignment_id.as_str() == first["assignmentId"].as_str().unwrap())
                .unwrap();
            assert_eq!(old.status, labello_domain::AssignmentStatus::Cancelled);
        } else {
            assert_eq!(next["assignmentId"], first["assignmentId"]);
        }
        let (status, _) =
            import_json_request(&app, "POST", display, "admin", None, target(&next)).await;
        assert_eq!(status, StatusCode::OK);
    }
}

#[tokio::test]
async fn d05_item_prefetch_distinguishes_balance_denial_from_empty() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    let repo = state.repo(&"ds".into()).unwrap();
    let mut config = repo.load_dataset_config().await.unwrap();
    let mut peer = config.tasks[0].clone();
    peer.task_id = "peer".into();
    config.tasks.push(peer);
    config.preload_queue_size = 2;
    config.imbalance = Some(labello_domain::ImbalanceConfig {
        enforce: true,
        max_difference: 1,
    });
    repo.save_dataset(&config).await.unwrap();
    let claim = json!({"datasetId":"ds", "taskId":"bounding_box:pixel", "prefetch":true});
    let foreground = json!({"datasetId":"ds", "taskId":"bounding_box:pixel"});
    let path = "/work/box-objects/acquire";
    config.tasks[0].enabled = false;
    repo.save_dataset(&config).await.unwrap();
    for request in [&foreground, &claim] {
        let (status, denied) =
            import_json_request(&app, "POST", path, "admin", None, request.clone()).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            denied,
            json!({"outcome":"blocked","reason":"workflowDisabled"})
        );
    }
    config.tasks[0].enabled = true;
    repo.save_dataset(&config).await.unwrap();
    let (status, empty) =
        import_json_request(&app, "POST", path, "admin", None, claim.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(empty, json!({"outcome":"empty"}));
    assert_eq!(
        import_json_request(&app, "POST", path, "admin", None, foreground.clone())
            .await
            .1,
        empty
    );
    for width in [2, 3] {
        seed_box_object(&app, &repo, width).await;
    }
    let (status, first) =
        import_json_request(&app, "POST", path, "admin", None, claim.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["outcome"], "claimed");
    assert_eq!(
        import_json_request(&app, "POST", path, "admin", None, foreground.clone())
            .await
            .1,
        first
    );
    let mut next = claim.clone();
    next["excludedAssignmentIds"] = json!([first["assignmentId"]]);
    let (status, blocked) =
        import_json_request(&app, "POST", path, "admin", None, next.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        blocked,
        json!({"outcome":"blocked","reason":"imbalanceLimit"})
    );
    config.imbalance = None;
    repo.save_dataset(&config).await.unwrap();
    let (_, second) = import_json_request(&app, "POST", path, "admin", None, next).await;
    assert_eq!(second["outcome"], "claimed");
    assert_ne!(first["imageId"], second["imageId"]);
    let (_, waiting) =
        import_json_request(&app, "POST", path, "other_annotator", None, claim.clone()).await;
    assert_eq!(waiting, json!({"outcome":"retryLater"}));
    assert_eq!(
        import_json_request(&app, "POST", path, "other_annotator", None, foreground)
            .await
            .1,
        waiting
    );
    let (status, mut error) =
        import_json_request(&app, "POST", path, "reviewer_2", None, claim).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    let image = ImageId::from(first["imageId"].as_str().unwrap());
    let assignment = labello_domain::AssignmentId::from(first["assignmentId"].as_str().unwrap());
    let before = repo.load_events(&image).await.unwrap();
    let request = Request::builder()
        .uri("/datasets/ds/work-items/availability?kind=annotation")
        .header("x-test-user-id", "admin")
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        app.clone().oneshot(request).await.unwrap().status(),
        StatusCode::OK
    );
    assert_eq!(before, repo.load_events(&image).await.unwrap());
    assert!(
        !repo
            .load_image_state(&image)
            .await
            .unwrap()
            .workflow_seen
            .contains_key(&assignment)
    );
    let target = json!({"datasetId":"ds", "taskId":first["taskId"], "imageId":first["imageId"], "assignmentId":first["assignmentId"]});
    let (status, display) = import_json_request(
        &app,
        "POST",
        "/work/box-objects/display",
        "admin",
        None,
        target.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        repo.load_image_state(&image)
            .await
            .unwrap()
            .workflow_seen
            .contains_key(&assignment)
    );
    let mut command =
        json!({"target":target,"operationId":"confirm-1","expectedRevision":display["revision"]});
    let (_, refreshed) = import_json_request(
        &app,
        "POST",
        "/work/box-objects/display",
        "admin",
        None,
        target,
    )
    .await;
    let confirm = "/work/box-objects/confirm";
    let (status, mut conflict) =
        import_json_request(&app, "POST", confirm, "admin", None, command.clone()).await;
    assert_eq!(status, StatusCode::CONFLICT);
    command["expectedRevision"] = refreshed["revision"].clone();
    let (status, receipt) =
        import_json_request(&app, "POST", confirm, "admin", None, command.clone()).await;
    assert_eq!(status, StatusCode::OK);
    let committed = repo.load_events(&image).await.unwrap();
    std::fs::remove_file(repo.state_path(&image)).unwrap();
    let restarted = router(ApiState::new(temp.path()));
    let (status, duplicate) =
        import_json_request(&restarted, "POST", confirm, "admin", None, command.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(receipt, duplicate);
    assert_eq!(
        import_json_request(
            &restarted,
            "POST",
            confirm,
            "other_annotator",
            None,
            command.clone()
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    command["operationId"] = json!("different");
    assert_eq!(
        import_json_request(&restarted, "POST", confirm, "admin", None, command)
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(committed, repo.load_events(&image).await.unwrap());

    // Replace only values minted per run before comparing the recorded wire examples.
    let mut claimed = first;
    assert!(!claimed["assignmentId"].as_str().unwrap().is_empty());
    assert_eq!(claimed["revision"].as_str().unwrap().len(), 64);
    claimed["revision"] = json!("0".repeat(64));
    claimed["assignmentId"] = json!("assignment-1");
    let mut duplicate = duplicate;
    assert!(duplicate["eventId"].as_str().unwrap().starts_with("evt_"));
    duplicate["eventId"] = json!("evt_example");
    for envelope in [&mut conflict, &mut error] {
        assert!(!envelope["requestId"].as_str().unwrap().is_empty());
        envelope["requestId"] = json!("request-1");
    }
    let samples = json!({ "claimed":claimed, "empty":empty, "blocked":blocked, "retryLater":waiting, "conflict":conflict, "duplicateReceipt":duplicate, "errorEnvelope":error });
    let recorded: Value = serde_json::from_str(include_str!(
        "../../../labello-contract/fixtures/box-object-responses.json"
    ))
    .unwrap();
    assert_eq!(samples, recorded);
}

#[tokio::test]
async fn box_object_cookie_csrf_failure_uses_contract_envelope() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    create_dataset(&router(state.clone())).await;
    let session = state.create_session("admin".into()).unwrap();
    let app = production_router(state);
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/work/box-objects/acquire")
                .header(
                    header::COOKIE,
                    format!("labello_session={}", session.cookie),
                )
                .header("x-request-id", "csrf-check")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(response.headers()["x-request-id"], "csrf-check");
    assert_eq!(
        response_json(response).await,
        json!({"code":"csrfFailure","message":"Request verification failed","fieldErrors":[],"requestId":"csrf-check"})
    );
}

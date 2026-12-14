#[tokio::test]
async fn background_preparation_leaves_model_free_sources_for_the_exact_claim() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "work.png", &png_bytes(20, 20)).await;
    std::fs::create_dir(temp.path().join("unrelated")).unwrap();
    state.maintain_workflow_prelabels().await.unwrap();
    let repo = state.repo(&"ds".into()).unwrap();
    let metadata = repo.load_dataset().await.unwrap();
    let image = metadata.images.keys().next().unwrap();
    let prepared = repo.load_image_state(image).await.unwrap();
    assert!(prepared.workflow_preparations.is_empty());
    assert!(prepared.assignments.is_empty());
    state.maintain_workflow_prelabels().await.unwrap();
    assert_eq!(repo.load_image_state(image).await.unwrap(), prepared);
    let session = state.create_session("admin".into()).unwrap();
    display_test_work(
        &app,
        &session,
        "ds",
        "bounding_box:pixel",
        "annotation",
        "overview",
    )
    .await;
    let claimed = repo.load_image_state(image).await.unwrap();
    assert_eq!(
        claimed.workflow_preparations[&TaskId::from("bounding_box:pixel")].status,
        labello_domain::WorkflowPreparationStatus::Ready
    );
}

#[tokio::test]
async fn availability_reads_do_not_prepare_or_write_dataset_work() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "work.png", &png_bytes(20, 20)).await;
    let repo = state.repo(&"ds".into()).unwrap();
    let metadata = repo.load_dataset().await.unwrap();
    let image = metadata.images.keys().next().unwrap();
    let before = repo.load_events(image).await.unwrap();
    let session = state.create_session("admin".into()).unwrap();
    let (_, tab) = workspace_post(&app, &session, "/workspaces", Value::Null).await;
    for kind in ["annotation", "review"] {
        let selection = json!({"datasetId":"ds","taskId":"bounding_box:pixel","kind":kind,"variant":"overview","workspaceToken":tab["workspaceToken"]});
        assert_eq!(
            workspace_post(
                &app,
                &session,
                "/work/queue-choices",
                json!({"selection":selection})
            )
            .await
            .0,
            StatusCode::OK
        );
    }
    assert_eq!(
        repo.load_events(image).await.unwrap(),
        before,
        "GET availability must not reconcile every image"
    );
}

async fn workspace_post(
    app: &axum::Router,
    session: &crate::session::SessionTokens,
    path: &str,
    body: Value,
) -> (StatusCode, Value) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(path)
                .header(
                    header::COOKIE,
                    format!("labello_session={}", session.cookie),
                )
                .header(crate::csrf::HEADER, &session.csrf)
                .header("idempotency-key", "workspace-test")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    (status, response_json(response).await)
}

#[tokio::test]
async fn d06_leaving_unused_tab_preserves_own_other_tab_reservation() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "one.png", &png_bytes(2, 2)).await;
    let session = state.create_session("admin".into()).unwrap();
    let mut selections = Vec::new();
    for _ in 0..2 {
        let (status, tab) = workspace_post(&app, &session, "/workspaces", Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        selections.push(json!({"datasetId":"ds","taskId":"bounding_box:pixel","kind":"annotation","variant":"overview","workspaceToken":tab["workspaceToken"]}));
    }
    let claim = json!({"selection":selections[0],"prefetch":true});
    let (status, first) = workspace_post(&app, &session, "/work/acquire", claim.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["item"]["writable"], true);
    assert_eq!(
        workspace_post(&app, &session, "/work/acquire", claim.clone())
            .await
            .1,
        first
    );
    let (status, _) = workspace_post(&app, &session, "/work/leave", selections[1].clone()).await;
    assert_eq!(status, StatusCode::OK);
    let item = &first["item"];
    let id = item["assignmentId"].as_str().unwrap();
    let image = item["imageId"].as_str().unwrap();
    let repo = state.repo(&"ds".into()).unwrap();
    let exact = repo.load_image_state(&image.into()).await.unwrap();
    assert!(
        exact
            .assignments
            .iter()
            .any(|a| a.assignment_id.as_str() == id
                && a.status == labello_domain::AssignmentStatus::Active)
    );
    assert_eq!(
        workspace_post(
            &app,
            &session,
            "/work/acquire",
            json!({"selection":selections[1]})
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    selections[1]["workspaceToken"] = workspace_post(&app, &session, "/workspaces", Value::Null)
        .await
        .1["workspaceToken"]
        .clone();
    let (_, second) = workspace_post(
        &app,
        &session,
        "/work/acquire",
        json!({"selection":selections[1]}),
    )
    .await;
    assert_eq!(second["item"]["writable"], false);
    let target = |selection: &Value, generation: &Value| json!({"workspaceToken":selection["workspaceToken"],"generation":generation,"kind":"annotation","item":{"datasetId":"ds","taskId":item["taskId"],"assignmentId":id,"imageId":image}});
    let old = target(&selections[0], &item["generation"]);
    let other = target(&selections[1], &item["generation"]);
    let attempts = tokio::join!(
        workspace_post(&app, &session, "/work/takeover", other.clone()),
        workspace_post(&app, &session, "/work/takeover", other.clone())
    );
    let (winner, loser) = if attempts.0.0.is_success() {
        attempts
    } else {
        (attempts.1, attempts.0)
    };
    assert_eq!(winner.0, StatusCode::OK);
    assert_eq!(loser.0, StatusCode::CONFLICT);
    for path in ["/work/display", "/work/skip", "/work/release"] {
        assert_eq!(
            workspace_post(&app, &session, path, old.clone()).await.0,
            StatusCode::CONFLICT
        );
    }
    assert_eq!(
        workspace_post(&app, &session, "/work/leave", selections[0].clone())
            .await
            .0,
        StatusCode::OK
    );
    let current = target(&selections[1], &winner.1["generation"]);
    assert_eq!(
        workspace_post(&app, &session, "/work/display", current.clone())
            .await
            .0,
        StatusCode::OK
    );
    // A delayed queue resize or page-hide cleanup must not release an
    // assignment the server has already promoted and displayed.
    assert_eq!(
        workspace_post(&app, &session, "/work/release?unseenOnly=true", current.clone())
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        workspace_post(&app, &session, "/work/display", current.clone()).await.0,
        StatusCode::OK
    );
    let another_session = state.create_session("admin".into()).unwrap();
    assert_eq!(
        workspace_post(&app, &another_session, "/work/display", current.clone())
            .await
            .0,
        StatusCode::FORBIDDEN
    );

    // Reopen the repository with the exact durable state left by an interrupted
    // claim: the event exists, but its private binding was never published.
    let binding = repo.root().join(".labello/workspaces").join(image).join(id);
    std::fs::remove_file(&binding).unwrap();
    let restarted = router(ApiState::new(temp.path()));
    assert_eq!(
        workspace_post(&restarted, &session, "/work/display", current)
            .await
            .0,
        StatusCode::CONFLICT
    );
    selections[0]["workspaceToken"] =
        workspace_post(&restarted, &session, "/workspaces", Value::Null)
            .await
            .1["workspaceToken"]
            .clone();
    let (_, recovered) = workspace_post(
        &restarted,
        &session,
        "/work/acquire",
        json!({"selection":selections[0]}),
    )
    .await;
    assert_eq!(recovered["item"]["writable"], false);
    let missing = target(&selections[0], &recovered["item"]["generation"]);
    let (status, generation) =
        workspace_post(&restarted, &session, "/work/takeover", missing).await;
    assert_eq!(status, StatusCode::OK);
    let repaired = target(&selections[0], &generation["generation"]);
    let mut departure = selections[0].clone();
    departure["transferred"] = json!({id:item["generation"]});
    assert_eq!(
        workspace_post(&restarted, &session, "/work/leave", departure.clone())
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        workspace_post(&restarted, &session, "/work/display", repaired.clone())
            .await
            .0,
        StatusCode::OK
    );
    departure["transferred"][id] = generation["generation"].clone();
    assert_eq!(
        workspace_post(&restarted, &session, "/work/leave", departure)
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        workspace_post(&restarted, &session, "/work/display", repaired)
            .await
            .0,
        StatusCode::CONFLICT
    );
}

fn workspace_digest_count(repo: &labello_storage::DatasetRepository, item: &Value) -> usize {
    let path = repo.root().join(".labello/workspaces")
        .join(item["imageId"].as_str().unwrap())
        .join(item["assignmentId"].as_str().unwrap());
    let binding: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    usize::from(binding["prefetch_request"].is_string())
        + binding["additional_requests"].as_array().map_or(0, Vec::len)
}

#[tokio::test]
async fn workspace_confirmation_survives_restart_and_fences_a_connected_tab() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    let repo = state.repo(&"ds".into()).unwrap();
    seed_box_object(&app, &repo, 2).await;
    let session = state.create_session("admin".into()).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        crate::serve(listener, state, std::future::pending())
            .await
            .unwrap()
    });
    let client = reqwest::Client::new();
    let post = |path: &str, body: Value| {
        client
            .post(format!("{origin}{path}"))
            .header(
                header::COOKIE,
                format!("labello_session={}", session.cookie),
            )
            .header(crate::csrf::HEADER, &session.csrf)
            .json(&body)
            .send()
    };
    let mut tokens = Vec::new();
    for _ in 0..2 {
        let response: Value = post("/workspaces", Value::Null)
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        tokens.push(response["workspaceToken"].clone());
    }
    let claim = |token: &Value| json!({"selection":{"datasetId":"ds","taskId":"bounding_box:pixel","kind":"annotation","variant":"objects","workspaceToken":token}});
    let mut prefetch = claim(&tokens[0]);
    prefetch["prefetch"] = true.into();
    let first: Value = post("/work/acquire", prefetch)
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let item = &first["item"];
    let mut target = json!({"kind":"annotation","item":{"datasetId":"ds","taskId":item["taskId"],"assignmentId":item["assignmentId"],"imageId":item["imageId"]},"workspaceToken":tokens[0],"generation":item["generation"]});
    let old = target.clone();
    let displayed: Value = post("/work/display", old.clone())
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let read_only: Value = post("/work/acquire", claim(&tokens[1]))
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(read_only["item"]["writable"], false);
    target["workspaceToken"] = tokens[1].clone();
    let takeover: Value = post("/work/takeover", target.clone())
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(workspace_digest_count(&repo, item), 0);
    let mut prefetch = claim(&tokens[1]);
    prefetch["prefetch"] = true.into();
    let reused: Value = post("/work/acquire", prefetch).await.unwrap().json().await.unwrap();
    assert_eq!(reused["item"]["assignmentId"], item["assignmentId"]);
    assert_eq!(workspace_digest_count(&repo, item), 1);
    target["generation"] = takeover["generation"].clone();
    let confirm = |target: Value, revision: &Value| json!({"target":target,"operationId":"submit-once","expectedRevision":revision});
    assert_eq!(
        post("/work/confirm", confirm(old, &displayed["revision"]))
            .await
            .unwrap()
            .status(),
        StatusCode::CONFLICT
    );
    let displayed: Value = post("/work/display", target.clone())
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let command = confirm(target, &displayed["revision"]);
    drop(
        post("/work/confirm", command.clone())
            .await
            .unwrap()
            .error_for_status()
            .unwrap(),
    );
    let image: ImageId = item["imageId"].as_str().unwrap().into();
    assert_eq!(workspace_digest_count(&repo, item), 0);
    let committed = repo.load_events(&image).await.unwrap();
    server.abort();
    let restarted = production_router(ApiState::new(temp.path()));
    let (status, receipt) = workspace_post(&restarted, &session, "/work/confirm", command).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(receipt["operationId"], "submit-once");
    assert!(
        committed
            .iter()
            .any(|e| Some(e.event_id.as_str()) == receipt["eventId"].as_str())
    );
    assert_eq!(committed, repo.load_events(&image).await.unwrap());

    let mut samples =
        json!({"claimed":first,"otherTab":read_only,"takeover":takeover,"receipt":receipt});
    for key in ["claimed", "otherTab"] {
        samples[key]["item"]["imageId"] = json!("image-1");
        samples[key]["item"]["editor"]["preview"]["imageId"] = json!("image-1");
        samples[key]["item"]["assignmentId"] = json!("assignment-1");
        samples[key]["item"]["revision"] = json!("0".repeat(64));
    }
    samples["takeover"]["assignmentId"] = json!("assignment-1");
    samples["receipt"]["eventId"] = json!("evt_example");
    assert_eq!(
        samples,
        serde_json::from_str::<Value>(include_str!(
            "../../../labello-contract/fixtures/workspace-responses.json"
        ))
        .unwrap()
    );
}

async fn prefetch_overview_in_new_tab(
    app: &axum::Router,
    session: &crate::session::SessionTokens,
) -> (Value, Value) {
    let (status, tab) = workspace_post(app, session, "/workspaces", Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    let selection = json!({
        "datasetId": "ds",
        "taskId": "bounding_box:pixel",
        "kind": "annotation",
        "variant": "overview",
        "workspaceToken": tab["workspaceToken"]
    });
    let (status, response) = workspace_post(
        app,
        session,
        "/work/acquire",
        json!({"selection": selection, "prefetch": true}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(response["item"]["writable"], true);
    (selection, response["item"].clone())
}

#[tokio::test]
async fn workspace_lost_prefetch_same_request_after_sibling_leave() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "one.png", &png_bytes(2, 2)).await;
    upload_test_image(&app, "two.png", &png_bytes(3, 2)).await;
    let app = production_router(state.clone());
    let session = state.create_session("admin".into()).unwrap();
    let (first_tab, first) = prefetch_overview_in_new_tab(&app, &session).await;
    let (second_tab, second) = prefetch_overview_in_new_tab(&app, &session).await;
    assert_ne!(first["imageId"], second["imageId"]);
    assert_eq!(
        workspace_post(&app, &session, "/work/leave", first_tab)
            .await
            .0,
        StatusCode::OK
    );
    let (s, retry) = workspace_post(
        &app,
        &session,
        "/work/acquire",
        json!({"selection": second_tab, "prefetch": true}),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(
        retry["item"]["assignmentId"], second["assignmentId"],
        "lost claim retry took the newly free earlier image"
    );
    let next_request = json!({
        "selection": second_tab,
        "prefetch": true,
        "excludedAssignmentIds": [second["assignmentId"]]
    });
    let (status, next) = workspace_post(&app, &session, "/work/acquire", next_request).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(next["item"]["imageId"], first["imageId"]);
    assert_eq!(next["item"]["writable"], true);

    // Both leases now belong to this tab. An empty exclusion set still
    // identifies the original prefetch, even when the server starts cold.
    drop(app);
    let app = production_router(ApiState::new(temp.path()));
    let (status, original) = workspace_post(
        &app, &session, "/work/acquire", json!({"selection": second_tab, "prefetch": true}),
    ).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(original["item"]["assignmentId"], second["assignmentId"]);
}

#[tokio::test]
async fn workspace_redisplay_keeps_own_current_lease() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "one.png", &png_bytes(2, 2)).await;
    upload_test_image(&app, "two.png", &png_bytes(3, 2)).await;
    let repo = state.repo(&"ds".into()).unwrap();
    let mut metadata = repo.load_dataset().await.unwrap();
    metadata.workflow_queue.history_depth = 0;
    repo.save_dataset(&metadata).await.unwrap();
    let app = production_router(state.clone());
    let session = state.create_session("admin".into()).unwrap();
    let (first_tab, first) = prefetch_overview_in_new_tab(&app, &session).await;
    let (second_tab, second) = prefetch_overview_in_new_tab(&app, &session).await;
    assert_ne!(first["imageId"], second["imageId"]);

    let target = |tab: &Value, item: &Value| {
        json!({
            "workspaceToken": tab["workspaceToken"], "generation": item["generation"], "kind": "annotation",
            "item": {"datasetId":"ds", "imageId":item["imageId"], "taskId":item["taskId"], "assignmentId":item["assignmentId"]}
        })
    };
    let aa = target(&first_tab, &first);
    let bb = target(&second_tab, &second);
    for t in [&aa, &bb, &aa] {
        let (s, v) = workspace_post(&app, &session, "/work/display", t.clone()).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(v["writable"], true);
    }
    assert_eq!(
        workspace_post(&app, &session, "/work/skip", aa).await.0,
        StatusCode::OK,
        "redisplay returned writable but cancelled the current lease"
    );
}

#[tokio::test]
async fn review_changed_shape_then_identical_retry() {
    for sibling_action in ["leave", "skip", "expiry"] {
        changed_shape_retry_after(sibling_action).await;
    }
}

async fn changed_shape_retry_after(sibling_action: &str) {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let setup = router(state.clone());
    create_dataset(&setup).await;
    configure_pixel_task(&setup).await;
    for i in 2..5 {
        upload_test_image(&setup, &format!("{i}.png"), &png_bytes(i, 2)).await;
    }
    let repo = state.repo(&"ds".into()).unwrap();
    let mut metadata = repo.load_dataset().await.unwrap();
    metadata.preload_queue_size = 4;
    repo.save_dataset(&metadata).await.unwrap();
    let session = state.create_session("admin".into()).unwrap();
    let app = production_router(state);
    let (a, first) = prefetch_overview_in_new_tab(&app, &session).await;
    let (b, second) = prefetch_overview_in_new_tab(&app, &session).await;
    let acquire = |ids: Value| {
        workspace_post(
            &app,
            &session,
            "/work/acquire",
            json!({"selection":b,"prefetch":true,"excludedAssignmentIds":ids}),
        )
    };
    let (s, third) = acquire(json!([second["assignmentId"]])).await;
    assert_eq!(s, StatusCode::OK);
    assert_ne!(third["item"]["assignmentId"], second["assignmentId"]);
    let shape = json!([third["item"]["assignmentId"]]);
    let (s, original) = acquire(shape.clone()).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(original["item"]["writable"], true);
    assert_eq!(original["item"]["assignmentId"], second["assignmentId"]);

    // Remember both earlier shapes even after another request also selects item two.
    let other_shape = json!([first["assignmentId"], third["item"]["assignmentId"]]);
    assert_eq!(
        acquire(other_shape.clone()).await.1["item"]["assignmentId"],
        second["assignmentId"]
    );
    match sibling_action {
        "leave" => assert_eq!(
            workspace_post(&app, &session, "/work/leave", a).await.0,
            StatusCode::OK
        ),
        "skip" => {
            let target = json!({
                "workspaceToken": a["workspaceToken"], "generation": first["generation"], "kind": "annotation",
                "item": {"datasetId":"ds", "imageId":first["imageId"], "taskId":first["taskId"], "assignmentId":first["assignmentId"]}
            });
            assert_eq!(
                workspace_post(&app, &session, "/work/skip", target).await.0,
                StatusCode::OK
            );
        }
        "expiry" => {
            let image = labello_domain::ImageId::from(first["imageId"].as_str().unwrap());
            let mut assignment = repo
                .load_image_state(&image)
                .await
                .unwrap()
                .assignments
                .into_iter()
                .find(|a| a.assignment_id.as_str() == first["assignmentId"].as_str().unwrap())
                .unwrap();
            assignment.expires_at = Some(labello_domain::now() - std::time::Duration::from_secs(1));
            repo.append_payload(
                &image,
                &labello_domain::Actor {
                    user_id: "admin".into(),
                    role: labello_domain::DatasetRole::Annotator,
                },
                labello_domain::EventPayload::AssignmentUpdated { assignment },
            )
            .await
            .unwrap();
        }
        _ => unreachable!(),
    }
    for request in [shape, json!([]), other_shape] {
        let (status, retry) = acquire(request).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(retry["item"]["writable"], true);
        assert_eq!(
            original["item"]["assignmentId"], retry["item"]["assignmentId"],
            "retry after sibling {sibling_action}"
        );
    }
    assert_eq!(workspace_digest_count(&repo, &first), 0);
    let (status, next) = acquire(json!([
        second["assignmentId"],
        third["item"]["assignmentId"]
    ]))
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(next["item"]["imageId"], first["imageId"]);
    assert_eq!(next["item"]["writable"], true);
}

#[tokio::test]
async fn workspace_retry_after_digest_eviction_and_own_expiry() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    for i in 2..4 {
        upload_test_image(&app, &format!("{i}.png"), &png_bytes(i, 2)).await;
    }
    let repo = state.repo(&"ds".into()).unwrap();
    let session = state.create_session("admin".into()).unwrap();
    let app = production_router(state);
    let (sibling, _) = prefetch_overview_in_new_tab(&app, &session).await;
    let (tab, item) = prefetch_overview_in_new_tab(&app, &session).await;
    let acquire = |i: usize| {
        workspace_post(
            &app,
            &session,
            "/work/acquire",
            json!({"selection":tab, "prefetch":true, "excludedAssignmentIds":[format!("unused_{i}")]}),
        )
    };
    for i in 0..12 {
        assert_eq!(
            acquire(i).await.1["item"]["assignmentId"],
            item["assignmentId"]
        );
    }
    assert_eq!(workspace_digest_count(&repo, &item), 8);
    assert_eq!(
        workspace_post(&app, &session, "/work/leave", sibling)
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        acquire(0).await.1["item"]["assignmentId"],
        item["assignmentId"]
    );

    let image: ImageId = item["imageId"].as_str().unwrap().into();
    let mut assignment = repo
        .load_image_state(&image)
        .await
        .unwrap()
        .assignments
        .into_iter()
        .find(|a| a.assignment_id.as_str() == item["assignmentId"].as_str().unwrap())
        .unwrap();
    // Give the lease a short remaining lifetime so the next acquisition observes
    // wall-clock expiry without an intervening terminal event.
    assignment.expires_at = Some(labello_domain::now() + std::time::Duration::from_millis(250));
    repo.append_payload(
        &image,
        &labello_domain::Actor {
            user_id: "admin".into(),
            role: labello_domain::DatasetRole::Annotator,
        },
        labello_domain::EventPayload::AssignmentUpdated { assignment },
    )
    .await
    .unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(260)).await;
    let (status, response) = acquire(0).await;
    assert_eq!(status, StatusCode::OK);
    let replacement = &response["item"];
    assert_ne!(replacement["assignmentId"], item["assignmentId"]);
    assert_eq!(workspace_digest_count(&repo, &item), 0);
    assert_eq!(workspace_digest_count(&repo, replacement), 1);
    assert_eq!(
        workspace_post(&app, &session, "/work/leave", tab).await.0,
        StatusCode::OK
    );
    assert_eq!(workspace_digest_count(&repo, replacement), 0);
}

#[tokio::test]
async fn annotation_command_outcomes_through_production_router() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let setup = router(state.clone());
    create_dataset(&setup).await;
    configure_pixel_task(&setup).await;
    upload_test_image(&setup, "one.png", &png_bytes(2, 2)).await;
    upload_test_image(&setup, "two.png", &png_bytes(3, 2)).await;
    let repo = state.repo(&"ds".into()).unwrap();
    let mut metadata = repo.load_dataset().await.unwrap();
    metadata.tasks[0].annotation_type = AnnotationType::Skeleton;
    metadata.tasks[0].skeleton=Some(serde_json::from_value(json!({"keypoints":[{"name":"nose","required":false}],"edges":[],"allowAbsent":true,"allowHidden":true})).unwrap());
    repo.save_dataset(&metadata).await.unwrap();
    let app = production_router(state.clone());
    let session = state.create_session("admin".into()).unwrap();
    let (tab, first) = prefetch_overview_in_new_tab(&app, &session).await;
    let target = |item: &Value| json!({"workspaceToken":tab["workspaceToken"],"kind":"annotation","generation":item["generation"],"item":{"datasetId":"ds","taskId":item["taskId"],"imageId":item["imageId"],"assignmentId":item["assignmentId"]}});
    let display = async |t: &Value| {
        let (status, body) = workspace_post(&app, &session, "/work/display", t.clone()).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body
    };
    let command = async |target: &Value, revision: &Value, id: &str, intent: Value| {
        workspace_post(
            &app,
            &session,
            "/work/command",
            json!({"target":target,"expectedRevision":revision,"operationId":id,"intent":intent}),
        )
        .await
    };
    let mut samples = json!({});
    let t = target(&first);
    let displayed = display(&t).await;
    let revision = &displayed["revision"];
    let (_, boundary) = command(&t, revision, "previous", json!({"kind":"previous"})).await;
    assert_eq!(boundary["reason"], "historyBoundary");
    samples["historyBoundary"] = boundary;
    let draft = json!({"kind":"overview","changes":[{"kind":"add","annotationId":"a","classId":"pixel","geometry":{"kind":"pose","templateRevision":displayed["editor"]["template"]["revision"],"slots":[{"state":"absent"}]}}]});
    let (_, blocked) = command(
        &t,
        revision,
        "save",
        json!({"kind":"saveDraft","draft":draft}),
    )
    .await;
    assert_eq!(blocked["reason"], "requiresUpgradedDataset");
    samples["requiresUpgradedDataset"] = blocked;
    let skip = json!({"kind":"skip","draft":null});
    let (status, mut committed) = command(&t, revision, "skip", skip.clone()).await;
    assert_eq!(status, StatusCode::OK, "{committed}");
    assert_eq!(command(&t, revision, "skip", skip).await.1, committed);
    committed["receipt"]["eventId"] = "event-example".into();
    samples["committed"] = committed;
    let (_, next) = workspace_post(&app, &session, "/work/acquire", json!({"selection":tab})).await;
    let next = &next["item"];
    assert_ne!(next["imageId"], first["imageId"]);
    let t = target(next);
    let current = display(&t).await;
    let intent = json!({"kind":"previous"});
    let (status, mut moved) = command(&t, &current["revision"], "previous", intent.clone()).await;
    assert_eq!(status, StatusCode::OK, "{moved}");
    assert_eq!(moved["target"]["item"]["imageId"], first["imageId"]);
    assert_eq!(
        command(&t, &current["revision"], "previous", intent)
            .await
            .1,
        moved
    );
    // Confirm the reopened earlier visit. The logical advance must return
    // through the retained forward lease instead of allocating fresh work.
    let reopened = &moved["target"];
    let visit = display(reopened).await;
    let confirm = json!({"kind":"confirm","changes":[]});
    let (status, mut advanced) =
        command(reopened, &visit["revision"], "complete", confirm.clone()).await;
    assert_eq!(status, StatusCode::OK, "{advanced}");
    assert_eq!(
        advanced["next"]["item"]["assignmentId"],
        next["assignmentId"]
    );
    let (_, mut replayed) = command(reopened, &visit["revision"], "complete", confirm).await;
    assert_eq!(replayed["receipt"], advanced["receipt"]);
    assert_eq!(replayed["next"]["outcome"], "retryLater");
    advanced["receipt"]["eventId"] = "event-example".into();
    let returned = &mut advanced["next"]["item"];
    returned["assignmentId"] = "assignment-example".into();
    returned["imageId"] = "image-example".into();
    returned["editor"]["preview"]["imageId"] = "image-example".into();
    returned["revision"] = "0".repeat(64).into();
    replayed["receipt"]["eventId"] = "event-example".into();
    samples["confirmed"] = advanced;
    samples["confirmedRetry"] = replayed;
    moved["receipt"]["eventId"] = "event-example".into();
    moved["target"]["item"]["assignmentId"] = "assignment-example".into();
    moved["target"]["item"]["imageId"] = "image-example".into();
    moved["target"]["workspaceToken"] = "workspace-example".into();
    samples["navigated"] = moved;
    assert_eq!(
        samples,
        serde_json::from_str::<Value>(include_str!(
            "../../../labello-contract/fixtures/annotation-command-outcomes.json"
        ))
        .unwrap()
    );
}

fn annotation_target(tab: &Value, item: &Value) -> Value {
    json!({"workspaceToken":tab["workspaceToken"],"generation":item["generation"],"kind":"annotation",
        "item":{"datasetId":"ds","taskId":item["taskId"],"imageId":item["imageId"],"assignmentId":item["assignmentId"]}})
}

#[tokio::test]
async fn sibling_display_preserves_skip_after_previous() {
    {
        let temp = tempfile::tempdir().unwrap();
        let state = ApiState::new(temp.path());
        let setup = router(state.clone());
        create_dataset(&setup).await;
        configure_pixel_task(&setup).await;
        for width in 2..5 {
            upload_test_image(&setup, &format!("{width}.png"), &png_bytes(width, 2)).await;
        }
        let session = state.create_session("admin".into()).unwrap();
        let app = production_router(state);
        let post = async |path: &str, body: Value| {
            let (status, response) = workspace_post(&app, &session, path, body).await;
            assert_eq!(status, StatusCode::OK, "{path} {response}");
            response
        };
        let (tab, a) = prefetch_overview_in_new_tab(&app, &session).await;
        post("/work/display", annotation_target(&tab, &a)).await;
        let b = post(
            "/work/acquire",
            json!({"selection":tab,"excludedAssignmentIds":[a["assignmentId"]]}),
        )
        .await["item"]
            .clone();
        let source = annotation_target(&tab, &b);
        let displayed = post("/work/display", source.clone()).await;
        let (sibling, c) = prefetch_overview_in_new_tab(&app, &session).await;
        assert_ne!(c["imageId"], a["imageId"]);
        assert_ne!(c["imageId"], b["imageId"]);
        let moved = post("/work/command",json!({"target":source,"expectedRevision":displayed["revision"],"operationId":"back","intent":{"kind":"previous"}})).await;
        assert_eq!(moved["target"]["item"]["imageId"], a["imageId"]);
        let previous = post("/work/display", moved["target"].clone()).await;
        post("/work/command",json!({"target":moved["target"],"expectedRevision":previous["revision"],"operationId":"skip","intent":{"kind":"skip","draft":null}})).await;
        post("/work/display", annotation_target(&sibling, &c)).await;
        let next = post("/work/acquire", json!({"selection":tab})).await;
        assert_eq!(next["item"]["imageId"], b["imageId"]);
        let mut target = annotation_target(&tab, &next["item"]);
        for (operation, expected) in [("previous", &a), ("forward", &b)] {
            let displayed = post("/work/display", target.clone()).await;
            let moved = post(
                "/work/command",
                json!({
                    "target": target, "expectedRevision": displayed["revision"],
                    "operationId": operation, "intent": {"kind":operation}
                }),
            )
            .await;
            target = moved["target"].clone();
            assert_eq!(target["item"]["imageId"], expected["imageId"]);
        }
        let displayed = post("/work/display", target.clone()).await;
        post(
            "/work/command",
            json!({"target":target,"expectedRevision":displayed["revision"],
        "operationId":"leave","intent":{"kind":"leave","transferred":{}}}),
        )
        .await;
        assert_eq!(
            post("/work/display", annotation_target(&sibling, &c)).await["writable"],
            true
        );
    }
}

#[tokio::test]
async fn imported_migration_object_displays_its_guide_and_resolves_a_saved_draft() {
    let f = migration_fixture_with_targets(1).await;
    let session = test_session(&f.state, "annotator".into());
    let app = production_router(f.state.clone());
    let (target, shown) = display_test_work(
        &app,
        &session,
        "ds",
        f.task_id.as_str(),
        "annotation",
        "objects",
    )
    .await;
    let post = async |path: &str, body: Value| {
        let (status, response) = workspace_post(&app, &session, path, body).await;
        assert_eq!(status, StatusCode::OK, "{path}");
        response
    };
    let geometry = json!({
        "kind": "pose", "templateRevision": shown["editor"]["template"]["revision"],
        "slots": [{"state": "positioned", "x": 0.2, "y": 0.2}]
    });
    let draft = json!({"kind": "object", "geometry": geometry});
    let save = json!({
        "target": target, "expectedRevision": shown["revision"], "operationId": "save",
        "intent": {"kind": "saveDraft", "draft": draft}
    });
    assert_eq!(post("/work/command", save).await["outcome"], "committed");
    let resumed = post("/work/display", target.clone()).await;
    assert_eq!(resumed["editor"]["draft"], draft);
    let resolve = json!({
        "target": target, "expectedRevision": resumed["revision"], "operationId": "resolve",
        "intent": {"kind": "resolveGuide", "reconcileVersion": null,
            "disposition": {"kind": "skeleton", "geometry": resumed["editor"]["draft"]["geometry"]}}
    });
    let result = post("/work/command", resolve.clone()).await;
    assert_eq!(result["outcome"], "confirmed");
    assert_eq!(
        post("/work/command", resolve).await["receipt"],
        result["receipt"]
    );
    for editor in [&shown["editor"], &resumed["editor"]] {
        assert!(editor["conversion"].is_null());
        let guide = &editor["guide"];
        assert_eq!(guide["annotation"]["annotationId"], "box_0");
        assert_eq!(guide["frozenVersion"], 1);
        assert_eq!(guide["frozenGeometry"], guide["annotation"]["geometry"]);
        assert_eq!(guide["outputId"], "skeleton_0");
        assert!(
            editor["capabilities"]
                .as_array()
                .unwrap()
                .contains(&json!("resolveGuide"))
        );
    }
    let replayed = f.repository.rebuild_image_state(&f.image_id).await.unwrap();
    let saved = replayed.current_annotation(&"skeleton_0".into()).unwrap();
    assert_eq!(saved.version, 1);
    assert_eq!(saved.object_group_id.as_ref().unwrap().as_str(), "group_0");
}

#[tokio::test]
async fn fresh_migration_overview_commits_a_replayable_submission() {
    let f = migration_fixture_with_targets(0).await;
    assert_eq!(
        activity_counts(&f.app, "annotator")
            .await
            .counts
            .annotation_tasks_submitted,
        0
    );
    let state = f.state.clone();
    let session = state.create_session("annotator".into()).unwrap();
    let app = production_router(state);
    let post = async |path: &str, body: Value| {
        let (status, response) = workspace_post(&app, &session, path, body).await;
        assert_eq!(status, StatusCode::OK, "{path} {response}");
        response
    };
    let selection = json!({"kind":"annotation","variant":"overview","taskId":f.task_id});
    let tab = post("/workspaces", Value::Null).await;
    let mut selection = selection.clone();
    selection["datasetId"] = "ds".into();
    selection["workspaceToken"] = tab["workspaceToken"].clone();
    let item = post("/work/acquire", json!({"selection":selection})).await["item"].clone();
    let target = annotation_target(&tab, &item);
    let display = post("/work/display", target.clone()).await;
    assert!(
        display["editor"]["capabilities"]
            .as_array()
            .unwrap()
            .contains(&json!("confirm"))
    );
    let assignment = item["assignmentId"].clone();
    let command = json!({"target":target,"expectedRevision":display["revision"],"operationId":"submit","intent":{"kind":"confirm","changes":[]}});
    let before = f.repository.load_events(&f.image_id).await.unwrap().len();
    let first = post("/work/command", command.clone()).await;
    assert_eq!(
        post("/work/command", command).await["receipt"],
        first["receipt"]
    );
    let events = f.repository.load_events(&f.image_id).await.unwrap();
    let image = f.repository.rebuild_image_state(&f.image_id).await.unwrap();
    let task = &image.task_states[&f.task_id];
    let credits = activity_counts(&f.app, "annotator").await;
    assert_eq!(credits.counts.annotation_tasks_submitted, 1);
    assert_eq!(task.status, TaskStatus::Submitted);
    let batch = events[before..].iter().map(|event| match &event.payload {
            EventPayload::MigrationFullImageConfirmed {confirmation} => json!(["confirm",confirmation.confirmation_hash]),
            EventPayload::TaskStateChanged {task_state} => json!(["state",task_state.status,task_state.outcome,task_state.completed_by]),
            EventPayload::Workflow {event} if matches!(event.as_ref(),labello_domain::WorkflowEvent::ItemConfirmed {confirmation} if confirmation.assignment_id.as_str() == assignment.as_str().unwrap()) => json!("itemConfirmed"),
            event => panic!("unexpected submission event {event:?}"),
        }).collect::<Vec<_>>();
    assert_eq!(batch.len(), 3);
}

#[tokio::test]
async fn queue_choices_reports_unreserved_opportunities_and_rechecks_grants() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    let repo = state.repo(&"ds".into()).unwrap();
    let mut config = repo.load_dataset_config().await.unwrap();
    let mut pose = config.tasks[0].clone();
    pose.name = "Pose".into();
    pose.task_id = "pose".into();
    pose.review.workflow = labello_domain::ReviewWorkflow::Approval;
    config.tasks[0].enabled = false;
    config.tasks.push(pose);
    repo.save_dataset(&config).await.unwrap();
    for width in 1..=12 {
        upload_test_image(&app, &format!("example-{width}.png"), &png_bytes(width, 2)).await;
    }
    let app = production_router(state.clone());
    let session = state.create_session("admin".into()).unwrap();
    let (_, tab) = workspace_post(&app, &session, "/workspaces", Value::Null).await;
    let body = json!({"selection":{"datasetId":"ds","taskId":"bounding_box:pixel",
        "kind":"annotation","variant":"overview","workspaceToken":tab["workspaceToken"]}});
    let (status, response) = workspace_post(&app, &session, "/work/queue-choices", body.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(response, serde_json::from_str::<Value>(include_str!("../../../labello-contract/fixtures/queue-choices.json")).unwrap());
    for grant in &mut config.role_assignments {
        if grant.user_id.as_str() == "admin" { grant.roles.remove(&labello_domain::DatasetRole::Annotator); }
    }
    repo.save_dataset(&config).await.unwrap();
    assert_eq!(workspace_post(&app, &session, "/work/queue-choices", body).await.0, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn queue_choices_require_strictly_more_than_one_and_a_half_for_a_different_workflow() {
    // Keep the worker outside the reviewer pool so every image has the same weight.
    check_cross_workflow_suggestions("other_annotator").await;
}

#[tokio::test]
async fn queue_choices_account_for_a_dual_role_worker_needed_for_two_overviews() {
    check_cross_workflow_suggestions("admin").await;
}

async fn check_cross_workflow_suggestions(worker: &str) {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let setup = router(state.clone());
    create_dataset(&setup).await;
    configure_pixel_task(&setup).await;
    let repo = state.repo(&"ds".into()).unwrap();
    let mut metadata = repo.load_dataset_config().await.unwrap();
    metadata.workflow_queue.switch_dwell = 1;
    let mut peer = metadata.tasks[0].clone();
    peer.task_id = "peer".into();
    metadata.tasks.push(peer);
    repo.save_dataset(&metadata).await.unwrap();
    for width in 1..=6 {
        upload_test_image(&setup, &format!("image-{width}.png"), &png_bytes(width, 2)).await;
    }
    let session = test_session(&state, worker.into());
    let app = production_router(state);
    let post = async |path: &str, body: Value| {
        let (status, response) = workspace_post(&app, &session, path, body).await;
        assert_eq!(status, StatusCode::OK, "{path}");
        response
    };
    let (selection, mut item) = prefetch_overview_in_new_tab(&app, &session).await;
    let mut first = Value::Null;
    for remaining in [4, 3, 2] {
        let target = annotation_target(&selection, &item);
        let shown = post("/work/display", target.clone()).await;
        let answer = post("/work/command", json!({
            "target":target,"intent":{"kind":"confirm","changes":[]},
            "expectedRevision":shown["revision"],"operationId":format!("submit-{remaining}")
        })).await;
        item = answer["next"]["item"].clone();
        let choices = post("/work/queue-choices", json!({"selection":selection})).await;
        // The next reservation is excluded.
        assert_eq!(choices["workflows"][0]["availableImages"], 6);
        assert_eq!(choices["workflows"][1]["availableImages"], remaining);
        let peer = choices["workflows"][0]["estimatedYield"].as_f64().unwrap();
        let current = choices["workflows"][1]["estimatedYield"].as_f64().unwrap();
        if worker == "admin" {
            // On the submitted image the admin already contributed. On the other
            // five, both reviewers are still needed, halving each image's weight.
            assert_eq!(peer, current * 1.75);
            assert_eq!(choices["suggestedTaskId"], "peer");
            return;
        }
        assert_eq!(peer * f64::from(remaining), current * 6.0);
        assert_eq!(choices["suggestedTaskId"].as_str(), (remaining <= 3).then_some("peer"));
        assert_eq!(choices["suggestedPass"].as_str(), (remaining <= 3).then_some("overview"));
        if remaining == 3 {
            first = choices["suggestionId"].clone();
            assert!(first.is_string());
            let dismissed = post("/work/queue-choices", json!({
                "selection":selection, "stayHere":true, "dismissedSuggestionId":first
            })).await;
            assert!(dismissed["suggestionId"].is_null());
        }
        if remaining == 2 {
            let second = &choices["suggestionId"];
            assert!(second.is_string());
            assert_ne!(second, &first);
            let retry = post("/work/queue-choices", json!({
                "selection":selection, "dismissedSuggestionId":first
            })).await;
            assert_eq!(retry["suggestionId"], *second);
            post("/work/queue-choices", json!({
                "selection":selection, "stayHere":true, "dismissedSuggestionId":first
            })).await;
        }
    }
    let mut departure = selection;
    departure["followedSuggestion"] = true.into();
    post("/work/leave", departure.clone()).await;
    post("/work/leave", departure).await;
    assert_eq!(repo.queue_activity().followed, 1);
    assert_eq!(repo.queue_activity().stayed, 1);
}

#[tokio::test]
async fn queue_choices_prefer_the_other_pass_after_dwell_and_immediately_on_exhaustion() {
    for (kind, worker) in [("annotation", "admin"), ("review", "reviewer_2")] {
        let temp = tempfile::tempdir().unwrap();
        let state = ApiState::new(temp.path());
        let setup = router(state.clone());
        create_dataset(&setup).await;
        configure_pixel_task(&setup).await;
        let repo = state.repo(&"ds".into()).unwrap();
        let mut metadata = repo.load_dataset_config().await.unwrap();
        metadata.workflow_queue.switch_dwell = 2;
        let mut peer = metadata.tasks[0].clone();
        peer.task_id = "peer".into();
        metadata.tasks.push(peer);
        repo.save_dataset(&metadata).await.unwrap();
        for width in 2..=4 {
            seed_box_object(&setup, &repo, width).await;
        }
        for width in 5..=6 {
            upload_test_image(&setup, &format!("image-{width}.png"), &png_bytes(width, 2)).await;
        }
        if kind == "review" {
            let actor = Actor { user_id: "admin".into(), role: DatasetRole::Annotator };
            for image in repo.load_dataset().await.unwrap().images.keys() {
                for task in &metadata.tasks {
                    repo.append_payload(image, &actor, EventPayload::TaskStateChanged {
                        task_state: TaskState {
                            task_id: task.task_id.clone(),
                            status: TaskStatus::Submitted,
                            outcome: None,
                            assigned_to: None,
                            completed_by: Some(actor.user_id.clone()),
                            completed_at: Some(now()),
                            updated_at: now(),
                        },
                    }).await.unwrap();
                }
            }
        }
        let session = test_session(&state, worker.into());
        let app = production_router(state);
        let post = async |path: &str, body: Value| {
            let (status, value) = workspace_post(&app, &session, path, body).await;
            assert_eq!(status, StatusCode::OK, "{kind} {path} {value}");
            value
        };
        let tab = post("/workspaces", Value::Null).await;
        let selection = json!({"datasetId":"ds","taskId":"bounding_box:pixel","kind":kind,
            "variant":"objects","workspaceToken":tab["workspaceToken"]});
        let choices = async |stay| post("/work/queue-choices", json!({
            "selection":selection,"stayHere":stay
        })).await;
        for step in 0..=3 {
            let claim = post("/work/acquire", json!({"selection":selection})).await;
            let mut target = annotation_target(&tab, &claim["item"]);
            target["kind"] = kind.into();
            let shown = post("/work/display", target.clone()).await;
            let intent = if step == 0 {
                json!({"kind":"skip","draft":null})
            } else if kind == "review" {
                json!({"kind":"approveUnchanged"})
            } else {
                json!({"kind":"confirm","changes":[]})
            };
            let cmd = json!({"target":target,"intent":intent,"expectedRevision":shown["revision"],
                "operationId":format!("decide-{step}")});
            let receipt = post("/work/command", cmd.clone()).await;
            assert_eq!(post("/work/command", cmd).await["receipt"], receipt["receipt"]);
            let answer = choices(false).await;
            assert_eq!(answer["exhausted"], step == 3, "{kind} step {step}: {answer}");
            assert_eq!(answer["suggestedTaskId"].as_str(), (step >= 2).then_some("bounding_box:pixel"), "{kind} step {step}: {answer}");
            assert_eq!(answer["suggestedPass"].as_str(), (step >= 2).then_some("overview"));
            if step >= 2 {
                let dismissal = post("/work/queue-choices", json!({
                    "selection":selection,"stayHere":true,"dismissedSuggestionId":answer["suggestionId"]
                })).await;
                assert!(dismissal["suggestedTaskId"].is_null());
            }
            if step == 2 {
                assert!(choices(false).await["suggestedPass"].is_null());
            }
        }
        assert_eq!(repo.queue_activity().stayed, 1, "only an active offer counts");
        assert_eq!(repo.queue_activity().followed, 0);
    }
}

#[tokio::test]
async fn workspace_dwell_restarts_after_losing_the_displayed_lease() {
    for loss in ["takeover", "expiry", "revocation"] {
        let temp = tempfile::tempdir().unwrap();
        let state = ApiState::new(temp.path());
        let app = router(state.clone());
        create_dataset(&app).await;
        configure_pixel_task(&app).await;
        let repo = state.repo(&"ds".into()).unwrap();
        let mut config = repo.load_dataset_config().await.unwrap();
        config.workflow_queue.switch_dwell = 2;
        config.tasks[0].review.workflow = labello_domain::ReviewWorkflow::Approval;
        let mut peer = config.tasks[0].clone();
        peer.task_id = "peer".into();
        peer.review.workflow = labello_domain::ReviewWorkflow::None;
        config.tasks.push(peer);
        repo.save_dataset(&config).await.unwrap();
        for width in 2..8 {
            seed_box_object(&app, &repo, width).await;
        }
        let app = production_router(state.clone());
        let session = state.create_session("admin".into()).unwrap();
        let post = async |path: &str, body: Value| {
            let (status, value) = workspace_post(&app, &session, path, body).await;
            assert_eq!(status, StatusCode::OK, "{loss} {path} {value}");
            value
        };
        let tab = post("/workspaces", Value::Null).await["workspaceToken"].clone();
        let selection = json!({"selection":{"datasetId":"ds","taskId":"bounding_box:pixel",
            "kind":"annotation","variant":"objects","workspaceToken":tab}});
        for step in 0..4 {
            let claim = post("/work/acquire", selection.clone()).await;
            let item = &claim["item"];
            let mut target = json!({"kind":"annotation","item":{"datasetId":"ds",
                "taskId":item["taskId"],"imageId":item["imageId"],"assignmentId":item["assignmentId"]},
                "generation":item["generation"],"workspaceToken":tab});
            let display = post("/work/display", target.clone()).await;
            if step == 1 {
                if loss == "takeover" {
                    target["workspaceToken"] =
                        post("/workspaces", Value::Null).await["workspaceToken"].clone();
                    let takeover = post("/work/takeover", target.clone()).await;
                    target["generation"] = takeover["generation"].clone();
                    post("/work/display", target.clone()).await;
                    post("/work/release", target).await;
                } else {
                    let image: ImageId = item["imageId"].as_str().unwrap().into();
                    let mut assignment = repo
                        .load_image_state(&image)
                        .await
                        .unwrap()
                        .assignments
                        .into_iter()
                        .find(|a| a.assignment_id.as_str() == item["assignmentId"])
                        .unwrap();
                    if loss == "expiry" {
                        assignment.expires_at = Some(now() - std::time::Duration::from_secs(1));
                    } else {
                        assignment.status = labello_domain::AssignmentStatus::Cancelled;
                    }
                    repo.append_payload(
                        &image,
                        &Actor {
                            user_id: "admin".into(),
                            role: DatasetRole::Annotator,
                        },
                        EventPayload::AssignmentUpdated { assignment },
                    )
                    .await
                    .unwrap();
                }
                continue;
            }
            post(
                "/work/confirm",
                json!({"target":target,"operationId":format!("confirm-{step}"),
                "expectedRevision":display["revision"]}),
            )
            .await;
            let choices = post("/work/queue-choices", selection.clone()).await;
            assert_eq!(choices["exhausted"], false);
            assert_eq!(
                choices["suggestionReason"].as_str(),
                (step == 3).then_some("higherYield")
            );
            assert_eq!(
                choices["suggestedTaskId"].as_str(),
                (step == 3).then_some("bounding_box:pixel"),
                "{loss} step {step}: {choices}"
            );
            assert_eq!(choices["suggestedPass"].as_str(), (step == 3).then_some("overview"));
        }
    }
}

#[tokio::test]
async fn conversion_discovery_receipts_keep_the_displayed_overview_open() {
    let f = migration_fixture_with_targets(1).await;
    f.repository.upgrade_v4().await.unwrap();
    f.repository.activate_v4().await.unwrap();
    let state = f.state.clone();
    assert_eq!(
        activity_counts(&f.app, "annotator")
            .await
            .counts
            .annotation_tasks_submitted,
        0
    );
    let repo = state.repo(&"ds".into()).unwrap();
    let input = labello_contract::jobs::ConvertTask {
        dataset_id: "ds".into(),
        source_task: f.guide_task_id.to_string(),
        destination_task: f.task_id.to_string(),
        copy_workflow: None,
    };
    let admin = UserId::from("admin");
    let jobs = &state.conversion_jobs;
    let preview = jobs.preview(&repo, &input, &admin).await.unwrap();
    jobs.start(
        repo.clone(),
        input,
        &preview.revision,
        uuid::Uuid::new_v4(),
        admin,
    )
    .await
    .unwrap();
    jobs.shutdown().await;
    let session = state.create_session("annotator".into()).unwrap();
    let app = production_router(state);
    let post = async |path: &str, body: Value| {
        let (status, response) = workspace_post(&app, &session, path, body).await;
        assert_eq!(status, StatusCode::OK, "{path}");
        response
    };
    let tab = post("/workspaces", Value::Null).await;
    let selection = json!({"workspaceToken":tab["workspaceToken"],"datasetId":"ds","taskId":f.task_id,"kind":"annotation","variant":"overview"});
    let mut objects = selection.clone();
    objects["variant"] = "objects".into();
    let object = post("/work/acquire", json!({"selection":objects})).await;
    let object_target = annotation_target(&tab, &object["item"]);
    let object_view = post("/work/display", object_target.clone()).await;
    let exclude = json!({"kind":"resolveGuide","disposition":{"kind":"exclude","reason":"objectNotPresent","note":null},"reconcileVersion":null});
    let resolve = |target: &Value, view: &Value, id: &str| json!({"target":target,"operationId":id,"expectedRevision":view["revision"],"intent":exclude});
    assert_eq!(
        post(
            "/work/command",
            resolve(&object_target, &object_view, "exclude-object")
        )
        .await["outcome"],
        "confirmed"
    );
    let item = post("/work/acquire", json!({"selection":selection})).await["item"].clone();
    let target = annotation_target(&tab, &item);
    let shown = post("/work/display", target.clone()).await;
    let revisit = |view: &Value, id: &str| {
        let disposition = &view["editor"]["conversion"]["guides"][0]["disposition"];
        json!({
            "target":target, "operationId":id, "expectedRevision":view["revision"],
            "intent":{"kind":"revisitGuide","objectGroupId":disposition["objectGroupId"],
                      "expectedDispositionVersion":disposition["version"]}
        })
    };
    assert_eq!(post("/work/command", revisit(&shown, "revisit")).await["outcome"], "committed");
    let other_tab = post("/workspaces", Value::Null).await;
    let mut other_selection = selection.clone();
    other_selection["workspaceToken"] = other_tab["workspaceToken"].clone();
    let other = post("/work/acquire", json!({"selection":other_selection})).await;
    assert_eq!(other["item"]["assignmentId"], item["assignmentId"]);
    assert_eq!(other["item"]["writable"], false);
    let read_only = annotation_target(&other_tab, &other["item"]);
    assert_eq!(
        workspace_post(
            &app,
            &session,
            "/work/command",
            resolve(&read_only, &other["item"], "foreign-resolve")
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    let refreshed = post("/work/acquire", json!({"selection":selection})).await;
    assert_eq!(refreshed["item"]["writable"], true);
    assert_eq!(annotation_target(&tab, &refreshed["item"]), target);
    let revisited = post("/work/display", annotation_target(&tab, &refreshed["item"])).await;
    assert_eq!(
        revisited["editor"]["guide"]["disposition"]["objectGroupId"],
        shown["editor"]["conversion"]["guides"][0]["disposition"]["objectGroupId"]
    );
    assert_eq!(
        post(
            "/work/command",
            resolve(&target, &revisited, "resolve-revisit")
        )
        .await["outcome"],
        "committed"
    );
    let shown = post("/work/display", target.clone()).await;
    assert!(shown["editor"]["guide"].is_null());
    assert!(
        shown["editor"]["capabilities"]
            .as_array()
            .unwrap()
            .contains(&json!("createDiscovery"))
    );
    let geometry = |x: f32| json!({"kind":"pose","templateRevision":shown["editor"]["template"]["revision"],"slots":[{"state":"positioned","x":x,"y":0.5}]});
    let command = |view: &Value, id: &str, intent: Value| json!({"target":target,"expectedRevision":view["revision"],"operationId":id,"intent":intent});
    let create = command(
        &shown,
        "create",
        json!({"kind":"createDiscovery","geometry":geometry(0.5)}),
    );
    let mut wrong_tab = create.clone();
    wrong_tab["target"]["workspaceToken"] = other_tab["workspaceToken"].clone();
    assert_eq!(
        workspace_post(&app, &session, "/work/command", wrong_tab)
            .await
            .0,
        StatusCode::CONFLICT
    );
    let mut stale = create.clone();
    stale["target"]["generation"] = "0".into();
    assert_eq!(
        workspace_post(&app, &session, "/work/command", stale)
            .await
            .0,
        StatusCode::CONFLICT
    );
    let created = post("/work/command", create.clone()).await;
    assert_eq!(created["outcome"], "committed");
    assert_eq!(post("/work/command", create).await, created);
    let id = created["discoveryId"].as_str().unwrap();
    let current = post("/work/display", target.clone()).await;
    let discovery = &current["editor"]["conversion"]["discoveries"][0];
    assert_eq!(discovery["annotationId"], id);
    assert_eq!(discovery["companion"], "derived");
    let edit = command(
        &current,
        "edit",
        json!({"kind":"editDiscovery","annotationId":id,"expectedVersion":1,"geometry":geometry(0.6)}),
    );
    assert_eq!(post("/work/command", edit).await["discoveryId"], id);
    let current = post("/work/display", target.clone()).await;
    let remove = |version| {
        command(
            &current,
            "delete",
            json!({"kind":"removeDiscovery","annotationId":id,"expectedVersion":version}),
        )
    };
    assert_eq!(
        workspace_post(&app, &session, "/work/command", remove(1))
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(post("/work/command", remove(2)).await["discoveryId"], id);
    let current = post("/work/display", target.clone()).await;
    assert_eq!(current["editor"]["conversion"]["discoveries"], json!([]));
    assert_eq!(current["editor"]["conversion"]["overviewConfirmed"], false);
    assert_eq!(post("/work/command", revisit(&current, "revisit-again")).await["outcome"], "committed");
    post("/work/leave", selection).await;
    assert_eq!(post("/work/acquire", json!({"selection":other_selection})).await["outcome"], "empty");
}

async fn availability_get(app: &axum::Router, user: &str, kind: &str) -> (StatusCode, Value) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/datasets/ds/work-availability?kind={kind}"))
                .header("x-test-user-id", user)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    (status, response_json(response).await)
}

fn pass_state(availability: &Value, pass: &str) -> (bool, Value, bool) {
    let entry = availability["passes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["taskId"] == "bounding_box:pixel" && entry["pass"] == pass)
        .unwrap();
    (
        entry["available"].as_bool().unwrap(),
        entry.get("reason").cloned().unwrap_or(Value::Null),
        entry["history"].as_bool().unwrap(),
    )
}

#[tokio::test]
async fn work_availability_reports_passes_without_claiming_and_recovers() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "raw.png", &png_bytes(6, 4)).await;
    let repo = state.repo(&"ds".into()).unwrap();
    let image = repo.load_dataset().await.unwrap().images.keys().next().unwrap().clone();
    let before = repo.load_events(&image).await.unwrap();

    // A raw image has nothing to confirm in Objects; Overview is eligible.
    let (status, raw) = availability_get(&app, "admin", "annotation").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(pass_state(&raw, "objects"), (false, json!("noObjects"), false));
    assert_eq!(pass_state(&raw, "overview"), (true, Value::Null, false));
    assert_eq!(
        repo.load_events(&image).await.unwrap(),
        before,
        "reading availability must not claim, prepare or write"
    );

    // A new object makes Objects available on the next read.
    let now = labello_domain::now().to_rfc3339();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/datasets/ds/images/{image}/admin/events"))
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({"payload":{"kind":"annotation_version_created","previous_version":null,
                        "reason":null,"annotation":{"annotationId":"box","version":1,
                        "taskId":"bounding_box:pixel","classId":"pixel","type":"bounding_box",
                        "source":{"source":"human"},"geometry":{"type":"bounding_box","geometry":
                        {"x":0.1,"y":0.1,"width":0.5,"height":0.5}},"authorUserId":"admin",
                        "createdAt":now,"updatedAt":now,"deleted":false}}})
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let (_, objects) = availability_get(&app, "admin", "annotation").await;
    assert_eq!(pass_state(&objects, "objects"), (true, Value::Null, false));

    // A held lease stays available to its owner; others see it claimed.
    let session = state.create_session("admin".into()).unwrap();
    display_test_work(&app, &session, "ds", "bounding_box:pixel", "annotation", "objects").await;
    let (_, owner) = availability_get(&app, "admin", "annotation").await;
    assert_eq!(pass_state(&owner, "objects"), (true, Value::Null, false));
    let (_, other) = availability_get(&app, "other_annotator", "annotation").await;
    assert_eq!(
        pass_state(&other, "objects"),
        (false, json!("claimedByOthers"), false)
    );

    // Each role is checked; the account without it is refused.
    assert_eq!(
        availability_get(&app, "reviewer_2", "annotation").await.0,
        StatusCode::FORBIDDEN
    );
    let (status, review) = availability_get(&app, "reviewer_2", "review").await;
    assert_eq!(status, StatusCode::OK);
    assert!(!pass_state(&review, "objects").0);
    assert_eq!(
        availability_get(&app, "admin", "adjudication").await.0,
        StatusCode::BAD_REQUEST
    );

    // The production route needs a session and no CSRF header.
    let production = production_router(state.clone());
    let read = |cookie: Option<String>| {
        let mut request = Request::builder().uri("/datasets/ds/work-availability?kind=annotation");
        if let Some(cookie) = cookie {
            request = request.header(header::COOKIE, cookie);
        }
        production.clone().oneshot(request.body(Body::empty()).unwrap())
    };
    assert_eq!(
        read(Some(format!("labello_session={}", session.cookie)))
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    assert_eq!(read(None).await.unwrap().status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn work_availability_reports_review_history_for_an_exhausted_pass() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    submit_pixel_task(&state, &app, "reviewed.png").await;
    let (_, waiting) = availability_get(&app, "reviewer_2", "review").await;
    assert_eq!(pass_state(&waiting, "objects"), (true, Value::Null, false));
    let reviewer = state.create_session("reviewer_2".into()).unwrap();
    let (target, visit) =
        display_test_work(&app, &reviewer, "ds", "bounding_box:pixel", "review", "objects").await;
    let (status, result) = workspace_post(
        &app,
        &reviewer,
        "/work/command",
        json!({"target":target,"expectedRevision":visit["revision"],
            "operationId":"approve","intent":{"kind":"approveUnchanged"}}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{result}");
    let (_, exhausted) = availability_get(&app, "reviewer_2", "review").await;
    let (available, reason, history) = pass_state(&exhausted, "objects");
    assert!(!available);
    assert_eq!(reason, json!("noObjects"));
    assert!(history, "Previous stays reachable from an exhausted review pass");
    let boundary = json!({"selection":{"datasetId":"ds","taskId":"bounding_box:pixel",
        "kind":"review","variant":"objects","workspaceToken":target["workspaceToken"]}});
    let (status, choices) = workspace_post(&app, &reviewer, "/work/queue-choices", boundary).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(choices["exhausted"], true);
    assert_eq!(choices["suggestedTaskId"], "bounding_box:pixel");
    assert_eq!(choices["suggestedPass"], "overview");
    assert_eq!(choices["previousReview"]["assignmentId"], target["item"]["assignmentId"]);
    assert_eq!(choices["workflows"][0]["needsReviewNext"], 0);
    // Another reviewer with no visits has no history to reopen.
    let (status, other) = availability_get(&app, "admin", "review").await;
    assert_eq!(status, StatusCode::OK);
    assert!(!pass_state(&other, "objects").2);
}

#[tokio::test]
async fn confirmation_displays_only_an_exact_unseen_reservation_and_retry_does_not_advance() {
    for stale in [false,true] {
        let f = migration_fixture_with_targets(2).await;
        let session = test_session(&f.state, "annotator".into());
        let app = production_router(f.state.clone());
        let task = f.task_id.as_str();
        let (target, _) = display_test_work(&app, &session, "ds", task, "annotation", "objects").await;
        let post = async |path: &str, body: Value| {
            let (status,response) = workspace_post(&app,&session,path,body).await;
            assert_eq!(status, StatusCode::OK, "{path}");
            response
        };
        let selection = json!({"workspaceToken":target["workspaceToken"], "datasetId":"ds", "taskId":task, "kind":"annotation", "variant":"objects"});
        let ahead = post("/work/acquire", json!({"selection":selection, "prefetch":true, "excludedAssignmentIds":[target["item"]["assignmentId"]]})).await;
        assert_eq!(ahead["outcome"],"claimed");
        let next = &ahead["item"];
        let shown = post("/work/display",target.clone()).await;
        let command = json!({
            "target":target, "expectedRevision":shown["revision"], "operationId":"confirm",
            "nextReservation":{"imageId":next["imageId"],"assignmentId":next["assignmentId"],
                "generation":if stale {json!("999")} else {next["generation"].clone()}},
            "intent":{"kind":"resolveGuide","reconcileVersion":null,
                "disposition":{"kind":"skeleton","geometry":{"kind":"pose",
                "templateRevision":shown["editor"]["template"]["revision"],
                "slots":[{"state":"positioned","x":0.2,"y":0.2}]}}}
        });
        let result=post("/work/command",command.clone()).await;
        assert_eq!(result["outcome"],"confirmed");
        assert_eq!(result["displayed"].as_bool().unwrap_or(false),!stale);
        if !stale {
            assert_eq!(result["next"]["item"]["assignmentId"],next["assignmentId"]);
            assert!(result["next"]["item"]["editor"]["guide"].is_object());
        }
        let before = f.repository.load_events(&f.image_id).await.unwrap().len();
        let retry = post("/work/command",command).await;
        assert_eq!(retry["receipt"],result["receipt"]);
        assert_eq!(retry["next"]["outcome"],"retryLater");
        let state=f.repository.rebuild_image_state(&f.image_id).await.unwrap();
        assert_eq!(state.workflow_seen.contains_key(&next["assignmentId"].as_str().unwrap().into()),!stale);
        assert_eq!(f.repository.load_events(&f.image_id).await.unwrap().len(),before);
    }
}

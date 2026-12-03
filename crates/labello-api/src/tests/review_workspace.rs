#[tokio::test]
async fn review_workspace_projects_drafts_reset_and_returned_pass() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let setup = router(state.clone());
    create_dataset(&setup).await;
    configure_pixel_task(&setup).await;
    upload_test_image(&setup, "one.png", &png_bytes(8, 8)).await;
    let session = state.create_session("admin".into()).unwrap();
    let app = production_router(state);
    let post = async |path: &str, body: Value| {
        let (status, response) = workspace_post(&app, &session, path, body).await;
        assert_eq!(status, StatusCode::OK, "{path} {response}");
        response
    };
    let (mut selection, first) = prefetch_overview_in_new_tab(&app, &session).await;
    let t = annotation_target(&selection, &first);
    let item = post("/work/display", t.clone()).await;
    let command = async |t: &Value, revision: &Value, op: &str, intent: Value| {
        post(
            "/work/command",
            json!({"target":t,"expectedRevision":revision,"operationId":op,"intent":intent}),
        )
        .await
    };
    command(
        &t,
        &item["revision"],
        "annotate",
        json!({"kind":"confirm","changes":[]}),
    )
    .await;
    selection["kind"] = "review".into();
    let review = post("/work/acquire", json!({"selection":selection})).await;
    let mut t = annotation_target(&selection, &review["item"]);
    t["kind"] = "review".into();
    let initial = post("/work/display", t.clone()).await;
    let sample = &initial["editor"]["review"];
    assert_eq!(sample["targetToken"], initial["revision"]);
    let mut fixture = sample.clone();
    fixture["targetToken"] = "target-example".into();
    assert_eq!(
        fixture,
        serde_json::from_str::<Value>(include_str!(
            "../../../labello-contract/fixtures/review-workspace.json"
        ))
        .unwrap()
    );
    let add = json!({"kind":"annotation","change":{"kind":"add","annotationId":"missing","classId":"pixel","geometry":{"kind":"box","x":0.1,"y":0.1,"width":0.5,"height":0.5}}});
    command(
        &t,
        &initial["revision"],
        "draft",
        json!({"kind":"saveReviewDraft","changes":[add],"comment":"Found another object"}),
    )
    .await;
    let saved = post("/work/display", t.clone()).await;
    assert_eq!(saved["editor"]["review"]["changes"], json!([add]));
    command(&t, &saved["revision"], "reset", json!({"kind":"resetItem"})).await;
    let reset = post("/work/display", t.clone()).await;
    assert_eq!(reset["editor"]["review"]["changes"], json!([]));
    let response = command(
        &t,
        &reset["revision"],
        "correct",
        json!({"kind":"submitCorrection","changes":[add]}),
    )
    .await;
    assert_eq!(response["requiredNextPass"], "objects");
}

#[tokio::test]
async fn overview_review_routes_preserve_events_state_and_credit() {
    for add_object in [false, true] {
        let mut outcomes = Vec::new();
        for legacy in [true, false] {
            let temp = tempfile::tempdir().unwrap();
            let state = ApiState::new(temp.path());
            let setup = router(state.clone());
            create_dataset(&setup).await;
            configure_pixel_task(&setup).await;
            upload_test_image(&setup, "one.png", &png_bytes(8, 8)).await;
            let repo = state.repo(&"ds".into()).unwrap();
            let task_id = TaskId::from("bounding_box:pixel");
            let session = state.create_session("admin".into()).unwrap();
            let app = production_router(state);
            let post = async |path: &str, body: Value| {
                let (status, response) = workspace_post(&app, &session, path, body).await;
                assert_eq!(status, StatusCode::OK, "{path} {response}");
                response
            };
            let (mut selection, first) = prefetch_overview_in_new_tab(&app, &session).await;
            let image = ImageId::from(first["imageId"].as_str().unwrap());
            let t = annotation_target(&selection, &first);
            let displayed = post("/work/display", t.clone()).await;
            post("/work/command",json!({"target":t,"expectedRevision":displayed["revision"],"operationId":"annotate","intent":{"kind":"confirm","changes":[]}})).await;
            let before;
            if legacy {
                let selection = json!({"taskId":task_id,"kind":"review","variant":"overview"});
                let assigned = post(
                    "/datasets/ds/work-items/claim",
                    json!({"selection":selection}),
                )
                .await;
                let id = assigned["assignmentId"].as_str().unwrap();
                post(
                    "/datasets/ds/work-items/display",
                    json!({"assignmentId":id,"taskId":task_id,"imageId":image,"kind":"review"}),
                )
                .await;
                before = repo.load_events(&image).await.unwrap().len();
                let state = repo.load_image_state(&image).await.unwrap();
                let query =
                    format!("assignmentId={id}&imageId={image}&taskId={task_id}&kind=review");
                if add_object {
                    let config = repo.load_dataset_config().await.unwrap();
                    let change = labello_domain::ReviewCorrectionChange::Add {
                        annotation_id: "missing".into(),
                        class_id: "pixel".into(),
                        geometry: labello_domain::AnnotationGeometry::BoundingBox(
                            labello_domain::BoundingBox {
                                x: 0.1,
                                y: 0.1,
                                width: 0.5,
                                height: 0.5,
                            },
                        ),
                    };
                    post(&format!("/datasets/ds/images/{image}/review-corrections?{query}"),json!({"correctionId":"legacy","round":state.review_round(&task_id),"targetFingerprint":state.review_target_fingerprint(config.task(&task_id).unwrap()),"changes":[change],"reason":null})).await;
                } else {
                    let target = &state.workflow_assignments
                        [&labello_domain::AssignmentId::from(id)]
                        .review_target;
                    post(&format!("/datasets/ds/images/{image}/reviews?{query}"),json!({"reviewId":"legacy","target":target,"reviewerUserId":"admin","decision":"approved","timestamp":labello_domain::now(),"comment":null})).await;
                }
            } else {
                selection["kind"] = "review".into();
                let item =
                    post("/work/acquire", json!({"selection":selection})).await["item"].clone();
                let mut target = annotation_target(&selection, &item);
                target["kind"] = "review".into();
                let visit = post("/work/display", target.clone()).await;
                before = repo.load_events(&image).await.unwrap().len();
                let intent = if add_object {
                    json!({"kind":"submitCorrection","changes":[{"kind":"annotation","change":{"kind":"add","annotationId":"missing","classId":"pixel","geometry":{"kind":"box","x":0.1,"y":0.1,"width":0.5,"height":0.5}}}]})
                } else {
                    json!({"kind":"approveUnchanged"})
                };
                let cmd = json!({"target":target,"expectedRevision":visit["revision"],"intent":intent,"operationId":"complete"});
                let result = post("/work/command", cmd.clone()).await;
                assert_eq!(post("/work/command", cmd).await, result);
            }
            let events = repo.load_events(&image).await.unwrap();
            let state = repo.rebuild_image_state(&image).await.unwrap();
            let task = &state.task_states[&task_id];
            let credits = activity_counts(&setup, "admin").await;
            if !legacy && !add_object {
                let path = format!("/datasets/ds/inspect/{image}/return");
                post(&path, json!({"requestId":"inspect-review","taskIds":[task_id],"expectedSequence":state.current_sequence.to_string(),"reason":"Confirm the empty image"})).await;
                let reviewer = repo.load_events(&image).await.unwrap().pop().unwrap();
                let reopened = post("/work/acquire", json!({"selection":selection})).await;
                let reason = &reopened["item"]["editor"]["review"]["returnReasons"][0];
                assert_eq!(reason["reason"], "Confirm the empty image");
                assert_eq!(reason["action"], "inspectionReturn");
                assert_eq!(reason["actorUserId"], reviewer.actor_user_id.as_str());
                assert_eq!(reason["timestamp"], reviewer.timestamp.to_rfc3339());
                let (status, feedback) = import_json_request(
                    &setup,
                    "GET",
                    &format!("/datasets/ds/images/{image}/reasons"),
                    "admin",
                    None,
                    Value::Null,
                )
                .await;
                assert_eq!(status, StatusCode::OK);
                assert!(
                    feedback
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|r| r["action"] == "work_returned_to_review"
                            && r["text"] == reason["reason"]
                            && r["actorUserId"] == reason["actorUserId"])
                );
            }
            outcomes.push((
                events[before..]
                    .iter()
                    .map(|e| e.payload.event_type())
                    .collect::<Vec<_>>(),
                task.status.clone(),
                task.outcome.clone(),
                state.active_annotations().count(),
                credits.confirmed_review_items,
                credits.counts,
            ));
        }
        assert_eq!(outcomes[0], outcomes[1]);
    }
}

#[tokio::test]
async fn exhausted_reviewer_reopens_the_latest_approval_once() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let setup = router(state.clone());
    create_dataset(&setup).await;
    configure_pixel_task(&setup).await;
    upload_test_image(&setup, "one.png", &png_bytes(8, 8)).await;
    upload_test_image(&setup, "two.png", &png_bytes(10, 8)).await;
    let repo = state.repo(&"ds".into()).unwrap();
    let mut metadata = repo.load_dataset_config().await.unwrap();
    let mut reviewer = metadata.role_assignments[0].clone();
    reviewer.user_id = "peer".into();
    reviewer.roles = BTreeSet::from([DatasetRole::Reviewer]);
    metadata.role_assignments.push(reviewer);
    repo.save_dataset(&metadata).await.unwrap();
    activity_counts(&setup, "peer").await;
    let author = state.create_session("admin".into()).unwrap();
    let peer = state.create_session("peer".into()).unwrap();
    let app = production_router(state);
    let post = async |session: &crate::session::SessionTokens, path: &str, body: Value| {
        let (status, response) = workspace_post(&app, session, path, body).await;
        assert_eq!(status, StatusCode::OK, "{path}");
        response
    };
    let (tab, item) = prefetch_overview_in_new_tab(&app, &author).await;
    let target = annotation_target(&tab, &item);
    let view = post(&author, "/work/display", target.clone()).await;
    post(&author,"/work/command",json!({"target":target,"expectedRevision":view["revision"],"operationId":"complete","intent":{"kind":"confirm","changes":[]}})).await;
    let second = post(&author, "/work/acquire", json!({"selection":tab})).await;
    let target = annotation_target(&tab, &second["item"]);
    let view = post(&author, "/work/display", target.clone()).await;
    post(
        &author,
        "/work/command",
        json!({"target":target, "expectedRevision":view["revision"],
        "operationId":"complete-second","intent":{"kind":"confirm","changes":[]}}),
    )
    .await;
    let peer_tab = post(&peer, "/workspaces", Value::Null).await;
    let selection = json!({"workspaceToken":peer_tab["workspaceToken"],"datasetId":"ds","taskId":tab["taskId"],"variant":"overview","kind":"review"});
    let acquire = json!({"selection":selection});
    let approve = async |operation: &str| {
        let item = post(&peer, "/work/acquire", acquire.clone()).await["item"].clone();
        let mut target = annotation_target(&selection, &item);
        target["kind"] = "review".into();
        let view = post(&peer, "/work/display", target.clone()).await;
        post(
            &peer,
            "/work/command",
            json!({"target":target, "expectedRevision":view["revision"],
            "operationId":operation, "intent":{"kind":"approveUnchanged"}}),
        )
        .await;
        item
    };
    let earlier = approve("approve-first").await;
    let item = approve("approve-second").await;
    assert_ne!(earlier["imageId"], item["imageId"]);
    let image = ImageId::from(item["imageId"].as_str().unwrap());
    let previous = repo.load_image_state(&image).await.unwrap();
    assert_eq!(
        post(&peer, "/work/acquire", acquire.clone()).await["outcome"],
        "empty"
    );
    let boundary = post(&peer, "/work/queue-choices", acquire).await;
    assert_eq!(
        boundary["previousReview"],
        json!({"imageId":image,"assignmentId":item["assignmentId"]})
    );
    let request = json!({"selection":selection,"previousReview":boundary["previousReview"],"operationId":"previous"});
    let invalid_csrf = crate::session::SessionTokens {
        cookie: peer.cookie.clone(),
        csrf: String::new(),
    };
    let (status, error) = workspace_post(
        &app,
        &invalid_csrf,
        "/work/review-previous",
        request.clone(),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(error["code"], "csrfFailure");
    assert_eq!(
        workspace_post(&app, &author, "/work/review-previous", request.clone())
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    let mut stale = request.clone();
    stale["previousReview"]["assignmentId"] = "unrelated".into();
    assert_eq!(
        workspace_post(&app, &peer, "/work/review-previous", stale.clone())
            .await
            .0,
        StatusCode::CONFLICT
    );
    let reopened = post(&peer, "/work/review-previous", request.clone()).await;
    assert_eq!(reopened["outcome"], "navigated");
    assert_ne!(
        reopened["target"]["item"]["assignmentId"],
        item["assignmentId"]
    );
    let sequence = repo
        .load_image_state(&image)
        .await
        .unwrap()
        .current_sequence;
    assert_eq!(
        post(&peer, "/work/review-previous", request.clone()).await,
        reopened
    );
    assert_eq!(
        workspace_post(&app, &peer, "/work/review-previous", stale)
            .await
            .0,
        StatusCode::CONFLICT
    );
    let tab2 = post(&peer, "/workspaces", Value::Null).await;
    let mut other = request.clone();
    other["selection"]["workspaceToken"] = tab2["workspaceToken"].clone();
    assert_eq!(
        workspace_post(&app, &peer, "/work/review-previous", other)
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        repo.load_image_state(&image)
            .await
            .unwrap()
            .current_sequence,
        sequence
    );
    let displayed = post(&peer, "/work/display", reopened["target"].clone()).await;
    let mut active = request.clone();
    active["operationId"] = "while-displayed".into();
    assert_eq!(
        workspace_post(&app, &peer, "/work/review-previous", active)
            .await
            .0,
        StatusCode::CONFLICT
    );
    let after = repo.rebuild_image_state(&image).await.unwrap();
    assert_eq!(previous.task_states, after.task_states);
    assert_eq!(previous.reviews, after.reviews);
    let restarted = production_router(ApiState::new(temp.path()));
    assert_eq!(
        workspace_post(&restarted, &peer, "/work/review-previous", request.clone())
            .await
            .1,
        reopened
    );
    let back = post(
        &peer,
        "/work/command",
        json!({"target":reopened["target"], "expectedRevision":displayed["revision"],
        "operationId":"back", "intent":{"kind":"previous"}}),
    )
    .await;
    assert_eq!(back["target"]["item"]["imageId"], earlier["imageId"]);
    post(&peer, "/work/display", back["target"].clone()).await;
    post(&peer, "/work/release", reopened["target"].clone()).await;
    let mut stale_boundary = request.clone();
    stale_boundary["operationId"] = "while-on-another-image".into();
    assert_eq!(
        workspace_post(&app, &peer, "/work/review-previous", stale_boundary)
            .await
            .0,
        StatusCode::CONFLICT
    );
    post(&peer, "/work/leave", selection.clone()).await;
    assert_eq!(
        workspace_post(&app, &peer, "/work/review-previous", request.clone())
            .await
            .0,
        StatusCode::CONFLICT
    );
    let sequence = repo
        .load_image_state(&image)
        .await
        .unwrap()
        .current_sequence;
    metadata
        .role_assignments
        .retain(|grant| grant.user_id.as_str() != "peer");
    repo.save_dataset(&metadata).await.unwrap();
    let (status, _) = workspace_post(&app, &peer, "/work/review-previous", request).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(
        repo.load_image_state(&image)
            .await
            .unwrap()
            .current_sequence,
        sequence
    );
}

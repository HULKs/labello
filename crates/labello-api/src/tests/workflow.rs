#[tokio::test]
async fn offline_sync_is_authenticated_and_bound_to_caller() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    let body = json!({
        "schemaVersion": 2,
        "datasetId": "ds",
        "userId": "admin",
        "fragments": []
    })
    .to_string();

    let unauthenticated = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets/ds/offline-sync")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauthenticated.status(), StatusCode::UNAUTHORIZED);

    let wrong_user = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets/ds/offline-sync")
                .header("x-test-user-id", "someone_else")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(wrong_user.status(), StatusCode::UNAUTHORIZED);

    let timestamp = labello_domain::now().to_rfc3339();
    let spoofed_record = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets/ds/offline-sync")
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "schemaVersion": 2,
                        "datasetId": "ds",
                        "userId": "admin",
                        "fragments": [{
                            "imageId": "img_1",
                            "baseSequence": 0,
                            "events": [{
                                "schemaVersion": 2,
                                "eventSequence": 1,
                                "eventId": "evt_1",
                                "imageId": "img_1",
                                "type": "review_recorded",
                                "actorUserId": "admin",
                                "actorRole": "reviewer",
                                "timestamp": timestamp.clone(),
                                "payload": {
                                    "kind": "review_recorded",
                                    "review": {
                                        "reviewId": "rev_1",
                                        "target": {
                                            "targetType": "task",
                                            "task_id": "task_1"
                                        },
                                        "reviewerUserId": "someone_else",
                                        "decision": "approved",
                                        "timestamp": timestamp,
                                        "comment": null
                                    }
                                }
                            }]
                        }]
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(spoofed_record.status(), StatusCode::BAD_REQUEST);

    let authenticated = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets/ds/offline-sync")
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(authenticated.status(), StatusCode::OK);
}

#[tokio::test]
async fn offline_sync_rejects_authoritative_fields_and_server_owned_mutations() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    let mutation = json!({
        "kind": "annotation_upsert",
        "annotationId": "ann_1",
        "expectedVersion": null,
        "taskId": "task_1",
        "classId": "person",
        "annotationType": "bounding_box",
        "source": { "source": "human" },
        "geometry": {
            "type": "bounding_box",
            "geometry": { "x": 0.1, "y": 0.1, "width": 0.2, "height": 0.2 }
        },
        "reason": null
    });

    let forged = [
        ("actorUserId", json!("someone_else")),
        ("timestamp", json!("2026-01-02T03:04:05Z")),
        ("version", json!(99)),
        ("origin", json!({ "origin": "native", "legacyV2": false })),
        ("objectGroupId", json!("forged_group")),
    ];
    for (field, value) in forged {
        let mut mutation = mutation.clone();
        mutation[field] = value;
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/datasets/ds/offline-sync")
                    .header("x-test-user-id", "admin")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "schemaVersion": 3,
                            "datasetId": "ds",
                            "userId": "admin",
                            "fragments": [{
                                "imageId": "img_1",
                                "baseSequence": 0,
                                "mutations": [mutation]
                            }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            response.status(),
            StatusCode::BAD_REQUEST,
            "accepted {field}"
        );
    }

    for kind in ["import_initialized", "migration_disposition_changed"] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/datasets/ds/offline-sync")
                    .header("x-test-user-id", "admin")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({
                            "schemaVersion": 3,
                            "datasetId": "ds",
                            "userId": "admin",
                            "fragments": [{
                                "imageId": "img_1",
                                "baseSequence": 0,
                                "mutations": [{ "kind": kind }]
                            }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            response.status(),
            StatusCode::BAD_REQUEST,
            "accepted {kind}"
        );
    }
}

#[tokio::test]
async fn ordinary_event_ingresses_reject_server_owned_payloads() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    let png = png_bytes(2, 2);
    let image_id = ImageId::from_blake3_hex(blake3::hash(&png).to_hex().as_ref());
    upload_test_image(&app, "server-owned.png", &png).await;
    let assignment = claim_assignment(&app, "admin", "annotation").await;
    let timestamp = labello_domain::now().to_rfc3339();
    let query = format!(
        "assignmentId={}&imageId={}&taskId={}&kind=annotation",
        assignment["assignmentId"].as_str().unwrap(),
        image_id,
        urlencoding::encode(assignment["taskId"].as_str().unwrap())
    );
    let annotation = json!({
        "annotationId": "ann_server_owned",
        "version": 2,
        "taskId": "bounding_box:pixel",
        "classId": "pixel",
        "type": "bounding_box",
        "source": {
            "source": "reviewer_correction",
            "correction_id": "cor_server_owned"
        },
        "geometry": {
            "type": "bounding_box",
            "geometry": { "x": 0.1, "y": 0.1, "width": 0.5, "height": 0.5 }
        },
        "authorUserId": "admin",
        "createdAt": timestamp,
        "updatedAt": timestamp,
        "deleted": false
    });
    let task_state = json!({
        "taskId": "bounding_box:pixel",
        "status": "pending",
        "outcome": null,
        "assignedTo": null,
        "completedBy": null,
        "completedAt": null,
        "updatedAt": timestamp
    });
    let hash = "0000000000000000000000000000000000000000000000000000000000000000";
    let payloads = vec![
        (
            "assignment_updated",
            json!({
                "kind": "assignment_updated",
                "assignment": assignment
            }),
        ),
        (
            "reviewer_correction_recorded",
            json!({
                "kind": "reviewer_correction_recorded",
                "correction": {
                    "correctionId": "cor_server_owned",
                    "assignmentId": "asg_server_owned",
                    "annotationId": "ann_server_owned",
                    "previousVersion": 1,
                    "correctedVersion": 2,
                    "taskId": "bounding_box:pixel",
                    "reviewerUserId": "admin",
                    "timestamp": timestamp,
                    "reason": null
                },
                "annotation": annotation,
                "review": {
                    "reviewId": "rev_server_owned",
                    "target": {
                        "targetType": "annotation_version",
                        "annotation_id": "ann_server_owned",
                        "version": 2
                    },
                    "reviewerUserId": "admin",
                    "decision": "rejected",
                    "timestamp": timestamp,
                    "comment": null
                },
                "task_state": {
                    "taskId": "bounding_box:pixel",
                    "status": "completed",
                    "outcome": "reviewer_corrected",
                    "assignedTo": null,
                    "completedBy": "admin",
                    "completedAt": timestamp,
                    "updatedAt": timestamp
                },
                "assignments": []
            }),
        ),
        (
            "import_initialized",
            json!({
                "kind": "import_initialized",
                "import_id": "imp_server_owned",
                "annotations": [],
                "task_initializations": [],
                "migration_target_sets": []
            }),
        ),
        (
            "imported_task_reopened",
            json!({
                "kind": "imported_task_reopened",
                "task_state": task_state,
                "reason": "server owned"
            }),
        ),
        (
            "import_coverage_included",
            json!({
                "kind": "import_coverage_included",
                "task_state": task_state,
                "reason": "server owned"
            }),
        ),
        (
            "migration_disposition_changed",
            json!({
                "kind": "migration_disposition_changed",
                "task_id": "bounding_box:pixel",
                "object_group_id": "group_1",
                "disposition": {
                    "dispositionVersion": 1,
                    "status": { "status": "pending" }
                }
            }),
        ),
        (
            "migration_disposition_reopened",
            json!({
                "kind": "migration_disposition_reopened",
                "task_id": "bounding_box:pixel",
                "object_group_id": "group_1",
                "disposition": {
                    "dispositionVersion": 2,
                    "status": { "status": "pending" }
                }
            }),
        ),
        (
            "migration_dependency_marked",
            json!({
                "kind": "migration_dependency_marked",
                "task_id": "bounding_box:pixel",
                "object_group_id": "group_1",
                "marker": {
                    "markerVersion": 1,
                    "kind": "guide_unavailable",
                    "requiredDispositionVersion": 1,
                    "eventId": "evt_dependency",
                    "timestamp": timestamp
                }
            }),
        ),
        (
            "migration_dependency_cleared",
            json!({
                "kind": "migration_dependency_cleared",
                "task_id": "bounding_box:pixel",
                "object_group_id": "group_1",
                "marker_version": 1
            }),
        ),
        (
            "migration_pass_started",
            json!({
                "kind": "migration_pass_started",
                "pass": {
                    "passId": "pass_1",
                    "assignmentId": "asg_server_owned",
                    "taskId": "bounding_box:pixel",
                    "expectedTargetSetHash": hash,
                    "startingStateHash": hash,
                    "actorUserId": "admin",
                    "startedAt": timestamp,
                    "items": []
                }
            }),
        ),
        (
            "migration_pass_item_recorded",
            json!({
                "kind": "migration_pass_item_recorded",
                "pass_id": "pass_1",
                "item": {
                    "objectGroupId": "group_1",
                    "guideAnnotationVersion": 1,
                    "guideDeleted": false,
                    "dispositionVersion": 1,
                    "action": { "action": "kept" },
                    "eventId": "evt_pass_item"
                }
            }),
        ),
        (
            "migration_full_image_confirmed",
            json!({
                "kind": "migration_full_image_confirmed",
                "confirmation": {
                    "taskId": "bounding_box:pixel",
                    "targetSetHash": hash,
                    "stateHash": hash,
                    "confirmationHash": hash,
                    "actorUserId": "admin",
                    "timestamp": timestamp
                }
            }),
        ),
    ];

    for (event_type, payload) in payloads {
        let ingresses = [
            (
                "direct append",
                format!("/datasets/ds/images/{image_id}/events?{query}"),
                json!({ "payload": payload }),
            ),
            (
                "annotation batch",
                format!("/datasets/ds/images/{image_id}/annotation-batch?{query}"),
                json!({ "payloads": [payload], "complete": false }),
            ),
            (
                "admin repair",
                format!("/datasets/ds/images/{image_id}/admin/events"),
                json!({ "payload": payload }),
            ),
            (
                "offline sync",
                "/datasets/ds/offline-sync".to_string(),
                json!({
                    "schemaVersion": 2,
                    "datasetId": "ds",
                    "userId": "admin",
                    "fragments": [{
                        "imageId": image_id,
                        "baseSequence": 0,
                        "events": [{
                            "schemaVersion": 2,
                            "eventSequence": 1,
                            "eventId": "evt_server_owned",
                            "imageId": image_id,
                            "type": event_type,
                            "actorUserId": "admin",
                            "actorRole": "data_admin",
                            "timestamp": timestamp,
                            "payload": payload
                        }]
                    }]
                }),
            ),
        ];

        for (ingress, uri, body) in ingresses {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header("x-test-user-id", "admin")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                response.status(),
                StatusCode::BAD_REQUEST,
                "{ingress} accepted {event_type}"
            );
        }
    }
}

#[tokio::test]
async fn validates_review_targets_and_completes_after_one_final_approval() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task_review(&app, "approval").await;
    let png = png_bytes(2, 2);
    let image_id = ImageId::from_blake3_hex(blake3::hash(&png).to_hex().as_ref());
    upload_test_image(&app, "review.png", &png).await;
    let timestamp = labello_domain::now().to_rfc3339();

    append_test_event(
        &app,
        &image_id,
        json!({
            "kind": "annotation_version_created",
            "annotation": {
                "annotationId": "ann_1",
                "version": 1,
                "taskId": "bounding_box:pixel",
                "classId": "pixel",
                "type": "bounding_box",
                "source": { "source": "human" },
                "geometry": {
                    "type": "bounding_box",
                    "geometry": { "x": 0.1, "y": 0.1, "width": 0.5, "height": 0.5 }
                },
                "authorUserId": "admin",
                "createdAt": timestamp,
                "updatedAt": timestamp,
                "deleted": false
            },
            "previous_version": null,
            "reason": null
        }),
    )
    .await;
    submit_test_task(&app, &image_id).await;

    let wrong_image = post_test_review(
        &app,
        &image_id,
        "admin",
        "review_wrong_image",
        json!({ "targetType": "image", "image_id": "another_image" }),
        "approved",
    )
    .await;
    assert_eq!(wrong_image.status(), StatusCode::CONFLICT);
    let unknown_task = post_test_review(
        &app,
        &image_id,
        "admin",
        "review_unknown_task",
        json!({ "targetType": "task", "task_id": "unknown" }),
        "approved",
    )
    .await;
    assert_eq!(unknown_task.status(), StatusCode::CONFLICT);
    let stale_disposition = post_test_review(
        &app,
        &image_id,
        "admin",
        "review_stale_disposition",
        json!({
            "targetType": "migration_disposition",
            "task_id": "bounding_box:pixel",
            "object_group_id": "group_1",
            "disposition_version": 1
        }),
        "approved",
    )
    .await;
    assert_eq!(stale_disposition.status(), StatusCode::CONFLICT);
    let stale_confirmation = post_test_review(
        &app,
        &image_id,
        "admin",
        "review_stale_confirmation",
        json!({
            "targetType": "migration_confirmation",
            "task_id": "bounding_box:pixel",
            "confirmation_hash": "0000000000000000000000000000000000000000000000000000000000000000"
        }),
        "approved",
    )
    .await;
    assert_eq!(stale_confirmation.status(), StatusCode::CONFLICT);
    let missing_version = post_test_review(
        &app,
        &image_id,
        "admin",
        "review_missing_version",
        json!({
            "targetType": "annotation_version",
            "annotation_id": "ann_1",
            "version": 2
        }),
        "approved",
    )
    .await;
    assert_eq!(missing_version.status(), StatusCode::CONFLICT);

    let object_review = post_test_review(
        &app,
        &image_id,
        "admin",
        "review_object",
        json!({
            "targetType": "annotation_version",
            "annotation_id": "ann_1",
            "version": 1
        }),
        "approved",
    )
    .await;
    assert_eq!(object_review.status(), StatusCode::OK);
    assert_eq!(
        load_test_image_state(&app, &image_id).await["taskStates"]["bounding_box:pixel"]["status"],
        "submitted"
    );

    let approval = post_test_review(
        &app,
        &image_id,
        "admin",
        "review_first",
        json!({ "targetType": "task", "task_id": "bounding_box:pixel" }),
        "approved",
    )
    .await;
    assert_eq!(approval.status(), StatusCode::OK);
    assert_eq!(
        load_test_image_state(&app, &image_id).await["taskStates"]["bounding_box:pixel"]["status"],
        "completed"
    );

    assert!(claim_assignment(&app, "reviewer_2", "review").await.is_null());

    configure_pixel_task_review(&app, "none").await;
    let disabled = claim_assignment(&app, "admin", "review").await;
    assert!(disabled.is_null());
}

#[tokio::test]
async fn task_review_rejection_without_corrections_is_rejected() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task_review(&app, "approval").await;
    let png = png_bytes(3, 2);
    let image_id = ImageId::from_blake3_hex(blake3::hash(&png).to_hex().as_ref());
    upload_test_image(&app, "rejection.png", &png).await;
    submit_test_task(&app, &image_id).await;

    let rejection = post_test_review(
        &app,
        &image_id,
        "admin",
        "review_rejected",
        json!({ "targetType": "task", "task_id": "bounding_box:pixel" }),
        "rejected",
    )
    .await;
    assert_eq!(rejection.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        load_test_image_state(&app, &image_id).await["taskStates"]["bounding_box:pixel"]["status"],
        "submitted"
    );
}

#[tokio::test]
async fn annotation_completion_without_review_completes_task() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task_review(&app, "none").await;
    let png = png_bytes(2, 4);
    let image_id = ImageId::from_blake3_hex(blake3::hash(&png).to_hex().as_ref());
    upload_test_image(&app, "no-review.png", &png).await;

    submit_test_task(&app, &image_id).await;

    assert_eq!(
        load_test_image_state(&app, &image_id).await["taskStates"]["bounding_box:pixel"]["status"],
        "completed"
    );
    assert!(claim_assignment(&app, "admin", "review").await.is_null());
}

#[tokio::test]
async fn correction_starts_a_new_review_round() {
    let fixture = api_review_revision_fixture(Some("approved")).await;
    let response = post_assignment_action(&fixture.app, "reviewer_2", "reopen", &fixture.original).await;
    let assignment = response_json(response).await;
    let before = load_test_image_state(&fixture.app, &fixture.image_id).await;
    let context = &before["reviewAssignmentContexts"][assignment["assignmentId"].as_str().unwrap()];
    let submission = json!({"correctionId":"revision-corrections", "round":context["round"], "targetFingerprint":context["targetFingerprint"], "reason":"corrected objects", "changes":[
        {"kind":"edit","annotation_id":"ann_1","expected_version":1,"geometry":{"type":"bounding_box","geometry":{"x":0.2,"y":0.2,"width":0.3,"height":0.4}}},
        {"kind":"add","annotation_id":"added-by-reviewer","class_id":"pixel","geometry":{"type":"bounding_box","geometry":{"x":0.6,"y":0.6,"width":0.2,"height":0.2}}}
    ]});
    let mut empty = submission.clone(); empty["changes"] = json!([]);
    assert_eq!(post_api_review_corrections(&fixture.app, "reviewer_2", &assignment, empty).await.status(), StatusCode::BAD_REQUEST);
    assert_eq!(post_api_review_corrections(&fixture.app, "admin", &assignment, submission.clone()).await.status(), StatusCode::UNAUTHORIZED);
    let (first, retry) = tokio::join!(post_api_review_corrections(&fixture.app, "reviewer_2", &assignment, submission.clone()), post_api_review_corrections(&fixture.app, "reviewer_2", &assignment, submission.clone()));
    assert_eq!(first.status(), StatusCode::OK, "{}", response_json(first).await);
    assert_eq!(retry.status(), StatusCode::OK);
    let after = response_json(retry).await;
    assert_eq!(after["taskStates"][&fixture.task_id]["status"], "submitted");
    assert_eq!(after["taskStates"][&fixture.task_id]["outcome"], Value::Null);
    assert_ne!(after["reviewRounds"], before["reviewRounds"]);
    let fresh = claim_assignment(&fixture.app, "reviewer_2", "review").await;
    assert_ne!(fresh["assignmentId"], assignment["assignmentId"]);
    assert_eq!(post_test_review(&fixture.app, &fixture.image_id, "reviewer_2", "too-early-final", json!({"targetType":"task","task_id":fixture.task_id}), "approved").await.status(), StatusCode::CONFLICT);
    for (id, version) in [("ann_1",2),("added-by-reviewer",1)] {
        assert_eq!(post_test_review(&fixture.app, &fixture.image_id, "reviewer_2", &format!("approve-{id}"), json!({"targetType":"annotation_version","annotation_id":id,"version":version}), "approved").await.status(), StatusCode::OK);
    }
    assert_eq!(post_test_review(&fixture.app, &fixture.image_id, "reviewer_2", "fresh-final", json!({"targetType":"task","task_id":fixture.task_id}), "approved").await.status(), StatusCode::OK);
    let state = fixture.repository.rebuild_image_state(&fixture.image_id).await.unwrap();
    assert_eq!(state.task_states[&TaskId::from(fixture.task_id)].status, TaskStatus::Completed);
}

#[tokio::test]
async fn reviewer_bbox_correction_resubmits_idempotent_and_cancels_competitors() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    let (image_id, task_id) = prepare_correction_task(&app, false, true, "correct-box.png").await;
    let assignment = claim_assignment_for_task(&app, "admin", "review", &task_id).await;
    assert!(claim_assignment_for_task(&app, "reviewer_2", "review", &task_id).await.is_null());
    let request = json!({
        "correctionId": "cor_api_bbox",
        "annotationId": "ann_1",
        "expectedVersion": 1,
        "geometry": {
            "type": "bounding_box",
            "geometry": { "x": 0.2, "y": 0.2, "width": 0.3, "height": 0.4 }
        },
        "reason": "box was too loose"
    });

    let mut stale_request = request.clone();
    stale_request["expectedVersion"] = json!(0);
    let stale = post_test_correction(&app, &image_id, "admin", &assignment, stale_request).await;
    assert_eq!(stale.status(), StatusCode::CONFLICT);
    let corrected =
        post_test_correction(&app, &image_id, "admin", &assignment, request.clone()).await;
    assert_eq!(corrected.status(), StatusCode::OK);
    let body = to_bytes(corrected.into_body(), usize::MAX).await.unwrap();
    let event: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(event["payload"]["kind"], "review_correction_submitted");
    let retry = post_test_correction(&app, &image_id, "admin", &assignment, request).await;
    assert_eq!(retry.status(), StatusCode::OK);
    let body = to_bytes(retry.into_body(), usize::MAX).await.unwrap();
    let retry_event: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(retry_event["eventId"], event["eventId"]);

    let state = load_test_image_state(&app, &image_id).await;
    assert_eq!(state["annotations"]["ann_1"].as_array().unwrap().len(), 2);
    assert_eq!(state["annotations"]["ann_1"][1]["authorUserId"], "admin");
    assert_eq!(
        state["annotations"]["ann_1"][1]["revisionSource"]["source"],
        "reviewer_correction"
    );
    assert_eq!(state["reviews"][0]["decision"], "rejected");
    assert_eq!(state["taskStates"][&task_id]["status"], "submitted");
    assert_eq!(
        state["taskStates"][&task_id]["outcome"],
        Value::Null
    );
    assert_eq!(
        assignment_status_json(&state, assignment["assignmentId"].as_str().unwrap()),
        "completed"
    );
    assert!(
        claim_assignment_for_task(&app, "other_annotator", "annotation", &task_id)
            .await
            .is_null()
    );

    let stats = get_test_stats(&app).await;
    assert_eq!(stats["completedTasks"], 0);
    assert_eq!(stats["needsCorrectionTasks"], 0);
    assert_eq!(stats["awaitingReviewTasks"], 1);
    for removed in ["reviewedTasks", "approvedTasks", "rejectedTasks", "reviewerCorrectedTasks", "finalizedTasks", "unreviewedTasks"] {
        assert!(stats.get(removed).is_none());
    }

    let typed: labello_domain::DatasetStats = serde_json::from_value(stats.clone()).unwrap();
    assert_eq!(typed.scoring_version, Some(1));
    let mut total = labello_domain::ScoreDay::default();
    for person in typed.contributors.unwrap().values() {
        for day in &person.history { total.add(&day.score); }
    }
    assert_eq!(total.labels, 1);
    assert_eq!(total.labeling, 2700); // Manual box plus the first focus window.
    assert_eq!(total.reviewing, 600);
    assert_eq!(total.deductions, 1000);
    assert_eq!(total.corrections, 0);
    // Rebuilding every repository/cache after deployment must preserve exact credit.
    let restarted = router(ApiState::new(temp.path()));
    assert_eq!(get_test_stats(&restarted).await["contributors"], stats["contributors"]);
    assert_eq!(post_test_review(&app, &image_id, "admin", "approve-corrected", json!({"targetType":"annotation_version","annotation_id":"ann_1","version":2}), "approved").await.status(), StatusCode::OK);
    let approved: labello_domain::DatasetStats = serde_json::from_value(get_test_stats(&app).await).unwrap();
    let mut after_approval = labello_domain::ScoreDay::default();
    for person in approved.contributors.unwrap().values() {
        for day in &person.history { after_approval.add(&day.score); }
    }
    assert_eq!(after_approval.labels, 1);
    assert_eq!(after_approval.reviewing, 600);
    assert_eq!(after_approval.deductions, 1000);
    assert_eq!(after_approval.corrections, 400);
}

#[tokio::test]
async fn reviewer_keypoint_correction_uses_server_provenance_and_ignores_retired_config_flag() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    let (image_id, task_id) = prepare_correction_task(&app, true, true, "correct-pose.png").await;
    let assignment = claim_assignment_for_task(&app, "admin", "review", &task_id).await;
    let response = post_test_correction(
        &app,
        &image_id,
        "admin",
        &assignment,
        json!({
            "correctionId": "cor_api_pose",
            "annotationId": "ann_1",
            "expectedVersion": 1,
            "geometry": {
                "type": "skeleton",
                "geometry": {
                    "keypoints": [{
                        "name": "nose",
                        "state": "visible",
                        "point": { "x": 0.7, "y": 0.4 }
                    }]
                }
            },
            "reason": null
        }),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let state = load_test_image_state(&app, &image_id).await;
    assert_eq!(
        state["annotations"]["ann_1"][1]["geometry"]["geometry"]["keypoints"][0]["point"]["x"],
        0.7
    );
    assert_eq!(
        state["taskStates"][&task_id]["outcome"],
        Value::Null
    );

    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    let (image_id, task_id) = prepare_correction_task(&app, false, false, "disabled.png").await;
    let assignment = claim_assignment_for_task(&app, "admin", "review", &task_id).await;
    let response = post_test_correction(
        &app,
        &image_id,
        "admin",
        &assignment,
        json!({
            "correctionId": "cor_api_disabled",
            "annotationId": "ann_1",
            "expectedVersion": 1,
            "geometry": {
                "type": "bounding_box",
                "geometry": { "x": 0.2, "y": 0.2, "width": 0.3, "height": 0.3 }
            },
            "reason": null
        }),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
}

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
async fn assign_next_uses_camel_case_json_body() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    let png = png_bytes(2, 2);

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
                .body(Body::from(multipart_body("pixel.png", &png)))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(upload.status(), StatusCode::OK);

    let assignment = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets/ds/images/next")
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "taskId": "bounding_box:pixel",
                        "kind": "annotation",
                        "excludedImageIds": []
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(assignment.status(), StatusCode::OK);
    let body = to_bytes(assignment.into_body(), usize::MAX).await.unwrap();
    let assignment: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(assignment["taskId"], "bounding_box:pixel");
    assert!(assignment["expiresAt"].is_string());

    let stale_query = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets/ds/images/next?taskId=bounding_box%3Apixel&kind=annotation")
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(stale_query.status(), StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn assign_next_honors_exact_reclaim_then_exclusions() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "first.png", &png_bytes(2, 2)).await;
    upload_test_image(&app, "second.png", &png_bytes(3, 2)).await;

    let first = claim_assignment(&app, "admin", "annotation").await;
    let exact = claim_assignment_with_body(
        &app,
        "admin",
        json!({
            "taskId": "bounding_box:pixel",
            "kind": "annotation",
            "assignmentId": first["assignmentId"],
            "excludedImageIds": [first["imageId"]]
        }),
    )
    .await;
    assert_eq!(exact.status(), StatusCode::OK);
    let exact: serde_json::Value =
        serde_json::from_slice(&to_bytes(exact.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(exact["assignmentId"], first["assignmentId"]);

    assert_eq!(
        post_assignment_action(&app, "admin", "release", &first)
            .await
            .status(),
        StatusCode::OK
    );
    let different = claim_assignment_with_body(
        &app,
        "admin",
        json!({
            "taskId": "bounding_box:pixel",
            "kind": "annotation",
            "excludedImageIds": [first["imageId"]]
        }),
    )
    .await;
    assert_eq!(different.status(), StatusCode::OK);
    let different: serde_json::Value =
        serde_json::from_slice(&to_bytes(different.into_body(), usize::MAX).await.unwrap())
            .unwrap();
    assert_ne!(different["imageId"], first["imageId"]);
}

#[tokio::test]
async fn assignment_revalidation_is_image_scoped_and_returns_authoritative_state() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "first.png", &png_bytes(2, 2)).await;

    let assignment = claim_assignment(&app, "admin", "annotation").await;
    let image_id = assignment["imageId"].as_str().unwrap();
    let request_body = json!({
        "assignmentId": assignment["assignmentId"],
        "imageId": assignment["imageId"],
        "taskId": assignment["taskId"],
        "kind": "annotation"
    });
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/datasets/ds/images/{image_id}/assignments/revalidate"
                ))
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(request_body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let revalidated: serde_json::Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(
        revalidated["assignment"]["assignmentId"],
        assignment["assignmentId"]
    );
    assert_eq!(revalidated["state"]["imageId"], assignment["imageId"]);
    assert!(
        revalidated["state"]["assignments"]
            .as_array()
            .unwrap()
            .iter()
            .any(|stored| stored["assignmentId"] == assignment["assignmentId"])
    );

    let mismatch = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/datasets/ds/images/{image_id}/assignments/revalidate"
                ))
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "assignmentId": assignment["assignmentId"],
                        "imageId": "img_other",
                        "taskId": assignment["taskId"],
                        "kind": "annotation"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(mismatch.status(), StatusCode::BAD_REQUEST);

    assert_eq!(
        post_assignment_action(&app, "admin", "release", &assignment)
            .await
            .status(),
        StatusCode::OK
    );
    let stale = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/datasets/ds/images/{image_id}/assignments/revalidate"
                ))
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(request_body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(stale.status(), StatusCode::OK);
    let stale: serde_json::Value =
        serde_json::from_slice(&to_bytes(stale.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert!(stale.is_null());
}

#[tokio::test]
async fn assignment_availability_is_batched_authenticated_and_advisory() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "only.png", &png_bytes(2, 2)).await;

    let unauthorized = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/datasets/ds/assignments/availability?kind=annotation")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);

    let stale_available = get_assignment_availability(&app, "admin", "annotation").await;
    assert_eq!(stale_available["kind"], "annotation");
    assert_eq!(
        stale_available["tasks"]["bounding_box:pixel"],
        serde_json::Value::Bool(true)
    );
    assert!(stale_available["reasons"].is_null());
    let related_kinds = stale_available["related"]
        .as_array()
        .unwrap()
        .iter()
        .map(|availability| availability["kind"].as_str().unwrap())
        .collect::<BTreeSet<_>>();
    assert_eq!(
        related_kinds,
        BTreeSet::from(["review"]),
        "one scan should return the other authorized work-view caches"
    );
    let workflow_kinds = stale_available["workflows"]
        .as_array().unwrap().iter()
        .map(|entry| entry["selection"]["kind"].as_str().unwrap())
        .collect::<BTreeSet<_>>();
    assert_eq!(workflow_kinds, BTreeSet::from(["annotation", "review"]),
        "related caches need Objects/Overview availability before changing views");
    let claim = json!({ "selection": { "taskId": "bounding_box:pixel", "kind": "annotation", "variant": "overview" } });
    let (status, competing) = import_json_request(&app, "POST", "/datasets/ds/work-items/claim", "other_annotator", None, claim.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(!competing.is_null());
    assert!(
        import_json_request(&app, "POST", "/datasets/ds/work-items/claim", "admin", None, claim).await.1.is_null(),
        "the claim response remains authoritative when an earlier availability result is stale"
    );
    let reserved = get_assignment_availability(&app, "admin", "annotation").await;
    assert_eq!(
        reserved["tasks"]["bounding_box:pixel"],
        serde_json::Value::Bool(false)
    );

    assert_eq!(
        post_assignment_action(&app, "other_annotator", "release", &competing)
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(reserved["reasons"]["bounding_box:pixel"], "claimed_by_others");
    let released = get_assignment_availability(&app, "admin", "annotation").await;
    assert!(released["reasons"].is_null());
    assert_eq!(
        released["tasks"]["bounding_box:pixel"],
        serde_json::Value::Bool(true)
    );
}

#[tokio::test]
async fn assign_next_rejects_invalid_ids_and_too_many_exclusions() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task(&app).await;

    for request in [
        json!({
            "taskId": "bounding_box:pixel",
            "kind": "annotation",
            "excludedImageIds": (0..labello_domain::MAX_PRELOAD_QUEUE_SIZE + 3).map(|i| format!("img_{i}")).collect::<Vec<_>>()
        }),
        json!({
            "taskId": "bounding_box:pixel",
            "kind": "annotation",
            "excludedImageIds": ["../image"]
        }),
        json!({
            "taskId": "../task",
            "kind": "annotation"
        }),
        json!({
            "taskId": "bounding_box:pixel",
            "kind": "annotation",
            "assignmentId": "../assignment"
        }),
    ] {
        assert_eq!(
            claim_assignment_with_body(&app, "admin", request)
                .await
                .status(),
            StatusCode::BAD_REQUEST
        );
    }
}

#[tokio::test]
async fn assignment_lifecycle_is_exact_owned_and_resumable() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "first.png", &png_bytes(2, 2)).await;
    upload_test_image(&app, "second.png", &png_bytes(3, 2)).await;

    let first = claim_assignment(&app, "admin", "annotation").await;
    let retry = claim_assignment(&app, "admin", "annotation").await;
    assert_eq!(retry["assignmentId"], first["assignmentId"]);

    let timestamp = labello_domain::now().to_rfc3339();
    let query = format!(
        "assignmentId={}&imageId={}&taskId={}&kind=annotation",
        first["assignmentId"].as_str().unwrap(),
        first["imageId"].as_str().unwrap(),
        urlencoding::encode(first["taskId"].as_str().unwrap())
    );
    let wrong_user = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/datasets/ds/images/{}/events?{query}",
                    first["imageId"].as_str().unwrap()
                ))
                .header("x-test-user-id", "other_annotator")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "payload": {
                            "kind": "annotation_version_created",
                            "annotation": {
                                "annotationId": "ann_wrong_user",
                                "version": 1,
                                "taskId": "bounding_box:pixel",
                                "classId": "pixel",
                                "type": "bounding_box",
                                "source": { "source": "human" },
                                "geometry": {
                                    "type": "bounding_box",
                                    "geometry": { "x": 0.1, "y": 0.1, "width": 0.5, "height": 0.5 }
                                },
                                "authorUserId": "other_annotator",
                                "createdAt": timestamp,
                                "updatedAt": timestamp,
                                "deleted": false
                            },
                            "previous_version": null,
                            "reason": null
                        }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(wrong_user.status(), StatusCode::UNAUTHORIZED);

    let completed = post_assignment_action(&app, "admin", "complete", &first).await;
    assert_eq!(completed.status(), StatusCode::OK);
    let first_state =
        load_test_image_state(&app, &ImageId::from(first["imageId"].as_str().unwrap())).await;
    assert_eq!(
        first_state["taskStates"]["bounding_box:pixel"]["status"],
        "submitted"
    );

    let review = claim_assignment(&app, "admin", "review").await;
    let bypass_review = post_assignment_action(&app, "admin", "complete", &review).await;
    assert_eq!(bypass_review.status(), StatusCode::BAD_REQUEST);
    let released_review = post_assignment_action(&app, "admin", "release", &review).await;
    assert_eq!(released_review.status(), StatusCode::OK);

    let next = claim_assignment(&app, "admin", "annotation").await;
    assert_ne!(next["imageId"], first["imageId"]);
    assert_ne!(next["assignmentId"], first["assignmentId"]);
    let released = post_assignment_action(&app, "admin", "release", &next).await;
    assert_eq!(released.status(), StatusCode::OK);
    let reclaimed = claim_assignment(&app, "admin", "annotation").await;
    assert_eq!(reclaimed["imageId"], next["imageId"]);
    assert_ne!(reclaimed["assignmentId"], next["assignmentId"]);
}

#[tokio::test]
async fn cancelled_and_submitted_annotation_assignments_can_be_reopened_exactly() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "first.png", &png_bytes(2, 2)).await;

    let original = claim_assignment(&app, "admin", "annotation").await;
    assert_eq!(
        post_assignment_action(&app, "admin", "release", &original)
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        post_assignment_action(&app, "other_annotator", "reopen", &original)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );

    let reopened = post_assignment_action(&app, "admin", "reopen", &original).await;
    assert_eq!(reopened.status(), StatusCode::OK);
    let reopened: serde_json::Value =
        serde_json::from_slice(&to_bytes(reopened.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(reopened["imageId"], original["imageId"]);
    assert_eq!(reopened["status"], "active");
    assert_ne!(reopened["assignmentId"], original["assignmentId"]);

    let retry = post_assignment_action(&app, "admin", "reopen", &original).await;
    assert_eq!(retry.status(), StatusCode::OK);
    let retry: serde_json::Value =
        serde_json::from_slice(&to_bytes(retry.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(retry["assignmentId"], reopened["assignmentId"]);

    assert_eq!(
        post_assignment_action(&app, "admin", "complete", &reopened)
            .await
            .status(),
        StatusCode::OK
    );
    let resubmitted = post_assignment_action(&app, "admin", "reopen", &reopened).await;
    assert_eq!(resubmitted.status(), StatusCode::OK);
    let resubmitted: serde_json::Value =
        serde_json::from_slice(&to_bytes(resubmitted.into_body(), usize::MAX).await.unwrap())
            .unwrap();
    assert_eq!(resubmitted["imageId"], original["imageId"]);
    assert_ne!(resubmitted["assignmentId"], reopened["assignmentId"]);

    let invalid_kind = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/datasets/ds/assignments/reopen")
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "assignmentId": original["assignmentId"],
                        "imageId": original["imageId"],
                        "taskId": original["taskId"],
                        "kind": "review"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(invalid_kind.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn annotation_batch_validates_atomically_and_returns_resulting_state() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "batch.png", &png_bytes(2, 2)).await;
    let assignment = claim_assignment(&app, "admin", "annotation").await;
    let image_id = assignment["imageId"].as_str().unwrap();
    let query = format!(
        "assignmentId={}&imageId={}&taskId={}&kind=annotation",
        assignment["assignmentId"].as_str().unwrap(),
        image_id,
        urlencoding::encode(assignment["taskId"].as_str().unwrap())
    );
    let annotation = |id: &str| {
        json!({
            "kind": "annotation_version_created",
            "annotation": {
                "annotationId": id,
                "version": 1,
                "taskId": "bounding_box:pixel",
                "classId": "pixel",
                "type": "bounding_box",
                "source": { "source": "human" },
                "geometry": {
                    "type": "bounding_box",
                    "geometry": { "x": 0.1, "y": 0.1, "width": 0.5, "height": 0.5 }
                },
                "authorUserId": "admin",
                "createdAt": labello_domain::now().to_rfc3339(),
                "updatedAt": labello_domain::now().to_rfc3339(),
                "deleted": false
            },
            "previous_version": null,
            "reason": null
        })
    };
    let post = |body: serde_json::Value| {
        app.clone().oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/datasets/ds/images/{image_id}/annotation-batch?{query}"
                ))
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
    };

    let rejected = post(json!({
        "payloads": [
            annotation("ann_1"),
            {
                "kind": "annotation_deleted",
                "annotation_id": "missing",
                "version": 1,
                "reason": null
            }
        ],
        "complete": false
    }))
    .await
    .unwrap();
    assert_eq!(rejected.status(), StatusCode::BAD_REQUEST);
    let state = load_test_image_state(&app, &ImageId::from(image_id)).await;
    assert!(state["annotations"].as_object().unwrap().is_empty());

    let request = json!({
        "payloads": [annotation("ann_1"), annotation("ann_2")],
        "complete": true
    });
    let saved = post(request.clone()).await.unwrap();
    assert_eq!(saved.status(), StatusCode::OK);
    let body = to_bytes(saved.into_body(), usize::MAX).await.unwrap();
    let saved: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(saved["annotations"].as_object().unwrap().len(), 2);
    assert_eq!(saved["annotations"]["ann_1"][0]["version"], 1);
    assert_eq!(
        saved["annotations"]["ann_1"][0]["origin"],
        json!({ "origin": "native", "legacyV2": false })
    );
    assert_eq!(
        saved["annotations"]["ann_1"][0]["revisionSource"],
        json!({ "source": "human", "action": "authored" })
    );
    assert_eq!(
        saved["annotations"]["ann_1"][0]["objectGroupId"],
        serde_json::Value::Null
    );
    let sequence = saved["currentSequence"].as_u64().unwrap();

    let retried = post(request).await.unwrap();
    let retried_status = retried.status();
    let body = to_bytes(retried.into_body(), usize::MAX).await.unwrap();
    assert_eq!(
        retried_status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&body)
    );
    let retried: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(retried["currentSequence"], sequence);
}

#[tokio::test]
async fn concurrent_api_claims_do_not_share_annotation_work() {
    let temp = tempfile::tempdir().unwrap();
    let app = router(ApiState::new(temp.path()));
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "only.png", &png_bytes(2, 2)).await;

    let (first, second) = tokio::join!(
        claim_assignment(&app, "admin", "annotation"),
        claim_assignment(&app, "other_annotator", "annotation")
    );
    assert_eq!(
        usize::from(!first.is_null()) + usize::from(!second.is_null()),
        1
    );
}

#[tokio::test]
async fn assembled_manual_migration_routes_enforce_contract_and_replay_end_to_end() {
    exercise_manual_migration(api_migration_fixture().await).await;
}

#[tokio::test]
async fn v4_migration_and_review_writers_replay_every_prefix() {
    let mut fixture = api_migration_fixture().await;
    fixture.repository.upgrade_v4().await.unwrap();
    fixture.repository.activate_v4().await.unwrap();
    fixture.state = ApiState::new(fixture._temp.path());
    fixture.repository = fixture.state.repo(&"ds".into()).unwrap().as_ref().clone();
    fixture.app = router(fixture.state.clone());
    exercise_manual_migration(fixture).await;
}

async fn exercise_manual_migration(fixture: ApiMigrationFixture) {
    let assignment: Assignment = serde_json::from_value(
        claim_assignment_for_task(
            &fixture.app,
            "annotator",
            "annotation",
            fixture.task_id.as_str(),
        )
        .await,
    )
    .unwrap();
    let initial = migration_state(&fixture.app, &fixture.image_id, "annotator").await;
    let first = migration_expectation(&initial, &fixture.task_id, &fixture.targets[0]);

    let forged_terminal = fixture
        .app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!(
                    "/datasets/ds/images/{}/admin/events",
                    fixture.image_id
                ))
                .header("x-test-user-id", "admin")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "payload": {
                            "kind": "task_state_changed",
                            "task_state": {
                                "taskId": fixture.task_id,
                                "status": "completed",
                                "outcome": "approved",
                                "assignedTo": null,
                                "completedBy": "admin",
                                "completedAt": labello_domain::now(),
                                "updatedAt": labello_domain::now()
                            }
                        }
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(forged_terminal.status(), StatusCode::BAD_REQUEST);

    let missing_key = migration_request(
        &fixture,
        "annotator",
        "skeleton",
        None,
        &labello_client::SaveMigrationSkeletonRequest {
            assignment_id: assignment.assignment_id.clone(),
            pass_id: None,
            target: first.clone(),
            skeleton: migration_skeleton(0.2),
        },
    )
    .await;
    assert_eq!(missing_key.0, StatusCode::BAD_REQUEST);

    let wrong_owner = migration_request(
        &fixture,
        "reviewer_1",
        "skeleton",
        Some("wrong-owner"),
        &labello_client::SaveMigrationSkeletonRequest {
            assignment_id: assignment.assignment_id.clone(),
            pass_id: None,
            target: first.clone(),
            skeleton: migration_skeleton(0.2),
        },
    )
    .await;
    assert_eq!(wrong_owner.0, StatusCode::UNAUTHORIZED);

    let mut wrong_group = first.clone();
    wrong_group.object_group_id = fixture.targets[1].object_group_id.clone();
    let wrong_group = migration_request(
        &fixture,
        "annotator",
        "skeleton",
        Some("wrong-group"),
        &labello_client::SaveMigrationSkeletonRequest {
            assignment_id: assignment.assignment_id.clone(),
            pass_id: None,
            target: wrong_group,
            skeleton: migration_skeleton(0.2),
        },
    )
    .await;
    assert_eq!(wrong_group.0, StatusCode::CONFLICT);

    let mut stale = first.clone();
    stale.expected_guide_annotation_version += 1;
    let stale = migration_request(
        &fixture,
        "annotator",
        "skeleton",
        Some("stale-skeleton"),
        &labello_client::SaveMigrationSkeletonRequest {
            assignment_id: assignment.assignment_id.clone(),
            pass_id: None,
            target: stale,
            skeleton: migration_skeleton(0.2),
        },
    )
    .await;
    assert_eq!(stale.0, StatusCode::CONFLICT);

    let zero_position = migration_request(
        &fixture,
        "annotator",
        "skeleton",
        Some("zero-position-skeleton"),
        &labello_client::SaveMigrationSkeletonRequest {
            assignment_id: assignment.assignment_id.clone(),
            pass_id: None,
            target: first.clone(),
            skeleton: migration_skeleton_without_position(),
        },
    )
    .await;
    assert_eq!(zero_position.0, StatusCode::BAD_REQUEST);
    let safe_error = zero_position.1.to_string();
    assert!(
        safe_error.contains(
            "manual migration skeleton requires at least one positioned keypoint"
        ),
        "{safe_error}"
    );
    for leaked in ["keypoints", "\"x\"", "\"y\"", "img_migration", "images/"] {
        assert!(!safe_error.contains(leaked), "{safe_error}");
    }

    let save = labello_client::SaveMigrationSkeletonRequest {
        assignment_id: assignment.assignment_id.clone(),
        pass_id: None,
        target: first,
        skeleton: migration_skeleton(0.2),
    };
    let saved = successful_migration(
        migration_request(&fixture, "annotator", "skeleton", Some("save-first"), &save).await,
    );
    assert!(matches!(
        saved.cursor,
        Some(labello_domain::MigrationCursor::Object { ref object_group_id, .. })
            if object_group_id == &fixture.targets[1].object_group_id
    ));
    let current_skeleton = saved
        .image_state
        .current_annotation(&fixture.targets[0].reserved_skeleton_annotation_id)
        .unwrap();
    let mut edited_skeleton = current_skeleton.clone();
    edited_skeleton.version += 1;
    edited_skeleton.geometry = AnnotationGeometry::Skeleton(migration_skeleton(0.25));
    edited_skeleton.revision_source = RevisionSource::Human {
        action: HumanRevisionKind::Edited,
    };
    edited_skeleton.author_user_id = UserId::from("admin");
    edited_skeleton.updated_at = now();
    let added_skeleton = AnnotationVersion::native(
        AnnotationId::from("admin_added_skeleton"),
        fixture.task_id.clone(),
        ClassId::from("person"),
        AnnotationType::Skeleton,
        AnnotationGeometry::Skeleton(migration_skeleton(0.3)),
        UserId::from("admin"),
        now(),
    );
    for payload in [
        EventPayload::AnnotationVersionCreated {
            annotation: edited_skeleton,
            previous_version: Some(current_skeleton.version),
            reason: Some("manual repair edit".to_string()),
        },
        EventPayload::AnnotationDeleted {
            annotation_id: current_skeleton.annotation_id.clone(),
            version: current_skeleton.version,
            reason: Some("manual repair delete".to_string()),
        },
        EventPayload::AnnotationVersionCreated {
            annotation: added_skeleton,
            previous_version: None,
            reason: Some("manual repair add".to_string()),
        },
    ] {
        let response = admin_migration_repair_request(&fixture, payload).await;
        assert_eq!(response.0, StatusCode::BAD_REQUEST, "{}", response.1);
    }
    let sequence = saved.image_state.current_sequence;
    let retry = successful_migration(
        migration_request(&fixture, "annotator", "skeleton", Some("save-first"), &save).await,
    );
    assert_eq!(retry.image_state.current_sequence, sequence);

    let revisit = labello_client::RevisitMigrationTargetRequest {
        assignment_id: assignment.assignment_id.clone(),
        pass_id: None,
        target: migration_expectation(&saved.image_state, &fixture.task_id, &fixture.targets[0]),
    };
    let revisited = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "revisit",
            Some("revisit-first"),
            &revisit,
        )
        .await,
    );
    assert!(matches!(
        revisited.cursor,
        Some(labello_domain::MigrationCursor::Object { ref object_group_id, .. })
            if object_group_id == &fixture.targets[0].object_group_id
    ));
    let sequence = revisited.image_state.current_sequence;
    let retry = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "revisit",
            Some("revisit-first"),
            &revisit,
        )
        .await,
    );
    assert_eq!(retry.image_state.current_sequence, sequence);
    let resumed = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "skeleton",
            Some("correct-revisited-first"),
            &labello_client::SaveMigrationSkeletonRequest {
                assignment_id: assignment.assignment_id.clone(),
                pass_id: None,
                target: migration_expectation(
                    &revisited.image_state,
                    &fixture.task_id,
                    &fixture.targets[0],
                ),
                skeleton: migration_skeleton(0.25),
            },
        )
        .await,
    );
    assert!(matches!(
        resumed.cursor,
        Some(labello_domain::MigrationCursor::Object { ref object_group_id, .. })
            if object_group_id == &fixture.targets[1].object_group_id
    ));

    let second =
        migration_expectation(&resumed.image_state, &fixture.task_id, &fixture.targets[1]);
    let exclude = labello_client::ExcludeMigrationTargetRequest {
        assignment_id: assignment.assignment_id.clone(),
        pass_id: None,
        target: second,
        reason: labello_domain::MigrationExclusionReason::ObjectNotPresent,
        note: None,
    };
    let excluded = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "exclude",
            Some("exclude-second"),
            &exclude,
        )
        .await,
    );
    assert_eq!(
        excluded.cursor,
        Some(labello_domain::MigrationCursor::FullImage)
    );
    assert_eq!(excluded.progress.annotated, 1);
    assert_eq!(excluded.progress.excluded, 1);
    let sequence = excluded.image_state.current_sequence;
    let retry = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "exclude",
            Some("exclude-second"),
            &exclude,
        )
        .await,
    );
    assert_eq!(retry.image_state.current_sequence, sequence);

    let target_hash = excluded.image_state.migration_target_sets[&fixture.task_id]
        .target_set_hash
        .clone();
    let state_hash = excluded
        .image_state
        .current_migration_state_hash(&fixture.task_id)
        .unwrap();
    let wrong_task = migration_request(
        &fixture,
        "annotator",
        "passes",
        Some("wrong-task"),
        &labello_client::StartMigrationPassRequest {
            assignment_id: assignment.assignment_id.clone(),
            task_id: fixture.guide_task_id.clone(),
            expected_target_set_hash: target_hash.clone(),
            expected_state_hash: state_hash.clone(),
        },
    )
    .await;
    assert_eq!(wrong_task.0, StatusCode::BAD_REQUEST);
    let mut stale_pass = serde_json::to_value(labello_client::StartMigrationPassRequest {
        assignment_id: assignment.assignment_id.clone(),
        task_id: fixture.task_id.clone(),
        expected_target_set_hash: target_hash.clone(),
        expected_state_hash: state_hash.clone(),
    })
    .unwrap();
    stale_pass["expectedStateHash"] = json!("0".repeat(64));
    let stale_pass = import_json_request(
        &fixture.app,
        "POST",
        &format!("/datasets/ds/images/{}/migration/passes", fixture.image_id),
        "annotator",
        Some("stale-pass"),
        stale_pass,
    )
    .await;
    assert_eq!(stale_pass.0, StatusCode::CONFLICT);

    let pass_request = labello_client::StartMigrationPassRequest {
        assignment_id: assignment.assignment_id.clone(),
        task_id: fixture.task_id.clone(),
        expected_target_set_hash: target_hash,
        expected_state_hash: state_hash,
    };
    let pass = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "passes",
            Some("start-pass"),
            &pass_request,
        )
        .await,
    );
    let pass_id = pass.active_pass.as_ref().unwrap().pass_id.clone();
    let sequence = pass.image_state.current_sequence;
    let retry = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "passes",
            Some("start-pass"),
            &pass_request,
        )
        .await,
    );
    assert_eq!(retry.image_state.current_sequence, sequence);
    assert_eq!(retry.active_pass.unwrap().pass_id, pass_id);

    let keep = labello_client::KeepMigrationTargetRequest {
        assignment_id: assignment.assignment_id.clone(),
        pass_id: pass_id.clone(),
        target: migration_expectation(&pass.image_state, &fixture.task_id, &fixture.targets[0]),
    };
    let kept = successful_migration(
        migration_request(&fixture, "annotator", "keep", Some("keep-first"), &keep).await,
    );
    assert!(matches!(
        kept.cursor,
        Some(labello_domain::MigrationCursor::Object { ref object_group_id, .. })
            if object_group_id == &fixture.targets[1].object_group_id
    ));
    let sequence = kept.image_state.current_sequence;
    let retry = successful_migration(
        migration_request(&fixture, "annotator", "keep", Some("keep-first"), &keep).await,
    );
    assert_eq!(retry.image_state.current_sequence, sequence);

    let reopen = labello_client::ReopenMigrationTargetRequest {
        assignment_id: assignment.assignment_id.clone(),
        pass_id: Some(pass_id.clone()),
        target: migration_expectation(&kept.image_state, &fixture.task_id, &fixture.targets[1]),
    };
    let reopened = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "reopen",
            Some("reopen-second"),
            &reopen,
        )
        .await,
    );
    let sequence = reopened.image_state.current_sequence;
    let retry = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "reopen",
            Some("reopen-second"),
            &reopen,
        )
        .await,
    );
    assert_eq!(retry.image_state.current_sequence, sequence);

    let correction_exclude = labello_client::ExcludeMigrationTargetRequest {
        assignment_id: assignment.assignment_id.clone(),
        pass_id: Some(pass_id.clone()),
        target: migration_expectation(&reopened.image_state, &fixture.task_id, &fixture.targets[1]),
        reason: labello_domain::MigrationExclusionReason::NoValidSkeleton,
        note: None,
    };
    let corrected = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "exclude",
            Some("correction-exclude"),
            &correction_exclude,
        )
        .await,
    );
    assert_eq!(
        corrected.cursor,
        Some(labello_domain::MigrationCursor::FullImage)
    );
    let sequence = corrected.image_state.current_sequence;
    let retry = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "exclude",
            Some("correction-exclude"),
            &correction_exclude,
        )
        .await,
    );
    assert_eq!(retry.image_state.current_sequence, sequence);

    let add_missing = labello_client::AddMigrationSkeletonRequest {
        assignment_id: assignment.assignment_id.clone(),
        pass_id: Some(pass_id),
        task_id: fixture.task_id.clone(),
        skeleton: migration_skeleton(0.8),
    };
    let zero_position_missing = migration_request(
        &fixture,
        "annotator",
        "skeletons",
        Some("zero-position-missing"),
        &labello_client::AddMigrationSkeletonRequest {
            skeleton: migration_skeleton_without_position(),
            ..add_missing.clone()
        },
    )
    .await;
    assert_eq!(zero_position_missing.0, StatusCode::BAD_REQUEST);
    let safe_error = zero_position_missing.1.to_string();
    assert!(
        safe_error.contains(
            "manual migration skeleton requires at least one positioned keypoint"
        ),
        "{safe_error}"
    );
    assert!(!safe_error.contains("keypoints"), "{safe_error}");

    let discovered = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "skeletons",
            Some("add-missing"),
            &add_missing,
        )
        .await,
    );
    assert_eq!(
        discovered.cursor,
        Some(labello_domain::MigrationCursor::FullImage)
    );
    let discovered_id = discovered.annotation_id.clone().unwrap();
    assert!(
        discovered
            .image_state
            .current_annotation(&discovered_id)
            .unwrap()
            .object_group_id
            .is_none()
    );
    let sequence = discovered.image_state.current_sequence;
    let retry = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "skeletons",
            Some("add-missing"),
            &add_missing,
        )
        .await,
    );
    assert_eq!(retry.image_state.current_sequence, sequence);

    let companion = &discovered.image_state.migration_companions[&discovered_id];
    assert_eq!(companion.guide_task_id, fixture.guide_task_id);
    assert!(discovered.image_state.migration_companion_is_derived(&discovered_id));
    let reconcile = labello_client::ReconcileMigrationCompanionRequest {
        assignment_id: assignment.assignment_id.clone(), pass_id: add_missing.pass_id.clone(),
        task_id: fixture.task_id.clone(), annotation_id: discovered_id.clone(),
        expected_version: 1, expected_box_version: Some(1),
    };
    assert_eq!(migration_request(&fixture, "annotator", "skeletons/reconcile", None, &reconcile).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(migration_request(&fixture, "reviewer_1", "skeletons/reconcile", Some("reconcile-wrong-owner"), &reconcile).await.0, StatusCode::UNAUTHORIZED);
    let mut stale_reconcile = reconcile.clone();
    stale_reconcile.expected_version = 2;
    assert_eq!(migration_request(&fixture, "annotator", "skeletons/reconcile", Some("reconcile-stale"), &stale_reconcile).await.0, StatusCode::CONFLICT);
    let reconciled = successful_migration(migration_request(&fixture, "annotator", "skeletons/reconcile", Some("reconcile-box"), &reconcile).await);
    assert_eq!(reconciled.image_state.migration_companions[&discovered_id].box_version, 2);
    let retried = successful_migration(migration_request(&fixture, "annotator", "skeletons/reconcile", Some("reconcile-box"), &reconcile).await);
    assert_eq!(reconciled.image_state.current_sequence, retried.image_state.current_sequence);

    let edit_missing = labello_client::EditMigrationSkeletonRequest {
        assignment_id: assignment.assignment_id.clone(),
        pass_id: add_missing.pass_id.clone(),
        task_id: fixture.task_id.clone(),
        annotation_id: discovered_id.clone(),
        expected_version: 1,
        skeleton: migration_skeleton(0.85),
    };
    let edited = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "skeletons/edit",
            Some("edit-missing"),
            &edit_missing,
        )
        .await,
    );
    let edited_annotation = edited
        .image_state
        .current_annotation(&discovered_id)
        .unwrap();
    assert_eq!(edited_annotation.version, 2);
    assert_eq!(
        edited_annotation.geometry,
        AnnotationGeometry::Skeleton(migration_skeleton(0.85))
    );
    let sequence = edited.image_state.current_sequence;
    let retry = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "skeletons/edit",
            Some("edit-missing"),
            &edit_missing,
        )
        .await,
    );
    assert_eq!(retry.image_state.current_sequence, sequence);

    let delete_missing = labello_client::DeleteMigrationSkeletonRequest {
        assignment_id: assignment.assignment_id.clone(),
        pass_id: add_missing.pass_id.clone(),
        task_id: fixture.task_id.clone(),
        annotation_id: discovered_id.clone(),
        expected_version: 2,
    };
    let deleted = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "skeletons/delete",
            Some("delete-missing"),
            &delete_missing,
        )
        .await,
    );
    assert!(
        deleted
            .image_state
            .current_annotation(&discovered_id)
            .unwrap()
            .deleted
    );
    let sequence = deleted.image_state.current_sequence;
    let retry = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "skeletons/delete",
            Some("delete-missing"),
            &delete_missing,
        )
        .await,
    );
    assert_eq!(retry.image_state.current_sequence, sequence);

    let target_hash = deleted.image_state.migration_target_sets[&fixture.task_id]
        .target_set_hash
        .clone();
    let state_hash = deleted
        .image_state
        .current_migration_state_hash(&fixture.task_id)
        .unwrap();
    let confirmation_hash = migration_confirmation_hash(&target_hash, &state_hash).unwrap();
    let mut stale_confirm = serde_json::to_value(labello_client::ConfirmMigrationRequest {
            workspace: None,
        assignment_id: assignment.assignment_id.clone(),
        task_id: fixture.task_id.clone(),
        target_set_hash: target_hash.clone(),
        state_hash: state_hash.clone(),
        confirmation_hash: confirmation_hash.clone(),
    })
    .unwrap();
    stale_confirm["confirmationHash"] = json!("f".repeat(64));
    let stale_confirm = import_json_request(
        &fixture.app,
        "POST",
        &format!("/datasets/ds/images/{}/migration/confirm", fixture.image_id),
        "annotator",
        Some("stale-confirm"),
        stale_confirm,
    )
    .await;
    assert_eq!(stale_confirm.0, StatusCode::CONFLICT);

    let confirm = labello_client::ConfirmMigrationRequest {
            workspace: None,
        assignment_id: assignment.assignment_id.clone(),
        task_id: fixture.task_id.clone(),
        target_set_hash: target_hash,
        state_hash,
        confirmation_hash,
    };
    let submitted = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "confirm",
            Some("confirm-first"),
            &confirm,
        )
        .await,
    );
    assert_eq!(
        submitted.image_state.task_states[&fixture.task_id].status,
        TaskStatus::Submitted
    );
    let assert_submitter = async |expected: &str| {
        let path = format!("/datasets/ds/images/{}/review-submitters", fixture.image_id);
        let (status, body) = import_json_request(&fixture.app, "GET", &path, "reviewer_2", None, Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        let entries = body.as_array().unwrap().iter()
            .filter(|entry| entry["taskId"] == fixture.task_id.as_str())
            .collect::<Vec<_>>();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["userId"], expected);
    };
    assert_submitter("annotator").await;
    let sequence = submitted.image_state.current_sequence;
    let retry = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "confirm",
            Some("confirm-first"),
            &confirm,
        )
        .await,
    );
    assert_eq!(retry.image_state.current_sequence, sequence);

    let review_assignment: Assignment = serde_json::from_value(
        claim_assignment_for_task(
            &fixture.app,
            "reviewer_1",
            "review",
            fixture.task_id.as_str(),
        )
        .await,
    )
    .unwrap();
    let first_version = submitted.image_state.migration_dispositions[&fixture.task_id]
        [&fixture.targets[0].object_group_id]
        .disposition_version;
    let second_version = submitted.image_state.migration_dispositions[&fixture.task_id]
        [&fixture.targets[1].object_group_id]
        .disposition_version;
    let later_review_group = migration_request(
        &fixture,
        "reviewer_1",
        "review",
        Some("approve-later-review-group"),
        &labello_client::ReviewMigrationRequest {
            assignment_id: review_assignment.assignment_id.clone(),
            task_id: fixture.task_id.clone(),
            target: labello_client::MigrationReviewTarget::Disposition {
                object_group_id: fixture.targets[1].object_group_id.clone(),
                disposition_version: second_version,
            },
            decision: ReviewDecision::Approved,
            comment: None,
        },
    )
    .await;
    // The first correction is still local, so its server item remains unapproved.
    let later_approved = successful_migration(later_review_group);
    assert_eq!(later_approved.image_state.task_states[&fixture.task_id].status, TaskStatus::Submitted);
    let early_final = migration_request(
        &fixture, "reviewer_1", "review", Some("premature-final"),
        &labello_client::ReviewMigrationRequest {
            assignment_id: review_assignment.assignment_id.clone(),
            task_id: fixture.task_id.clone(),
            target: labello_client::MigrationReviewTarget::Confirmation {
                confirmation_hash: submitted.image_state.migration_confirmations[&fixture.task_id].confirmation_hash.clone(),
            },
            decision: ReviewDecision::Approved,
            comment: None,
        },
    ).await;
    assert_eq!(early_final.0, StatusCode::CONFLICT);
    let wrong_review_owner = migration_request(
        &fixture,
        "annotator",
        "review",
        Some("wrong-review-owner"),
        &labello_client::ReviewMigrationRequest {
            assignment_id: review_assignment.assignment_id.clone(),
            task_id: fixture.task_id.clone(),
            target: labello_client::MigrationReviewTarget::Disposition {
                object_group_id: fixture.targets[0].object_group_id.clone(),
                disposition_version: first_version,
            },
            decision: ReviewDecision::Approved,
            comment: None,
        },
    )
    .await;
    assert_eq!(wrong_review_owner.0, StatusCode::UNAUTHORIZED);
    let wrong_review_task = migration_request(
        &fixture,
        "reviewer_1",
        "review",
        Some("wrong-review-task"),
        &labello_client::ReviewMigrationRequest {
            assignment_id: review_assignment.assignment_id.clone(),
            task_id: fixture.guide_task_id.clone(),
            target: labello_client::MigrationReviewTarget::Disposition {
                object_group_id: fixture.targets[0].object_group_id.clone(),
                disposition_version: first_version,
            },
            decision: ReviewDecision::Approved,
            comment: None,
        },
    )
    .await;
    assert_eq!(wrong_review_task.0, StatusCode::BAD_REQUEST);

    let rejection = labello_client::ReviewMigrationRequest {
        assignment_id: review_assignment.assignment_id,
        task_id: fixture.task_id.clone(),
        target: labello_client::MigrationReviewTarget::Disposition {
            object_group_id: fixture.targets[0].object_group_id.clone(),
            disposition_version: first_version,
        },
        decision: ReviewDecision::Rejected,
        comment: Some("correct the first skeleton".to_string()),
    };
    assert_eq!(migration_request(&fixture, "reviewer_1", "review", Some("reject-first"), &rejection).await.0, StatusCode::BAD_REQUEST);
    let before = migration_state(&fixture.app, &fixture.image_id, "reviewer_1").await;
    let context = &before.review_assignment_contexts[&rejection.assignment_id];
    let submission = labello_domain::ReviewCorrectionSubmission {
        correction_id: labello_domain::CorrectionId::from("migration-review-correction"), round: context.round.clone(), target_fingerprint: context.target_fingerprint.clone(), reason: None,
        changes: vec![labello_domain::ReviewCorrectionChange::MigrationObject { object_group_id: fixture.targets[0].object_group_id.clone(), expected_disposition_version: first_version, replacement: labello_domain::MigrationReviewCorrection::Skeleton { skeleton: migration_skeleton(0.35) } }],
    };
    let assignment = json!({"assignmentId": rejection.assignment_id, "imageId": fixture.image_id, "taskId": fixture.task_id, "kind":"review"});
    let response = post_api_review_corrections(&fixture.app, "reviewer_1", &assignment, serde_json::to_value(&submission).unwrap()).await;
    assert_eq!(response.status(), StatusCode::OK, "{}", response_json(response).await);
    let corrected = migration_state(&fixture.app, &fixture.image_id, "reviewer_1").await;
    let confirmation_hash = corrected.migration_confirmations[&fixture.task_id].confirmation_hash.clone();
    assert_eq!(corrected.task_states[&fixture.task_id].status, TaskStatus::Submitted);
    assert_ne!(corrected.review_round(&fixture.task_id), before.review_round(&fixture.task_id));
    assert_eq!(corrected.effective_reviews_for_task(&fixture.task_id).count(), 0);
    assert_submitter("reviewer_1").await;
    let final_review: Assignment = serde_json::from_value(
        claim_assignment_for_task(
            &fixture.app,
            "reviewer_2",
            "review",
            fixture.task_id.as_str(),
        )
        .await,
    )
    .unwrap();
    let mut reviewed = serde_json::from_value::<labello_client::ManualMigrationCommandResult>(json!({"imageState": corrected})).unwrap();
    for (index, target) in fixture.targets.iter().enumerate() {
        let request = labello_client::ReviewMigrationRequest {
            assignment_id: final_review.assignment_id.clone(),
            task_id: fixture.task_id.clone(),
            target: labello_client::MigrationReviewTarget::Disposition {
                object_group_id: target.object_group_id.clone(),
                disposition_version: reviewed.image_state.migration_dispositions[&fixture.task_id]
                    [&target.object_group_id]
                    .disposition_version,
            },
            decision: ReviewDecision::Approved,
            comment: None,
        };
        let key = format!("approve-object-{index}");
        reviewed = successful_migration(
            migration_request(&fixture, "reviewer_2", "review", Some(&key), &request).await,
        );
        let sequence = reviewed.image_state.current_sequence;
        let retry = successful_migration(
            migration_request(&fixture, "reviewer_2", "review", Some(&key), &request).await,
        );
        assert_eq!(retry.image_state.current_sequence, sequence);
    }
    let final_approval = labello_client::ReviewMigrationRequest {
        assignment_id: final_review.assignment_id,
        task_id: fixture.task_id.clone(),
        target: labello_client::MigrationReviewTarget::Confirmation { confirmation_hash },
        decision: ReviewDecision::Approved,
        comment: None,
    };
    let approved = successful_migration(
        migration_request(
            &fixture,
            "reviewer_2",
            "review",
            Some("approve-confirmation"),
            &final_approval,
        )
        .await,
    );
    assert_eq!(
        approved.image_state.task_states[&fixture.task_id].status,
        TaskStatus::Completed
    );
    let sequence = approved.image_state.current_sequence;
    let retry = successful_migration(
        migration_request(
            &fixture,
            "reviewer_2",
            "review",
            Some("approve-confirmation"),
            &final_approval,
        )
        .await,
    );
    assert_eq!(retry.image_state.current_sequence, sequence);

    let events = fixture
        .repository
        .load_events(&fixture.image_id)
        .await
        .unwrap();
    let active_version = fixture
        .repository
        .load_dataset_config()
        .await
        .unwrap()
        .schema_version;
    // Import initializes this image before the offline upgrade.
    assert_eq!(events[0].schema_version, SCHEMA_VERSION);
    assert!(events[1..].iter().all(|event| event.schema_version == active_version));
    assert_eq!(replay_every_prefix(&fixture.image_id, &events), approved.image_state);
    tokio::fs::remove_file(fixture.repository.state_path(&fixture.image_id))
        .await
        .unwrap();
    let reloaded = migration_state(&fixture.app, &fixture.image_id, "reviewer_2").await;
    assert_eq!(reloaded.current_sequence, sequence);
    assert_eq!(
        reloaded.task_states[&fixture.task_id].status,
        TaskStatus::Completed
    );
    let endpoint = format!("/datasets/ds/images/{}/return-to-review", fixture.image_id);
    let (status, _) = import_json_request(
        &fixture.app,
        "POST",
        &endpoint,
        "reviewer_2",
        None,
        json!({"requestId":"returned-migration","expectedSequence":sequence,
            "taskIds":[fixture.task_id],"reason":"Second review"}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let returned = fixture
        .repository
        .rebuild_image_state(&fixture.image_id)
        .await
        .unwrap();
    assert_eq!(
        returned.review_rounds[&fixture.task_id]
            .submitted_by
            .as_str(),
        "reviewer_2"
    );
    assert_eq!(
        returned.migration_confirmations[&fixture.task_id]
            .actor_user_id
            .as_str(),
        "reviewer_1"
    );
    assert_submitter("reviewer_2").await;

    let state = ApiState::new(fixture._temp.path());
    for (user, login, account) in [
        ("reviewer_1", "first-reviewer", "101"),
        ("reviewer_2", "returning-reviewer", "202"),
    ] {
        state
            .server_store
            .upsert_user(UserAccount {
                user_id: user.into(),
                display_name: "Internal display name".into(),
                github_login: Some(login.into()),
                github_user_id: Some(account.into()),
                created_at: now(),
                updated_at: now(),
            })
            .unwrap();
    }
    let session = state.create_session("reviewer_1".into()).unwrap();
    let response = production_router(state)
        .oneshot(
            Request::builder()
                .uri(format!(
                    "/datasets/ds/images/{}/review-submitters",
                    fixture.image_id
                ))
                .header(
                    header::COOKIE,
                    format!("labello_session={}", session.cookie),
                )
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let entries = response_json(response).await;
    let profile = entries
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["taskId"] == fixture.task_id.as_str())
        .unwrap();
    assert_eq!(
        profile,
        &json!({"imageId":fixture.image_id,"taskId":fixture.task_id,
        "userId":"reviewer_2","githubLogin":"returning-reviewer","githubUserId":"202"})
    );
}

#[tokio::test]
async fn migration_command_rejects_an_assignment_for_an_unindexed_image() {
    let fixture = api_migration_fixture().await;
    let assignment: Assignment = serde_json::from_value(
        claim_assignment_for_task(
            &fixture.app,
            "annotator",
            "annotation",
            fixture.task_id.as_str(),
        )
        .await,
    )
    .unwrap();
    let initial = migration_state(&fixture.app, &fixture.image_id, "annotator").await;
    let sequence = initial.current_sequence;
    let event_count = fixture
        .repository
        .load_events(&fixture.image_id)
        .await
        .unwrap()
        .len();
    fixture
        .repository
        .save_images_index(&ImagesIndex::default())
        .await
        .unwrap();

    let response = migration_request(
        &fixture,
        "annotator",
        "skeleton",
        Some("unindexed-image"),
        &labello_client::SaveMigrationSkeletonRequest {
            assignment_id: assignment.assignment_id,
            pass_id: None,
            target: migration_expectation(&initial, &fixture.task_id, &fixture.targets[0]),
            skeleton: migration_skeleton(0.4),
        },
    )
    .await;
    assert_eq!(response.0, StatusCode::NOT_FOUND);
    assert_eq!(
        fixture
            .repository
            .load_image_state(&fixture.image_id)
            .await
            .unwrap()
            .current_sequence,
        sequence
    );
    assert_eq!(
        fixture
            .repository
            .load_events(&fixture.image_id)
            .await
            .unwrap()
            .len(),
        event_count
    );
}

#[tokio::test]
async fn api_deleted_guide_can_only_be_resolved_by_canonical_exclusion() {
    let fixture = api_migration_fixture().await;
    let assignment: Assignment = serde_json::from_value(
        claim_assignment_for_task(
            &fixture.app,
            "annotator",
            "annotation",
            fixture.task_id.as_str(),
        )
        .await,
    )
    .unwrap();
    let initial = migration_state(&fixture.app, &fixture.image_id, "annotator").await;
    let saved = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "skeleton",
            Some("deleted-api-save"),
            &labello_client::SaveMigrationSkeletonRequest {
                assignment_id: assignment.assignment_id.clone(),
                pass_id: None,
                target: migration_expectation(&initial, &fixture.task_id, &fixture.targets[0]),
                skeleton: migration_skeleton(0.4),
            },
        )
        .await,
    );
    let guide = saved
        .image_state
        .current_annotation(&fixture.targets[0].guide_annotation_id)
        .unwrap();
    let deleted = admin_migration_repair_request(
        &fixture,
        EventPayload::AnnotationDeleted {
            annotation_id: guide.annotation_id.clone(),
            version: guide.version,
            reason: Some("invalid imported guide".to_string()),
        },
    )
    .await;
    assert_eq!(deleted.0, StatusCode::OK, "{}", deleted.1);
    let deleted_state = migration_state(&fixture.app, &fixture.image_id, "annotator").await;
    let expected = migration_expectation(&deleted_state, &fixture.task_id, &fixture.targets[0]);
    assert!(expected.expected_guide_deleted);
    let annotate = migration_request(
        &fixture,
        "annotator",
        "skeleton",
        Some("deleted-api-annotate"),
        &labello_client::SaveMigrationSkeletonRequest {
            assignment_id: assignment.assignment_id.clone(),
            pass_id: None,
            target: expected.clone(),
            skeleton: migration_skeleton(0.5),
        },
    )
    .await;
    assert_eq!(annotate.0, StatusCode::CONFLICT);
    let excluded = successful_migration(
        migration_request(
            &fixture,
            "annotator",
            "exclude",
            Some("deleted-api-exclude"),
            &labello_client::ExcludeMigrationTargetRequest {
                assignment_id: assignment.assignment_id,
                pass_id: None,
                target: expected,
                reason: labello_domain::MigrationExclusionReason::InvalidSourceBox,
                note: Some("guide removed by audited repair".to_string()),
            },
        )
        .await,
    );
    assert!(
        !excluded.image_state.migration_dependencies[&fixture.task_id]
            .contains_key(&fixture.targets[0].object_group_id)
    );
    assert!(
        excluded
            .image_state
            .current_annotation(&fixture.targets[0].reserved_skeleton_annotation_id)
            .unwrap()
            .deleted
    );
    assert_eq!(
        fixture
            .repository
            .rebuild_image_state(&fixture.image_id)
            .await
            .unwrap(),
        excluded.image_state
    );
}

#[tokio::test]
async fn preload_configuration_is_admin_owned_validated_and_advertised() {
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
    let availability = get_assignment_availability(&app, "admin", "annotation").await;
    assert_eq!(availability["queue"]["size"], 100);
    assert_eq!(availability["queue"]["eligibleAssignments"], json!([]));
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
async fn preload_claims_apply_projected_balance_and_accept_large_exclusion_lists() {
    let temp = tempfile::tempdir().unwrap();
    let state = ApiState::new(temp.path());
    let app = router(state.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "first.png", &png_bytes(2, 2)).await;
    upload_test_image(&app, "second.png", &png_bytes(3, 2)).await;
    let repo = state.repo(&labello_domain::DatasetId::from("ds")).unwrap();
    let mut metadata = repo.load_dataset_config().await.unwrap();
    let mut peer = metadata.tasks[0].clone();
    peer.task_id = labello_domain::TaskId::from("bounding_box:peer");
    metadata.tasks.push(peer);
    metadata.imbalance = Some(labello_domain::ImbalanceConfig {
        max_difference: 1,
        enforce: true,
    });
    repo.save_dataset(&metadata).await.unwrap();
    let current = claim_assignment(&app, "admin", "annotation").await;
    let mut excluded = (0..100).map(|i| format!("unused_{i}")).collect::<Vec<_>>();
    excluded.push(current["imageId"].as_str().unwrap().to_string());
    let result = claim_assignment_with_body(&app, "admin", json!({"taskId": "bounding_box:pixel", "kind": "annotation", "prefetch": true, "excludedImageIds": excluded})).await;
    assert_eq!(result.status(), StatusCode::OK);
    let next: serde_json::Value = serde_json::from_slice(&to_bytes(result.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert!(next["imageId"].is_string());
    assert_ne!(current["imageId"], next["imageId"]);
    let invalid = claim_assignment_with_body(&app, "admin", json!({"taskId": "bounding_box:pixel", "kind": "annotation", "prefetch": true, "assignmentId": current["assignmentId"]})).await;
    assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);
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

#[test]
fn annotation_batch_wire_matches_the_versioned_fixture() {
    let text = include_str!("fixtures/annotation-batch-v3.json");
    let request: labello_client::AnnotationBatchRequest = serde_json::from_str(text).unwrap();
    assert!(request.complete);
    assert_eq!(request.payloads.len(), 1);
    assert_eq!(
        serde_json::to_value(request).unwrap(),
        serde_json::from_str::<Value>(text).unwrap()
    );
}

#[tokio::test]
async fn restarted_image_read_returns_replayed_pose_history() {
    let fixture = api_review_revision_fixture(None).await;
    let log = concat!(
        include_str!("../../../labello-domain/tests/fixtures/mixed-events.jsonl"),
        include_str!("../../../labello-domain/tests/fixtures/pose-v4.jsonl")
    ).replace("img_1", fixture.image_id.as_str());
    let path = fixture.repository.events_path(&fixture.image_id);
    std::fs::write(&path, &log).unwrap();
    let cache = fixture.repository.state_path(&fixture.image_id);
    let before = std::fs::read(&cache).ok();
    let app = router(ApiState::new(fixture._temp.path()));
    let state: ImageState = serde_json::from_value(load_test_image_state(&app, &fixture.image_id).await).unwrap();
    assert_eq!(state.schema_version, 4);
    assert_eq!(state.current_sequence, 7);
    assert_eq!(state.resumed_pose_drafts(&"b".into()).unwrap().unwrap()[0].slots.len(), 4);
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
    let app = router(ApiState::new(f._temp.path()));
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
    let claim = json!({"selection":{"taskId":"new-pose","kind":"annotation","variant":"overview"}});
    let (status, assignment) = import_json_request(
        &app,
        "POST",
        "/datasets/ds/work-items/claim",
        "annotator",
        None,
        claim,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{assignment}");
    assert!(!assignment.is_null());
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
    let (status, fresh) = import_json_request(
        &app,
        "POST",
        "/datasets/ds/work-items/claim",
        "annotator",
        None,
        json!({"selection":{"taskId":"new-pose","kind":"annotation","variant":"overview"}}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{fresh}");
    assert!(fresh["assignmentId"].is_string());
    assert_ne!(fresh["assignmentId"], assignment["assignmentId"]);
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
    for (item, expected) in [(assignment, before), (fresh, updated)] {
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

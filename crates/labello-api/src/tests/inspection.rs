#[tokio::test]
async fn ordered_inspection_roles_filters_and_pinned_timeline() {
    let temp = tempfile::tempdir().unwrap();
    let api = ApiState::new(temp.path());
    let app = router(api.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    for n in 2..=3 {
        upload_test_image(&app, &format!("tile-{n}.png"), &png_bytes(n, 2)).await;
    }
    let read = async |uri: &str, user: &str| {
        let response = activity_response(&app, uri, Some(user)).await;
        let status = response.status();
        if status.is_success() {
            assert_eq!(
                response.headers()[header::CACHE_CONTROL],
                "private, no-store"
            );
        }
        let body: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 65536).await.unwrap()).unwrap();
        (status, body)
    };
    let member = "other_annotator";
    let path = "/datasets/ds/inspect";
    let (status, first) = read(&format!("{path}?limit=1"), member).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(first["total"], "2");
    let tile = &first["items"][0];
    assert_eq!(tile.as_object().unwrap().len(), 2);
    let id = tile["imageId"].as_str().unwrap();
    assert!(first["workflowNames"]["bounding_box:pixel"].is_string());
    let admin = read(&format!("{path}?limit=1"), "admin").await.1;
    let columns = &admin["items"][0]["admin"];
    assert_eq!(columns["width"], 2);
    assert_eq!(columns["completedWorkflows"], 0);
    assert!(columns["canonicalPath"].is_string());
    assert_ne!(read(path, "outsider").await.0, StatusCode::OK);
    let layout = format!("{path}?navigator=true&layout=true");
    let (status, grid) = read(&layout, member).await;
    assert_eq!(status, StatusCode::OK, "{grid}");
    assert_eq!(grid["navigator"]["aspectRatios"], json!([1.0, 1.5]));
    assert_eq!(grid["items"][0], *tile);
    assert_ne!(read(&layout, "outsider").await.0, StatusCode::OK);
    assert!(read(&format!("{layout}&previews=true"), member).await.0.is_client_error());
    assert!(read(&format!("{path}?layout=true"), member).await.0.is_client_error());
    let seek = grid["navigator"]["seek"].as_str().unwrap();
    let hashes = format!("{path}?offset=1&seek={seek}&layout=true&limit=1");
    assert_ne!(read(&hashes, "outsider").await.0, StatusCode::OK);
    let (status, warmed) = read(&hashes, member).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(warmed["generation"], grid["generation"]);
    assert_eq!(warmed["items"][0]["imageId"], grid["items"][1]["imageId"]);
    assert!(warmed["items"][0]["thumbHash"].as_array().unwrap().len() >= 5);
    assert!(warmed["items"][0]["preview"].is_null());
    assert!(warmed["navigator"].is_null());
    assert_eq!(read(&format!("{hashes}&descending=true"), member).await.0, StatusCode::CONFLICT);
    let marks = format!("{path}?offset=0&seek={seek}&previews=true");
    let (status, marked) = read(&marks, member).await;
    assert_eq!(status, StatusCode::OK, "{marked}");
    assert_eq!(marked["generation"], grid["generation"]);
    assert_eq!(marked["items"][0]["preview"]["count"], 0);
    assert!(marked["navigator"].is_null());
    let annotations = format!("{path}/{id}/annotations");
    let (status, page) = read(&annotations, "reviewer_2").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(page["workflowStatus"]["bounding_box:pixel"], "pending");
    assert_eq!(page["items"], json!([]));
    assert_ne!(read(&annotations, "outsider").await.0, StatusCode::OK);
    let progress = "/datasets/ds/progress/images";
    assert_eq!(read(progress, member).await.0, StatusCode::OK);
    assert_ne!(read(progress, "outsider").await.0, StatusCode::OK);
    let cursor = first["nextCursor"].as_str().unwrap();
    let continuation = format!("{path}?limit=1&cursor={cursor}");
    let (status, second) = read(&continuation, member).await;
    assert_eq!(status, StatusCode::OK);
    assert_ne!(tile, &second["items"][0]);
    assert_eq!(
        read(&format!("{continuation}&descending=true"), member)
            .await
            .1["code"],
        "staleInspectionCursor"
    );
    let detail = format!("{path}/{id}/metadata");
    let timeline = format!("{path}/{id}/timeline");
    assert_ne!(read(&detail, member).await.0, StatusCode::OK);
    assert_ne!(read(&timeline, "outsider").await.0, StatusCode::OK);
    assert_eq!(read(&detail, "admin").await.1["width"], 2);

    let repo = api.repo(&"ds".into()).unwrap();
    let append = async |actor: &str| {
        repo.append_payload(
            &id.into(),
            &Actor {
                user_id: actor.into(),
                role: DatasetRole::Annotator,
            },
            EventPayload::TaskStateChanged {
                task_state: TaskState::new("bounding_box:pixel".into(), now()),
            },
        )
        .await
        .unwrap();
    };
    let (_, racing) = tokio::join!(append("one"), read(&continuation, member));
    assert!(matches!(racing.0, StatusCode::OK | StatusCode::CONFLICT));
    assert_eq!(
        read(&continuation, member).await.1["code"],
        "staleInspectionCursor"
    );
    assert_eq!(read(&marks, member).await.1["code"], "staleInspectionCursor");
    append("two").await;
    let filter = format!(
        "{path}?workflow=bounding_box%3Apixel&actor=one&action=task_state_changed&status=pending"
    );
    assert_eq!(read(&filter, member).await.1["total"], "1");
    assert_eq!(
        read(&format!("{filter}&class=missing"), member).await.1["total"],
        "0"
    );
    assert_eq!(
        read(&format!("{filter}&until=2000-01-01T00%3A00%3A00Z"), member)
            .await
            .1["total"],
        "0"
    );
    let (status, page) = read(&format!("{timeline}?limit=1"), member).await;
    assert_eq!(status, StatusCode::OK);
    let pin = page["pinnedSequence"].as_str().unwrap();
    let before = page["nextBefore"].as_str().unwrap();
    append("three").await;
    let (status, older) = read(
        &format!("{timeline}?pinnedSequence={pin}&before={before}&limit=1"),
        member,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{older}");
    let mut row = older["items"][0].clone();
    assert!(
        row["timestamp"]
            .as_str()
            .unwrap()
            .parse::<labello_domain::Timestamp>()
            .is_ok()
    );
    row["timestamp"] = json!("2025-01-01T00:00:00Z");
    assert_eq!(
        row,
        serde_json::from_str::<Value>(include_str!(
            "../../../labello-contract/fixtures/inspection-event.json"
        ))
        .unwrap()
    );

    let annotation = AnnotationVersion::native(
        "annotation".into(),
        "another".into(),
        "pixel".into(),
        AnnotationType::BoundingBox,
        AnnotationGeometry::BoundingBox(BoundingBox {
            x: 0.1,
            y: 0.1,
            width: 0.2,
            height: 0.2,
        }),
        "four".into(),
        now(),
    );
    repo.append_payload(
        &id.into(),
        &Actor {
            user_id: "four".into(),
            role: DatasetRole::Annotator,
        },
        EventPayload::AnnotationVersionCreated {
            annotation,
            previous_version: None,
            reason: None,
        },
    )
    .await
    .unwrap();
    let first = read(&annotations, member).await.1;
    let revision = first["revision"].as_str().unwrap();
    let item = &first["items"][0];
    assert_eq!(item["annotationId"], "annotation");
    assert_eq!(item["geometry"]["type"], "bounding_box");
    assert_eq!(item.as_object().unwrap().len(), 4);
    assert_eq!(
        read(
            &format!("{annotations}?after=annotation&revision={revision}"),
            member
        )
        .await
        .1["items"],
        json!([])
    );
    for (query, expected) in [
        ("class=pixel", "1"),
        ("class=pixel&workflow=bounding_box%3Apixel", "0"),
        ("actor=four&action=task_state_changed", "0"),
        ("actor=four&action=annotation_version_created", "1"),
    ] {
        assert_eq!(
            read(&format!("{path}?{query}"), member).await.1["total"],
            expected
        );
    }
    let mut catalog = repo.load_images_index().await.unwrap();
    let hash = catalog
        .images_by_hash
        .values()
        .find(|r| r.image_id.as_str() == id)
        .unwrap()
        .blake3
        .clone();
    let record = catalog.images_by_hash.get_mut(&hash).unwrap();
    record
        .duplicate_paths
        .push("duplicate/Secondary.png".into());
    record.known_paths.push("previous/Old.png".into());
    repo.save_images_index(&catalog).await.unwrap();
    for search in [id, &hash, "secondary", "OLD.PNG"] {
        assert_eq!(
            read(&format!("{path}?search={search}"), member).await.1["items"][0]["imageId"],
            id
        );
    }
    let record = catalog.images_by_hash.remove(&hash).unwrap();
    catalog.detached_by_hash.insert(hash.clone(), record);
    repo.save_images_index(&catalog).await.unwrap();
    assert_eq!(
        read(&format!("{path}?search={hash}"), member).await.1["total"],
        "0"
    );
    assert_eq!(read(&timeline, member).await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn inspection_timeline_preserves_mixed_historical_review_revision() {
    let fixture = historical_review(HistoricalCase::RevisionOpen).await;
    let state = fixture
        .repository
        .load_image_state(&fixture.image_id)
        .await
        .unwrap();
    let mut assignment = state.assignments.last().unwrap().clone();
    let context = &state.review_assignment_contexts[&assignment.assignment_id];
    let mut replacement = api_review_revision_replacement(&fixture.task_id, "approved");
    replacement["reviews"][0]["comment"] = json!("Object verified");
    replacement["reviews"][1]["comment"] = json!("Image needs correction");
    replacement["reviews"][1]["decision"] = json!("rejected");
    let mut task_state = state.task_states[&assignment.task_id].clone();
    task_state.status = labello_domain::TaskStatus::NeedsCorrection;
    task_state.outcome = None;
    assignment.status = labello_domain::AssignmentStatus::Completed;
    fixture
        .repository
        .append_payload(
            &fixture.image_id,
            &Actor {
                user_id: "reviewer_2".into(),
                role: DatasetRole::Reviewer,
            },
            EventPayload::ReviewRevisionCommitted {
                assignment,
                superseded_review_ids: context.superseded_review_ids.clone(),
                replacement: serde_json::from_value(replacement).unwrap(),
                task_state,
            },
        )
        .await
        .unwrap();

    let get = async |uri: String| {
        let response = activity_response(&fixture.app, &uri, Some("other_annotator")).await;
        assert_eq!(response.status(), StatusCode::OK);
        response_json(response).await
    };
    let timeline = get(format!(
        "/datasets/ds/inspect/{}/timeline",
        fixture.image_id
    ))
    .await;
    let row = timeline["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["action"] == "review_revision_committed")
        .unwrap();
    assert!(row["decision"].is_null());
    assert_eq!(
        row["reviews"],
        json!([
            {"target":{"kind":"annotation_version","annotationId":"ann_1","version":1}, "decision":"approved","comment":"Object verified"},
            {"target":{"kind":"task","taskId":fixture.task_id}, "decision":"rejected","comment":"Image needs correction"}
        ])
    );
    let reasons = get(format!("/datasets/ds/images/{}/reasons", fixture.image_id)).await;
    for (review, reason) in row["reviews"]
        .as_array()
        .unwrap()
        .iter()
        .zip(reasons.as_array().unwrap())
    {
        assert_eq!(review["comment"], reason["text"]);
        assert_eq!(review["decision"], reason["reviewDecision"]);
    }
    assert_eq!(reasons.as_array().unwrap().len(), 2);
}

#[test]
fn inspection_timeline_event_inventory() {
    // Changes to readable history need a corresponding member timeline projection.
    let schema = domain_schema::schema_for!(labello_domain::EventType);
    let schema = serde_json::to_value(schema).unwrap();
    assert_eq!(
        schema["enum"],
        json!([
            "workflow",
            "work_returned_to_review",
            "migration_companion_linked",
            "annotation_version_created",
            "annotation_deleted",
            "task_state_changed",
            "review_recorded",
            "review_assignment_opened",
            "review_assignment_finished",
            "review_revision_committed",
            "missing_object_evidence_recorded",
            "review_correction_submitted",
            "reviewer_correction_recorded",
            "adjudication_recorded",
            "assignment_updated",
            "import_initialized",
            "imported_task_reopened",
            "import_coverage_included",
            "migration_disposition_changed",
            "migration_disposition_reopened",
            "migration_dependency_marked",
            "migration_dependency_cleared",
            "migration_pass_started",
            "migration_pass_item_recorded",
            "migration_full_image_confirmed"
        ])
    );
}

#[tokio::test]
async fn annotation_pages_preserve_visibility_groups_and_configuration_revision() {
    let dir = tempfile::tempdir().unwrap();
    let api = ApiState::new(dir.path());
    let app = router(api.clone());
    create_dataset(&app).await;
    configure_pixel_task(&app).await;
    upload_test_image(&app, "pixel.png", &png_bytes(2, 2)).await;
    upload_test_image(&app, "other.png", &png_bytes(3, 2)).await;
    let repo = api.repo(&"ds".into()).unwrap();
    let mut metadata = repo.load_dataset_config().await.unwrap();
    let mut pose_task = metadata.tasks[0].clone();
    pose_task.task_id = "skeleton:pixel".into();
    pose_task.annotation_type = AnnotationType::Skeleton;
    pose_task.skeleton = Some(SkeletonSpec {
        keypoints: vec![KeypointSpec {
            name: "nose".into(),
            required: true,
        }],
        edges: Vec::new(),
        allow_hidden: true,
        allow_absent: false,
    });
    metadata.tasks.push(pose_task);
    repo.save_dataset(&metadata).await.unwrap();
    let index = repo.load_images_index().await.unwrap();
    let id = &index.images_by_hash.values().next().unwrap().image_id;
    let bbox = AnnotationGeometry::BoundingBox(BoundingBox {
        x: 0.1,
        y: 0.1,
        width: 0.5,
        height: 0.5,
    });
    let annotator = Actor {
        user_id: "admin".into(),
        role: DatasetRole::Annotator,
    };
    for (name, kind, geometry) in [
        ("a-loser", AnnotationType::BoundingBox, bbox.clone()),
        (
            "b-pose",
            AnnotationType::Skeleton,
            AnnotationGeometry::Skeleton(migration_skeleton(0.5)),
        ),
        ("c-winner", AnnotationType::BoundingBox, bbox),
    ] {
        let mut annotation = AnnotationVersion::native(
            name.into(),
            if kind == AnnotationType::Skeleton {
                "skeleton:pixel"
            } else {
                "bounding_box:pixel"
            }
            .into(),
            "pixel".into(),
            kind,
            geometry,
            annotator.user_id.clone(),
            now(),
        );
        if name != "a-loser" {
            annotation.object_group_id = Some("linked".into());
        }
        repo.append_payload(
            id,
            &annotator,
            EventPayload::AnnotationVersionCreated {
                annotation,
                previous_version: None,
                reason: None,
            },
        )
        .await
        .unwrap();
    }
    let reviewer = Actor {
        user_id: "reviewer_2".into(),
        role: DatasetRole::Reviewer,
    };
    repo.append_payload(
        id,
        &reviewer,
        EventPayload::ReviewRecorded {
            review: labello_domain::ReviewRecord {
                review_id: "accepted-box".into(),
                target: labello_domain::ReviewTarget::AnnotationVersion {
                    annotation_id: "c-winner".into(),
                    version: 1,
                },
                reviewer_user_id: reviewer.user_id.clone(),
                decision: ReviewDecision::Approved,
                timestamp: now(),
                comment: None,
            },
        },
    )
    .await
    .unwrap();
    let url = format!("/datasets/ds/inspect/{id}/annotations?limit=1");
    let read = async |url: &str| {
        let response = activity_response(&app, url, Some("reviewer_2")).await;
        let status = response.status();
        (status, response_json(response).await)
    };
    let grid = format!(
        "/datasets/ds/inspect?navigator=true&previews=true&sort=lastChange&descending=true&locate={id}"
    );
    let (status, gallery) = read(&grid).await;
    assert_eq!(status, StatusCode::OK);
    let tile = &gallery["items"][0];
    assert!(tile.get("admin").is_none());
    assert_eq!(gallery["navigator"]["position"], 0);
    assert_eq!(
        gallery["navigator"]["aspectRatios"].as_array().unwrap().len(),
        gallery["items"].as_array().unwrap().len()
    );
    let (status, table) = read("/datasets/ds/inspect?navigator=true").await;
    assert_eq!(status, StatusCode::OK);
    assert!(table["navigator"].get("aspectRatios").is_none());
    assert_eq!(gallery["navigator"]["groups"][1]["label"], "");
    assert_eq!(tile["preview"]["count"], 2);
    assert_eq!(tile["preview"]["marks"][0]["kind"], "pose");
    assert_eq!(
        tile["preview"]["marks"][0]["points"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(tile["preview"]["marks"][1]["kind"], "box");
    assert_eq!(
        read(&format!("{grid}&workflow=skeleton%3Apixel")).await.1["items"][0]["preview"]["count"],
        1
    );
    assert!(
        !activity_response(&app, &grid, Some("outsider"))
            .await
            .status()
            .is_success()
    );
    let (status, first) = read(&url).await;
    assert_eq!(status, StatusCode::OK);
    let pose = &first["items"][0];
    assert_eq!(pose["annotationId"], "b-pose");
    assert_eq!(pose["objectGroupId"], "linked");
    let continuation = format!(
        "{url}&after={}&revision={}",
        first["nextAfter"].as_str().unwrap(),
        first["revision"].as_str().unwrap()
    );
    let other = index
        .images_by_hash
        .values()
        .find(|image| &image.image_id != id)
        .unwrap();
    repo.append_payload(
        &other.image_id,
        &annotator,
        EventPayload::TaskStateChanged {
            task_state: TaskState::new("bounding_box:pixel".into(), now()),
        },
    )
    .await
    .unwrap();
    let (status, second) = read(&continuation).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(second["items"][0]["annotationId"], "c-winner");
    assert_eq!(second["items"][0]["objectGroupId"], pose["objectGroupId"]);
    assert!(second.get("workflowStatus").is_none());
    assert!(second["nextAfter"].is_null());

    metadata.bounding_box_visibility.iou_threshold = 1.0;
    repo.save_dataset(&metadata).await.unwrap();
    let (status, stale) = read(&continuation).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(stale["code"], "staleInspectionCursor");
    let (_, fresh) = read(&url).await;
    assert_eq!(fresh["sequence"], first["sequence"]);
    assert_ne!(fresh["revision"], first["revision"]);
    assert_eq!(fresh["items"][0]["annotationId"], "a-loser");
    assert_eq!(
        read(&format!("{grid}&search={id}")).await.1["items"][0]["preview"]["count"],
        3
    );
}

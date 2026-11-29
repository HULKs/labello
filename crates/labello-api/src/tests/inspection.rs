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

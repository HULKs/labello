#[tokio::test]
async fn historical_missing_object_evidence_survives_snapshot() {
    let fixture = historical_review(HistoricalCase::Missing).await;
    let state = fixture
        .repository
        .rebuild_image_state(&fixture.image_id)
        .await
        .unwrap();
    assert_eq!(
        state
            .missing_object_history(&TaskId::from(fixture.task_id.clone()))
            .len(),
        1
    );
    let snapshot = fixture.repository.create_snapshot().await.unwrap();
    let file = snapshot
        .files
        .iter()
        .find(|file| file.path.ends_with("/state.json"))
        .unwrap();
    let saved: ImageState = serde_json::from_slice(
        &tokio::fs::read(
            fixture
                .repository
                .snapshots_dir()
                .join(&snapshot.snapshot_id)
                .join(&file.path),
        )
        .await
        .unwrap(),
    )
    .unwrap();
    assert_eq!(saved, state);
    fixture.repository.upgrade_v4().await.unwrap();
    fixture.repository.activate_v4().await.unwrap();
    let cold = labello_storage::DatasetRepository::new(fixture.repository.root());
    let migrated = cold.rebuild_image_state(&fixture.image_id).await.unwrap();
    assert_eq!(
        migrated.cutover_work.as_ref().unwrap().missing_objects,
        state.missing_object_evidence
    );
    let task = TaskId::from(fixture.task_id.clone());
    assert_eq!(
        migrated.active_missing_object_evidence(&task),
        state.active_missing_object_evidence(&task)
    );
}
#[tokio::test]
async fn missing_object_evidence_wire_replay_and_raw_ingress_preserve_authoritative_transaction() {
    let fixture = historical_review(HistoricalCase::Missing).await;
    let events = fixture
        .repository
        .load_events(&fixture.image_id)
        .await
        .unwrap();
    let event = events
        .iter()
        .find(|event| {
            matches!(
                event.payload,
                EventPayload::MissingObjectEvidenceRecorded { .. }
            )
        })
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<labello_domain::EventLogEntry>(
            &serde_json::to_vec(event).unwrap()
        )
        .unwrap(),
        *event
    );
    let mut legacy = event.clone();
    legacy.schema_version = labello_domain::LEGACY_SCHEMA_VERSION;
    assert!(legacy.validate_shape().is_err());
    assert!(serde_json::to_vec(&legacy).is_err());
    let mut replay = ImageState::new(fixture.image_id.clone());
    for current in events
        .iter()
        .take_while(|current| current.event_id != event.event_id)
    {
        replay.apply_event(current).unwrap();
    }
    let pristine = replay.clone();
    for mutation in 0..4 {
        let mut forged = event.clone();
        let EventPayload::MissingObjectEvidenceRecorded { evidence, .. } = &mut forged.payload
        else {
            unreachable!()
        };
        match mutation {
            0 => evidence.timestamp += chrono::Duration::seconds(1),
            1 => evidence.task_id = TaskId::from("foreign"),
            2 => evidence.locations[0].position.x = -1.0,
            _ => evidence.assignment_id = labello_domain::AssignmentId::from("foreign"),
        }
        assert!(replay.apply_event(&forged).is_err());
        assert_eq!(replay, pristine);
    }
    let persisted = fixture
        .repository
        .load_image_state(&fixture.image_id)
        .await
        .unwrap();
    let payload = serde_json::to_value(&event.payload).unwrap();
    {
        let uri = format!("/datasets/ds/images/{}/admin/events", fixture.image_id);
        let body = json!({"payload":payload});
        let response = fixture
            .app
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
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert!(
            response_json(response).await["error"]
                .as_str()
                .unwrap()
                .contains("dedicated")
        );
    }
    assert_eq!(
        fixture
            .repository
            .rebuild_image_state(&fixture.image_id)
            .await
            .unwrap(),
        persisted
    );
    assert_eq!(
        fixture
            .repository
            .load_events(&fixture.image_id)
            .await
            .unwrap(),
        events
    );
}

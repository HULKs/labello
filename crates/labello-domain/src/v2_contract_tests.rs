use serde_json::{Value, json};

use crate::*;

const V2_EVENT_LOG: &str = include_str!("../tests/fixtures/events-v2.json");

#[test]
fn v2_event_names_shapes_and_replay_match_the_golden_log() {
    let golden: Value = serde_json::from_str(V2_EVENT_LOG).unwrap();
    let events: Vec<EventLogEntry> = serde_json::from_value(golden.clone()).unwrap();

    assert_eq!(serde_json::to_value(&events).unwrap(), golden);
    assert_eq!(events.len(), 10);
    for event in &events {
        assert_eq!(event.payload.event_type(), event.event_type);
        event.validate_shape().unwrap();

        let mut mismatched = event.clone();
        mismatched.event_type = match event.event_type {
            EventType::AnnotationVersionCreated => EventType::AnnotationDeleted,
            _ => EventType::AnnotationVersionCreated,
        };
        assert!(mismatched.validate_shape().is_err());
    }

    let state = rebuild_state(ImageId::from("img_1"), &events).unwrap();
    assert_eq!(state.schema_version, 3);
    assert!(
        state
            .current_annotation(&AnnotationId::from("ann_1"))
            .unwrap()
            .origin
            .is_legacy_v2()
    );
    assert_eq!(state.current_sequence, 10);
    assert_eq!(
        state
            .current_annotation(&AnnotationId::from("ann_1"))
            .unwrap()
            .version,
        3
    );
    assert!(
        state
            .current_annotation(&AnnotationId::from("ann_deleted"))
            .unwrap()
            .deleted
    );
    assert_eq!(state.reviews.len(), 3);
    assert_eq!(state.reviewer_corrections.len(), 1);
    assert_eq!(state.adjudications.len(), 1);
    assert_eq!(state.assignments[0].status, AssignmentStatus::Completed);
    assert_eq!(
        state.task_states[&TaskId::from("bounding_box:person")].outcome,
        Some(TaskOutcome::ReviewerCorrected)
    );

    let event_names = events
        .iter()
        .map(|event| event.event_type.to_string())
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(
        event_names,
        [
            "adjudication_recorded",
            "annotation_deleted",
            "annotation_version_created",
            "assignment_updated",
            "review_recorded",
            "reviewer_correction_recorded",
            "task_state_changed",
        ]
        .into_iter()
        .map(str::to_string)
        .collect()
    );
}

#[test]
fn task_workflow_and_review_target_v2_json_is_stable() {
    let timestamp: Timestamp = "2026-01-02T03:04:05Z".parse().unwrap();
    let state = TaskState {
        task_id: TaskId::from("bounding_box:person"),
        status: TaskStatus::NeedsCorrection,
        outcome: Some(TaskOutcome::ReviewerCorrected),
        assigned_to: Some(UserId::from("annotator")),
        completed_by: Some(UserId::from("reviewer")),
        completed_at: Some(timestamp),
        updated_at: timestamp,
    };
    assert_eq!(
        serde_json::to_value(state).unwrap(),
        json!({
            "taskId": "bounding_box:person",
            "status": "needs_correction",
            "outcome": "reviewer_corrected",
            "assignedTo": "annotator",
            "completedBy": "reviewer",
            "completedAt": "2026-01-02T03:04:05Z",
            "updatedAt": "2026-01-02T03:04:05Z"
        })
    );
    assert_eq!(
        [
            TaskStatus::Pending,
            TaskStatus::InProgress,
            TaskStatus::Submitted,
            TaskStatus::Completed,
            TaskStatus::NeedsCorrection,
            TaskStatus::LegacyAdjudicationRequired,
        ]
        .map(|status| serde_json::to_value(status).unwrap()),
        [
            json!("pending"),
            json!("in_progress"),
            json!("submitted"),
            json!("completed"),
            json!("needs_correction"),
            json!("adjudication_required"),
        ]
    );
    assert_eq!(
        [
            TaskOutcome::AnnotationCompleted,
            TaskOutcome::Approved,
            TaskOutcome::ReviewerCorrected,
            TaskOutcome::LegacyAdjudicated,
        ]
        .map(|outcome| serde_json::to_value(outcome).unwrap()),
        [
            json!("annotation_completed"),
            json!("approved"),
            json!("reviewer_corrected"),
            json!("adjudicated"),
        ]
    );
    assert_eq!(
        [
            ReviewTarget::AnnotationVersion {
                annotation_id: AnnotationId::from("ann_1"),
                version: 2,
            },
            ReviewTarget::Task {
                task_id: TaskId::from("task_1"),
            },
            ReviewTarget::Image {
                image_id: ImageId::from("img_1"),
            },
        ]
        .map(|target| serde_json::to_value(target).unwrap()),
        [
            json!({
                "targetType": "annotation_version",
                "annotation_id": "ann_1",
                "version": 2
            }),
            json!({ "targetType": "task", "task_id": "task_1" }),
            json!({ "targetType": "image", "image_id": "img_1" }),
        ]
    );

    let new_state = TaskState::new(TaskId::from("task_1"), timestamp);
    assert_eq!(new_state.status, TaskStatus::Pending);
    assert_eq!(new_state.outcome, None);
    assert_eq!(new_state.assigned_to, None);
    assert_eq!(new_state.completed_by, None);
    assert_eq!(new_state.completed_at, None);

    let _: crate::annotation::TaskState = new_state;
    let _: crate::annotation::TaskStatus = TaskStatus::Pending;
    let _: crate::annotation::TaskOutcome = TaskOutcome::Approved;
}

#[test]
fn current_schema_version_fields_are_present_at_persistence_boundaries() {
    let timestamp: Timestamp = "2026-01-02T03:04:05Z".parse().unwrap();
    let metadata = DatasetMetadata::new(DatasetId::from("ds_1"), "Dataset", timestamp);
    let config = DatasetConfig::from_metadata(&metadata);
    let index = ImagesIndex::default();
    let state = ImageState::new(ImageId::from("img_1"));
    let keybindings = KeybindingSet::defaults_for(UserId::from("user_1"));
    let snapshot = DatasetSnapshot {
        schema_version: SCHEMA_VERSION,
        snapshot_id: "snapshot_1".to_string(),
        dataset_id: DatasetId::from("ds_1"),
        created_at: timestamp,
        includes_image_bytes: false,
        total_bytes: 0,
        files: Vec::new(),
        imports: Vec::new(),
    };
    let offline_bundle = OfflineBundle {
        schema_version: SCHEMA_VERSION,
        dataset_id: DatasetId::from("ds_1"),
        user_id: UserId::from("user_1"),
        created_at: timestamp,
        expires_at: None,
        roles: vec![DatasetRole::Annotator],
        tasks: Vec::new(),
        images: Vec::new(),
        import_manifests: Vec::new(),
    };
    let offline_sync = OfflineSyncRequest {
        schema_version: SCHEMA_VERSION,
        dataset_id: "ds_1".into(),
        user_id: "user_1".into(),
        fragments: Vec::new(),
    };
    let keybindings_value = serde_json::to_value(keybindings).unwrap();
    assert_eq!(keybindings_value["panDragModifier"], json!("control"));

    for value in [
        serde_json::to_value(config).unwrap(),
        serde_json::to_value(index).unwrap(),
        serde_json::to_value(state).unwrap(),
        keybindings_value,
        serde_json::to_value(snapshot).unwrap(),
        serde_json::to_value(offline_bundle).unwrap(),
        serde_json::to_value(offline_sync).unwrap(),
    ] {
        assert_eq!(value.get("schemaVersion"), Some(&json!(3)));
        assert!(value.get("schema_version").is_none());
    }
}

use super::*;
use labello_domain::{
    AnnotationType, ClassId, DatasetId, DatasetMetadata, ImageId, ImageRecord, ImagesIndex,
    ReviewConfig, SCHEMA_VERSION, TaskDefinition, TaskId, TutorialContent,
};

type Signal = std::sync::Arc<tokio::sync::Notify>;
tokio::task_local! {pub(super) static PAUSE_PUBLICATION: (Signal, Signal);}

async fn fixture(directory: &std::path::Path, timestamp: Timestamp) -> DatasetRepository {
    let repo = DatasetRepository::new(directory);
    let mut metadata = DatasetMetadata::new(DatasetId::from("dataset"), "Dataset", timestamp);
    for id in ["a", "b"] {
        metadata.tasks.push(TaskDefinition {
            task_id: TaskId::from(id),
            name: id.into(),
            annotation_type: AnnotationType::BoundingBox,
            class_ids: vec![ClassId::from(id)],
            instructions: TutorialContent {
                title: id.into(),
                example_text: String::new(),
                example_images: Vec::new(),
            },
            skeleton: None,
            review: ReviewConfig::default(),
            prelabel_config_ids: Vec::new(),
            manual_box_guide_migration: None,
            enabled: true,
        });
    }
    repo.initialize(metadata).await.unwrap();
    let image = ImageRecord {
        image_id: ImageId::from("image"),
        blake3: "hash".into(),
        canonical_path: "images/test.png".into(),
        known_paths: Vec::new(),
        duplicate_paths: Vec::new(),
        file_name: "test.png".into(),
        byte_size: 1,
        width: 1,
        height: 1,
        media_type: "image/png".into(),
        source_memberships: None,
    };
    repo.save_images_index(&ImagesIndex {
        detached_by_hash: Default::default(),
        schema_version: SCHEMA_VERSION,
        image_count: 1,
        images_by_hash: std::collections::BTreeMap::from([("hash".into(), image)]),
    })
    .await
    .unwrap();
    repo
}

#[tokio::test]
async fn focus_is_persisted_across_restart_changes_only_at_boundary_and_rejects_corruption() {
    let directory = tempfile::tempdir().unwrap();
    let timestamp: Timestamp = "2026-01-02T12:03:00Z".parse().unwrap();
    let repo = fixture(directory.path(), timestamp).await;
    let feed = crate::changes::ChangeFeed::default();
    let mut notices = feed.subscribe();
    let repo = repo.with_change_feed(feed, DatasetId::from("dataset"));
    let (initial, concurrent) =
        tokio::join!(repo.scoring_focus(timestamp), repo.scoring_focus(timestamp));
    let initial = initial.unwrap();
    assert_eq!(
        tokio::time::timeout(std::time::Duration::from_secs(1), notices.recv())
            .await
            .unwrap()
            .unwrap(),
        crate::changes::Change::Dataset(DatasetId::from("dataset"))
    );
    assert_eq!(initial, concurrent.unwrap());
    assert_eq!(initial[0].task_id, Some(TaskId::from("a")));
    assert_eq!(initial[0].starts_at, timestamp);
    let boundary: Timestamp = "2026-01-02T12:20:00Z".parse().unwrap();
    assert_eq!(initial[0].ends_at, boundary);
    let submitted_at: Timestamp = "2026-01-02T12:05:00Z".parse().unwrap();
    let mut task_state = labello_domain::TaskState::new(TaskId::from("a"), submitted_at);
    task_state.status = TaskStatus::Submitted;
    task_state.completed_by = Some(labello_domain::UserId::from("author"));
    task_state.completed_at = Some(submitted_at);
    repo.append_events_atomic(
        &ImageId::from("image"),
        &[labello_domain::EventLogEntry::new(
            1,
            ImageId::from("image"),
            labello_domain::UserId::from("author"),
            labello_domain::DatasetRole::Annotator,
            submitted_at,
            labello_domain::EventPayload::TaskStateChanged { task_state },
        )],
    )
    .await
    .unwrap();
    let reopened = DatasetRepository::new(directory.path());
    assert_eq!(reopened.scoring_focus(timestamp).await.unwrap(), initial);
    let next = reopened.scoring_focus(boundary).await.unwrap();
    assert_eq!(next[1].task_id, Some(TaskId::from("b")));
    assert_eq!(next[1].starts_at, boundary);
    assert_eq!(next[0], initial[0]);
    let snapshot = reopened.create_snapshot().await.unwrap();
    assert!(
        snapshot
            .files
            .iter()
            .any(|file| file.path == ".labello/scoring/focus-v1.json")
    );
    let path = directory.path().join(".labello/scoring/focus-v1.json");
    crate::fsjson::write_json_atomic(&path, &serde_json::json!({"version":99,"windows":[]}))
        .await
        .unwrap();
    assert!(
        DatasetRepository::new(directory.path())
            .scoring_focus(boundary)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn legacy_winner_survives_rollout_and_yield_breaks_backlog_tie_at_midnight() {
    let directory = tempfile::tempdir().unwrap();
    let before: Timestamp = "2026-01-02T23:59:59.999999999Z".parse().unwrap();
    let midnight: Timestamp = "2026-01-03T00:00:00Z".parse().unwrap();
    let repo = fixture(directory.path(), before).await;
    let mut config = repo.load_dataset().await.unwrap();
    // One image, two unfinished tasks, one Overview each. Rule 2 scores
    // a at 1/8 (approval follows) and b at 1/4. Rule 1 retains tied a.
    config.tasks[1].review.workflow = labello_domain::ReviewWorkflow::None;
    repo.save_dataset(&config).await.unwrap();
    let path = directory.path().join(".labello/scoring/focus-v1.json");
    crate::fsjson::write_json_atomic(
        &path,
        &serde_json::json!({
            "version": 1, "windows": [{
                "startsAt":"2026-01-02T23:40:00Z", "endsAt":midnight, "taskId":"a"
            }]
        }),
    )
    .await
    .unwrap();
    let bytes = tokio::fs::read(&path).await.unwrap();
    let legacy = repo.scoring_focus(before).await.unwrap();
    assert_eq!(legacy[0].rule_version, 1);
    assert_eq!(legacy[0].task_id, Some("a".into()));
    assert_eq!(bytes, tokio::fs::read(&path).await.unwrap());
    let started = Signal::default();
    let resume = Signal::default();
    let writer = repo.clone();
    let request = tokio::spawn(
        PAUSE_PUBLICATION.scope((started.clone(), resume.clone()), async move {
            writer.scoring_focus(midnight).await
        }),
    );
    started.notified().await;
    request.abort();
    assert!(request.await.unwrap_err().is_cancelled());
    config.tasks[1].enabled = false;
    repo.save_dataset(&config).await.unwrap();
    resume.notify_one();
    let next = repo.scoring_focus(midnight).await.unwrap();
    assert_eq!(next[0], legacy[0]);
    assert_eq!(next[1].starts_at, midnight);
    assert_eq!(next[1].rule_version, FOCUS_YIELD_RULE);
    assert_eq!(next[1].task_id, Some("b".into()));

    let snapshot = repo.create_snapshot().await.unwrap();
    let bytes = repo
        .snapshot_file(&snapshot.snapshot_id, ".labello/scoring/focus-v1.json")
        .await
        .unwrap();
    assert_eq!(bytes, tokio::fs::read(&path).await.unwrap());
    let day = midnight.date_naive();
    assert_eq!(
        repo.scoring_focus_range(midnight, day, day).await.unwrap(),
        next[1..]
    );
    assert_eq!(
        repo.compute_dataset_stats_at(before)
            .await
            .unwrap()
            .scoring_focus,
        Some(legacy[0].clone())
    );

    drop(repo);
    let repo = DatasetRepository::new(directory.path());
    assert_eq!(repo.scoring_focus(midnight).await.unwrap(), next);
}

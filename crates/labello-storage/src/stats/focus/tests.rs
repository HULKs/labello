use super::*;
use labello_domain::{
    AnnotationType, ClassId, DatasetId, DatasetMetadata, ImageId, ImageRecord, ImagesIndex,
    ReviewConfig, SCHEMA_VERSION, TaskDefinition, TaskId, TutorialContent,
};

type Signal = std::sync::Arc<tokio::sync::Notify>;
pub(super) type RecoveryPause = (Signal, Signal);
tokio::task_local! {pub(super) static PAUSE_RECOVERY: RecoveryPause;}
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
    assert_eq!(initial[0].pass, Some(WorkflowVariant::Overview));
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
    assert!(snapshot.files.iter().any(|file| file.path == FOCUS_JOURNAL));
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
    assert_eq!(next[1].rule_version, FOCUS_PASS_RULE);
    assert_eq!(next[1].task_id, Some("b".into()));
    assert_eq!(next[1].pass, Some(WorkflowVariant::Overview));

    assert_eq!(bytes, tokio::fs::read(&path).await.unwrap());
    let snapshot = repo.create_snapshot().await.unwrap();
    let bytes = repo
        .snapshot_file(&snapshot.snapshot_id, ".labello/scoring/focus-v1.json")
        .await
        .unwrap();
    assert_eq!(bytes, tokio::fs::read(&path).await.unwrap());
    let journal_snapshot = repo
        .snapshot_file(&snapshot.snapshot_id, FOCUS_JOURNAL)
        .await
        .unwrap();
    assert_eq!(
        journal_snapshot,
        tokio::fs::read(directory.path().join(FOCUS_JOURNAL))
            .await
            .unwrap()
    );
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

#[tokio::test]
async fn cancelled_reader_holds_scoring_lock_until_journal_recovery_finishes() {
    let directory = tempfile::tempdir().unwrap();
    let timestamp = "2026-01-03T00:00:00Z".parse().unwrap();
    let repo = fixture(directory.path(), timestamp).await;
    let initial = repo.scoring_focus(timestamp).await.unwrap();
    let boundary = initial[0].ends_at;
    let path = directory.path().join(FOCUS_JOURNAL);
    let mut torn = tokio::fs::read(&path).await.unwrap();
    torn.extend_from_slice(b"{");
    tokio::fs::write(&path, torn).await.unwrap();

    let repo = DatasetRepository::new(directory.path());
    let reader = repo.clone();
    let started = Signal::default();
    let resume = Signal::default();
    let request = tokio::spawn(
        PAUSE_RECOVERY.scope((started.clone(), resume.clone()), async move {
            reader.scoring_focus(timestamp).await
        }),
    );
    started.notified().await;
    request.abort();
    assert!(request.await.unwrap_err().is_cancelled());

    assert!(
        repo.scoring.try_lock().is_err(),
        "recovery released its lock"
    );
    let writer = repo.scoring_focus(boundary);
    tokio::pin!(writer);
    tokio::select! {
        biased;
        result = &mut writer => panic!("writer finished during recovery: {result:?}"),
        () = std::future::ready(()) => {}
    }
    resume.notify_one();
    let committed = writer.await.unwrap();
    assert_eq!(committed.len(), 2);
    assert_eq!(committed[0], initial[0]);
    assert_eq!(committed[1].starts_at, boundary);
    // Inspect disk directly: scoring_focus could regenerate a lost window.
    let journal = std::fs::read_to_string(path).unwrap();
    let persisted: Vec<FocusWindow> = journal
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(persisted, committed);
}

tokio::task_local! {pub(super) static INTERRUPT: usize;}

#[tokio::test]
async fn restart_after_each_journal_publication_step() {
    let timestamp = "2026-01-03T00:00:00Z".parse().unwrap();
    for step in 0..4 {
        let directory = tempfile::tempdir().unwrap();
        let repo = fixture(directory.path(), timestamp).await;
        assert!(
            INTERRUPT
                .scope(step, repo.scoring_focus(timestamp))
                .await
                .is_err()
        );
        let mut config = repo.load_dataset().await.unwrap();
        config.tasks[0].enabled = false;
        repo.save_dataset(&config).await.unwrap();
        let reopened = DatasetRepository::new(directory.path());
        let windows = reopened.scoring_focus(timestamp).await.unwrap();
        assert_eq!(windows.len(), 1);
        let winner = if step == 0 { "b" } else { "a" };
        assert_eq!(windows[0].task_id, Some(winner.into()));
    }
}

#[tokio::test]
async fn bumped_reader_accepts_all_prior_rules_and_recovers_torn_tail() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join(FOCUS_JOURNAL);
    tokio::fs::create_dir_all(path.parent().unwrap())
        .await
        .unwrap();
    let mut bytes = Vec::new();
    for (rule, minute) in [(1, "00"), (2, "20"), (3, "40")] {
        let starts_at: Timestamp = format!("2026-01-03T00:{minute}:00Z").parse().unwrap();
        bytes.extend(
            serde_json::to_vec(&FocusWindow {
                starts_at,
                ends_at: starts_at + std::time::Duration::from_secs(1200),
                task_id: Some("a".into()),
                pass: (rule == FOCUS_PASS_RULE).then_some(WorkflowVariant::Objects),
                rule_version: rule,
                boost_percent: 25,
            })
            .unwrap(),
        );
        bytes.push(b'\n');
    }
    let torn_journal = [&bytes[..], b"{\"startsAt\""].concat();
    tokio::fs::write(&path, &torn_journal).await.unwrap();
    assert!(matches!(
        FocusHistory::load(directory.path(), 2, None).await,
        Err(StorageError::UnsupportedFocusRule)
    ));
    assert_eq!(torn_journal, tokio::fs::read(&path).await.unwrap());

    let history = FocusHistory::load(directory.path(), 3, None).await.unwrap();
    assert_eq!(
        history
            .windows
            .iter()
            .map(|w| w.rule_version)
            .collect::<Vec<_>>(),
        [1, 2, 3]
    );
    assert_eq!(bytes, tokio::fs::read(&path).await.unwrap());
}

#[tokio::test]
async fn rule_two_stays_active_and_rollout_neither_backdates_nor_invents_a_pass() {
    let directory = tempfile::tempdir().unwrap();
    let before = "2026-01-03T00:19:00Z".parse().unwrap();
    let activated = "2026-01-03T00:24:00Z".parse().unwrap();
    let repo = fixture(directory.path(), before).await;
    let path = directory.path().join(FOCUS_JOURNAL);
    tokio::fs::create_dir_all(path.parent().unwrap())
        .await
        .unwrap();
    let original = b"{\"ruleVersion\":2,\"taskId\":\"b\",\"startsAt\":\"2026-01-03T00:00:00Z\",\"endsAt\":\"2026-01-03T00:20:00Z\",\"boostPercent\":25}\n";
    tokio::fs::write(&path, original).await.unwrap();
    let old = repo.scoring_focus(before).await.unwrap();
    assert_eq!(old[0].pass, None);
    let next = repo.scoring_focus(activated).await.unwrap();
    assert_eq!(next[0], old[0]);
    assert_eq!(next[1].starts_at, activated);
    assert_eq!(next[1].task_id, Some("b".into()));
    assert_eq!(next[1].pass, Some(WorkflowVariant::Overview));
    assert!(tokio::fs::read(&path).await.unwrap().starts_with(original));
    let mut config = repo.load_dataset().await.unwrap();
    for task in &mut config.tasks {
        task.enabled = false;
    }
    repo.save_dataset(&config).await.unwrap();
    let restarted = DatasetRepository::new(directory.path());
    assert_eq!(restarted.scoring_focus(activated).await.unwrap(), next);
    let empty = restarted.scoring_focus(next[1].ends_at).await.unwrap();
    assert_eq!((empty[2].task_id.as_ref(), empty[2].pass), (None, None));
}

#[tokio::test]
async fn contradictory_focus_records_fail_before_recovering_a_torn_tail() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join(FOCUS_JOURNAL);
    tokio::fs::create_dir_all(path.parent().unwrap())
        .await
        .unwrap();
    for (rule, task, pass) in [
        (2, Some("a"), Some("objects")),
        (3, Some("a"), None),
        (3, None, Some("overview")),
        (3, Some("a"), Some("unknown")),
    ] {
        let record = serde_json::json!({
            "ruleVersion": rule, "taskId": task, "pass": pass, "boostPercent": 25,
            "startsAt": "2026-01-03T00:00:00Z", "endsAt": "2026-01-03T00:20:00Z"
        });
        let bytes = format!("{record}\n{{").into_bytes();
        tokio::fs::write(&path, &bytes).await.unwrap();
        assert!(
            FocusHistory::load(directory.path(), FOCUS_PASS_RULE, None)
                .await
                .is_err()
        );
        assert_eq!(tokio::fs::read(&path).await.unwrap(), bytes);
    }
}

#[tokio::test]
async fn midnight_focus_matches_annotation_queue_across_generated_datasets() {
    use labello_domain::*;
    let before: Timestamp = "2026-01-02T23:59:00Z".parse().unwrap();
    let midnight = "2026-01-03T00:00:00Z".parse().unwrap();
    let mut seed = 981_333_u32;
    let mut draw = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        seed >> 16
    };
    for case in 0..32 {
        let directory = tempfile::tempdir().unwrap();
        let repo = fixture(directory.path(), before).await;
        let mut config = repo.load_dataset().await.unwrap();
        let user: UserId = "reader".into();
        config.role_assignments.push(DatasetRoleAssignment {
            dataset_id: config.dataset_id.clone(),
            user_id: user.clone(),
            roles: [DatasetRole::Annotator].into(),
            assigned_at: before,
            assigned_by: None,
        });
        config.bounding_box_visibility.iou_threshold = 1.0;
        repo.save_dataset(&config).await.unwrap();
        let legacy = directory.path().join(".labello/scoring/focus-v1.json");
        crate::fsjson::write_json_atomic(
            &legacy,
            &serde_json::json!({"version":1,"windows":[
                {"startsAt":"2026-01-02T23:40:00Z","endsAt":midnight,"taskId":"b"}
            ]}),
        )
        .await
        .unwrap();
        let mut events = Vec::new();
        for (i, task) in config.tasks.iter_mut().enumerate() {
            let approval = if case == 0 { i == 0 } else { draw() % 2 == 0 };
            task.review.workflow = if approval {
                ReviewWorkflow::Approval
            } else {
                ReviewWorkflow::None
            };
            let boxes = if case == 0 {
                2 * i
            } else {
                (draw() % 6) as usize
            };
            for j in 0..boxes {
                events.push(EventLogEntry::new(
                    events.len() as u64 + 1,
                    "image".into(),
                    user.clone(),
                    DatasetRole::Annotator,
                    before,
                    EventPayload::AnnotationVersionCreated {
                        annotation: AnnotationVersion::native(
                            format!("box-{i}-{j}").into(),
                            task.task_id.clone(),
                            task.class_ids[0].clone(),
                            AnnotationType::BoundingBox,
                            AnnotationGeometry::BoundingBox(BoundingBox {
                                x: 0.1 + 0.01 * j as f32,
                                y: 0.1,
                                width: 0.2,
                                height: 0.2,
                            }),
                            user.clone(),
                            before,
                        ),
                        previous_version: None,
                        reason: None,
                    },
                ));
            }
        }
        if !events.is_empty() {
            repo.append_events_atomic(&"image".into(), &events)
                .await
                .unwrap();
        }
        config.bounding_box_visibility.iou_threshold = if case == 0 {
            0.5
        } else {
            (draw() % 101) as f32 / 100.0
        };
        repo.save_dataset(&config).await.unwrap();
        let queues = repo
            .role_queues(&user, AssignmentKind::Annotation)
            .await
            .unwrap();
        if case == 0 {
            assert_eq!(queues.opportunities.len(), 2);
            assert!(
                queues
                    .opportunities
                    .iter()
                    .all(|(yield_, _)| yield_.display_value() == 0.125)
            );
        }
        let (_, best) = queues
            .opportunities
            .iter()
            .max_by_key(|(score, op)| (score, op.task_id == "b"))
            .unwrap();
        let windows = repo.scoring_focus(midnight).await.unwrap();
        assert_eq!(windows[1].task_id.as_ref().unwrap().as_str(), best.task_id);
        assert_eq!(
            windows[1].pass,
            Some(match best.leading_pass {
                WorkPass::Objects => WorkflowVariant::Objects,
                WorkPass::Overview => WorkflowVariant::Overview,
            })
        );
    }
}

use super::*;

const EVENTS: &str = include_str!("../../../../labello-domain/tests/fixtures/mixed-events.jsonl");

async fn fixture(path: &Path, version: u32) -> DatasetRepository {
    let repo = DatasetRepository::new(path);
    repo.initialize(DatasetMetadata::new("rehearsal".into(), "Dataset", now()))
        .await
        .unwrap();
    let mut config: DatasetConfig = read_toml(&repo.dataset_path()).await.unwrap();
    config.created_at = "2026-01-02T03:04:05Z".parse().unwrap();
    config.updated_at = config.created_at;
    config.schema_version = version;
    write_toml_atomic(&repo.dataset_path(), &config)
        .await
        .unwrap();
    let image = ImageRecord {
        image_id: "img_1".into(),
        blake3: "a".repeat(64),
        canonical_path: "images/legacy.png".into(),
        known_paths: vec!["images/legacy.png".into()],
        duplicate_paths: vec![],
        file_name: "legacy.png".into(),
        byte_size: 1,
        width: 1,
        height: 1,
        media_type: "image/png".into(),
        source_memberships: Some(vec!["train".into()]),
    };
    let index = ImagesIndex {
        schema_version: version,
        detached_by_hash: [(image.blake3.clone(), image)].into(),
        ..Default::default()
    };
    write_json_atomic(&repo.images_index_path(), &index)
        .await
        .unwrap();
    crate::fsjson::write_bytes_atomic(&repo.events_path(&"img_1".into()), EVENTS.as_bytes())
        .await
        .unwrap();
    DatasetRepository::new(path)
}

#[tokio::test]
async fn offline_upgrade_resumes_at_each_stage() {
    for version in [2, 3] {
        for phase in [
            Phase::Prepared,
            Phase::Config,
            Phase::Schema,
            Phase::Index,
            Phase::States,
            Phase::Verified,
            Phase::Active,
        ] {
            let dir = tempfile::tempdir().unwrap();
            let repo = fixture(dir.path(), version).await;
            let expected = repo.v4_report().await.unwrap();
            let result = CRASH
                .scope(phase, async {
                    repo.upgrade_v4().await?;
                    repo.activate_v4().await
                })
                .await;
            assert!(result.is_err(), "{version} {phase:?}");
            let resumed = DatasetRepository::new(dir.path());
            assert_eq!(resumed.v4_journal().await.unwrap().unwrap().phase, phase);
            if phase != Phase::Active {
                assert!(resumed.load_dataset().await.is_err());
            }
            assert_eq!(resumed.upgrade_v4().await.unwrap(), expected);
            assert!(
                read_current_toml::<DatasetConfig>(&repo.dataset_path())
                    .await
                    .is_err()
            );
            resumed.activate_v4().await.unwrap();
            let active = DatasetRepository::new(dir.path());
            let metadata = active.load_dataset().await.unwrap();
            assert_eq!(metadata.schema_version, 4);
            assert_eq!(
                metadata
                    .migration_history
                    .iter()
                    .filter(|r| r.to_version == 4)
                    .count(),
                1
            );
            assert_eq!(
                active
                    .load_images_index()
                    .await
                    .unwrap()
                    .detached_by_hash
                    .len(),
                1
            );
            assert_eq!(
                tokio::fs::read(active.events_path(&"img_1".into()))
                    .await
                    .unwrap(),
                EVENTS.as_bytes()
            );
            let state: ImageState = read_json(&active.state_path(&"img_1".into()))
                .await
                .unwrap();
            assert_eq!(state.current_sequence, expected.events);
        }
    }
}

#[tokio::test]
async fn verifies_rehearsal_snapshots_and_rejects_changes_after_upgrade() {
    let before = tempfile::tempdir().unwrap();
    let after = tempfile::tempdir().unwrap();
    let baseline = fixture(before.path(), 3).await;
    let candidate = fixture(after.path(), 3).await;
    let old = candidate.create_snapshot().await.unwrap();
    candidate.upgrade_v4().await.unwrap();
    candidate.activate_v4().await.unwrap();
    let active = DatasetRepository::new(after.path());
    baseline.verify_v4_copy(&active, &[]).await.unwrap();
    let latest = active.create_snapshot().await.unwrap();
    let id: ImageId = "img_1".into();
    for snapshot in [old, latest] {
        assert_eq!(
            active
                .snapshot_file(
                    &snapshot.snapshot_id,
                    &format!("annotations/{id}/events.jsonl")
                )
                .await
                .unwrap(),
            EVENTS.as_bytes()
        );
    }
    crate::fsjson::write_bytes_atomic(&active.events_path(&id), b"")
        .await
        .unwrap();
    assert!(baseline.verify_v4_copy(&active, &[]).await.is_err());
}

#[tokio::test]
async fn activation_refuses_changed_published_config() {
    let temp = tempfile::tempdir().unwrap();
    let repo = fixture(temp.path(), 3).await;
    assert!(repo.activate_v4().await.is_err());
    repo.upgrade_v4().await.unwrap();
    let mut config: DatasetConfig = read_toml(&repo.dataset_path()).await.unwrap();
    config.name.push('!');
    write_toml_atomic(&repo.dataset_path(), &config)
        .await
        .unwrap();
    assert!(repo.activate_v4().await.is_err());
}
#[tokio::test]
async fn legacy_fingerprint_controls_template_publication() {
    for proven in [true, false] {
        let root = tempfile::tempdir().unwrap();
        let repo = fixture(root.path(), 3).await;
        let mut config: DatasetConfig =
            toml::from_str(include_str!("../../../tests/fixtures/dataset-pose-v4.toml")).unwrap();
        config.schema_version = 3;
        config.pose_templates.clear();
        let mut opening: EventLogEntry = serde_json::from_str(
            include_str!("../../../../labello-domain/tests/fixtures/pose-v4.jsonl")
                .lines()
                .next()
                .unwrap(),
        )
        .unwrap();
        opening.schema_version = 3;
        opening.pose = None;
        if let EventPayload::Workflow { event } = &mut opening.payload
            && let labello_domain::WorkflowEvent::AssignmentOpened { context, .. } = event.as_mut()
            && proven
        {
            context.task_fingerprint = labello_domain::workflow_task_fingerprint(&config.tasks[0]);
        }
        write_toml_atomic(&repo.dataset_path(), &config)
            .await
            .unwrap();
        let log = format!(
            "{}\n{}\n",
            EVENTS.trim_end(),
            serde_json::to_string(&opening).unwrap()
        );
        crate::fsjson::write_bytes_atomic(&repo.events_path(&"img_1".into()), log.as_bytes())
            .await
            .unwrap();
        let report = repo.upgrade_v4().await.unwrap();
        let upgraded: DatasetConfig = read_toml(&repo.dataset_path()).await.unwrap();
        let id: TaskId = "pose".into();
        assert_eq!(upgraded.pose_templates.contains_key(&id), proven);
        assert_eq!(report.ambiguous_tasks.contains(&id), !proven);
    }
}

#[tokio::test]
async fn ordinary_commits_cross_the_writer_gate_only_after_activation() {
    let root = tempfile::tempdir().unwrap();
    let repo = fixture(root.path(), 3).await;
    let actor = labello_domain::Actor {
        user_id: "user".into(),
        role: labello_domain::DatasetRole::Annotator,
    };
    let payload = EventPayload::TaskStateChanged {
        task_state: labello_domain::TaskState::new("boxes".into(), now()),
    };
    let image: ImageId = "img_1".into();
    assert_eq!(
        repo.append_payload(&image, &actor, payload.clone())
            .await
            .unwrap()
            .schema_version,
        3
    );
    repo.upgrade_v4().await.unwrap();
    assert!(
        repo.append_payload(&image, &actor, payload.clone())
            .await
            .is_err()
    );
    repo.activate_v4().await.unwrap();
    let active = DatasetRepository::new(root.path());
    let event = active
        .append_payload(&image, &actor, payload)
        .await
        .unwrap();
    assert_eq!(event.schema_version, 4);
    assert_eq!(
        active
            .rebuild_image_state(&image)
            .await
            .unwrap()
            .schema_version,
        4
    );
    let snapshot = active.create_snapshot().await.unwrap();
    let bytes = active
        .snapshot_file(&snapshot.snapshot_id, "annotations/img_1/events.jsonl")
        .await
        .unwrap();
    assert_eq!(
        std::str::from_utf8(&bytes).unwrap().lines().last().unwrap(),
        serde_json::to_string(&event).unwrap()
    );
}

#[tokio::test]
async fn interrupted_publication_rejects_replaced_sources_and_accepts_its_own_rename() {
    let root = tempfile::tempdir().unwrap();
    let repo = fixture(root.path(), 3).await;
    assert!(
        CRASH
            .scope(Phase::Prepared, repo.upgrade_v4())
            .await
            .is_err()
    );
    let original = tokio::fs::read(repo.dataset_path()).await.unwrap();
    std::fs::write(
        repo.dataset_path(),
        [original.as_slice(), b"\n# intervening update\n"].concat(),
    )
    .unwrap();
    assert!(repo.upgrade_v4().await.is_err());
    let staged = repo.v4_directory().join(paths::DATASET_FILE);
    std::fs::copy(staged, repo.dataset_path()).unwrap();
    let staged_schema = repo.v4_directory().join(paths::SCHEMA_FILE);
    let schema = std::fs::read(&staged_schema).unwrap();
    std::fs::write(&staged_schema, b"{}").unwrap();
    assert!(repo.upgrade_v4().await.is_err());
    std::fs::write(staged_schema, schema).unwrap();
    repo.upgrade_v4().await.unwrap();
    repo.activate_v4().await.unwrap();
}

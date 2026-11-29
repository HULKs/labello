use labello_domain::{DatasetConfig, DatasetSnapshot, KeybindingSet};

#[test]
fn dataset_and_account_preferences_keep_their_toml_shapes() {
    let config_text = include_str!("fixtures/dataset-v3.toml");
    let config: DatasetConfig = toml::from_str(config_text).unwrap();
    assert_eq!(config.workflow_queue.max_pending_overviews, Some(3));
    assert_eq!(
        toml::Value::try_from(config).unwrap(),
        config_text.parse::<toml::Value>().unwrap()
    );

    let bindings_text = include_str!("fixtures/keybindings-v3.toml");
    let bindings: KeybindingSet = toml::from_str(bindings_text).unwrap();
    assert_eq!(
        toml::Value::try_from(bindings).unwrap(),
        bindings_text.parse::<toml::Value>().unwrap()
    );
}

#[tokio::test]
async fn snapshot_writer_matches_the_persisted_manifest() {
    let root = tempfile::tempdir().unwrap();
    let repo = labello_storage::DatasetRepository::new(root.path());
    std::fs::write(
        repo.dataset_path(),
        include_bytes!("fixtures/dataset-v3.toml"),
    )
    .unwrap();
    std::fs::write(
        repo.images_index_path(),
        include_bytes!("fixtures/images-index-v3.json"),
    )
    .unwrap();
    let expected_text = include_str!("fixtures/snapshot-v3.json");
    let expected: DatasetSnapshot = serde_json::from_str(expected_text).unwrap();
    let mut actual = repo.create_snapshot().await.unwrap();
    assert_eq!(repo.list_snapshots().await.unwrap(), [actual.clone()]);
    // Creation assigns a fresh ID and timestamp to each copy.
    actual.snapshot_id = expected.snapshot_id;
    actual.created_at = expected.created_at;
    assert_eq!(
        serde_json::to_value(actual).unwrap(),
        serde_json::from_str::<serde_json::Value>(expected_text).unwrap()
    );
}

#[tokio::test]
async fn mixed_pose_log_rebuilds_on_restart_without_publishing_v4_bytes() {
    let root = tempfile::tempdir().unwrap();
    let repo = labello_storage::DatasetRepository::new(root.path());
    let image = labello_domain::ImageId::from("img_1");
    let path = repo.events_path(&image);
    let events = concat!(
        include_str!("../../labello-domain/tests/fixtures/mixed-events.jsonl"),
        include_str!("../../labello-domain/tests/fixtures/pose-v4.jsonl")
    );
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, events).unwrap();
    let state = repo.rebuild_image_state(&image).await.unwrap();
    let restarted = labello_storage::DatasetRepository::new(root.path());
    let again = restarted.rebuild_image_state(&image).await.unwrap();
    assert_eq!(state, again);
    let drafts = again.resumed_pose_drafts(&"b".into()).unwrap().unwrap();
    assert!(matches!(
        &drafts[0].slots[..],
        [
            labello_domain::PoseSlot::Positioned(_),
            labello_domain::PoseSlot::Occluded(_),
            labello_domain::PoseSlot::Absent,
            labello_domain::PoseSlot::Unanswered
        ]
    ));
    assert_eq!(std::fs::read(path).unwrap(), events.as_bytes());
    assert!(!repo.state_path(&image).exists());
}

#[test]
fn toml_template_history_preserves_explicit_drops_with_writer_off() {
    use labello_domain::{
        KeypointSpec, SkeletonSpec, SlotDestination, SlotMapping, TemplateHistory, TemplateRevision,
    };
    let revision = |ids: &[&str]| TemplateRevision {
        template_id: "pose".into(),
        layout: SkeletonSpec {
            keypoints: ids
                .iter()
                .map(|id| KeypointSpec {
                    name: (*id).into(),
                    required: false,
                })
                .collect(),
            edges: vec![],
            allow_absent: true,
            allow_hidden: true,
        },
    };
    let old = revision(&["nose", "tail"]);
    let new = revision(&["nose", "ear"]);
    let mapping = SlotMapping {
        from: old.pin().unwrap(),
        to: new.pin().unwrap(),
        previous: [
            ("nose".into(), SlotDestination::Keep("nose".into())),
            ("tail".into(), SlotDestination::Drop),
        ]
        .into(),
        added: ["ear".into()].into(),
    };
    let history = TemplateHistory {
        revisions: vec![old, new],
        mappings: vec![mapping],
        presentation: Default::default(),
    };
    let encoded = toml::to_string(&history).unwrap();
    let decoded: TemplateHistory = toml::from_str(&encoded).unwrap();
    decoded.validate().unwrap();
    assert_eq!(decoded, history);
    let mut config: DatasetConfig =
        toml::from_str(include_str!("fixtures/dataset-v3.toml")).unwrap();
    config.pose_templates.insert("pose".into(), history);
    assert!(config.validate_pose_templates().is_err());
    assert!(toml::to_string(&config).is_err());
    config.schema_version = 4;
    assert!(config.validate_pose_templates().is_err()); // no corresponding task
    assert!(toml::to_string(&config).is_err());
}

#[test]
fn staged_config_fixture_keeps_slot_identity_separate_from_its_label() {
    let config: DatasetConfig =
        toml::from_str(include_str!("fixtures/dataset-pose-v4.toml")).unwrap();
    config.validate_pose_templates().unwrap();
    let history = &config.pose_templates[&labello_domain::TaskId::from("pose")];
    assert_eq!(history.revisions[0].layout.keypoints[0].name, "slot-1");
    assert_eq!(history.presentation["slot-1"].label, "Nose");
    assert!(toml::to_string(&config).is_err());
}

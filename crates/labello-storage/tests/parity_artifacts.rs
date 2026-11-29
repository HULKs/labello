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

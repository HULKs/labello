use std::{fs, path::Path, process::Command};

use labello_domain::{
    Actor, DatasetConfig, DatasetRole, EventPayload, ImageRecord, ImagesIndex, TaskState,
    TaskStatus, now,
};
use labello_storage::DatasetRepository;

#[tokio::test]
async fn normalize_adjudication_before_capturing_the_activation_baseline() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("dataset");
    fs::create_dir(&root).unwrap();
    let repo = DatasetRepository::new(&root);
    let mut config: DatasetConfig =
        toml::from_str(include_str!("fixtures/dataset-pose-v4.toml")).unwrap();
    config.pose_templates.clear();
    config.schema_version = 3;
    let task = config.tasks[0].task_id.clone();
    repo.initialize(config.clone().into_metadata(Default::default()))
        .await
        .unwrap();
    let image = ImageRecord {
        image_id: "img_1".into(),
        blake3: "a".repeat(64),
        canonical_path: "images/a.png".into(),
        known_paths: vec!["images/a.png".into()],
        duplicate_paths: vec![],
        file_name: "a.png".into(),
        byte_size: 1,
        width: 1,
        height: 1,
        media_type: "image/png".into(),
        source_memberships: None,
    };
    repo.save_images_index(&ImagesIndex {
        image_count: 1,
        images_by_hash: [(image.blake3.clone(), image.clone())].into(),
        ..Default::default()
    })
    .await
    .unwrap();
    repo.append_payload(
        &image.image_id,
        &Actor {
            user_id: "legacy".into(),
            role: DatasetRole::LegacyAdjudicator,
        },
        EventPayload::TaskStateChanged {
            task_state: TaskState {
                task_id: task.clone(),
                status: TaskStatus::LegacyAdjudicationRequired,
                outcome: None,
                assigned_to: None,
                completed_by: None,
                completed_at: None,
                updated_at: now(),
            },
        },
    )
    .await
    .unwrap();
    config.review_policy_version = 0;
    fs::write(repo.dataset_path(), toml::to_string(&config).unwrap()).unwrap();

    let capture = || {
        Command::new(env!("CARGO_BIN_EXE_labello-replay-capture"))
            .arg(&root)
            .output()
            .unwrap()
    };
    let premature = capture();
    assert!(!premature.status.success(), "premature baseline accepted");
    assert!(String::from_utf8_lossy(&premature.stderr).contains("review-policy normalization"));
    assert!(premature.stdout.is_empty());
    let source = DatasetRepository::new(&root);
    source.load_dataset_config().await.unwrap();
    assert_eq!(
        source
            .load_image_state(&image.image_id)
            .await
            .unwrap()
            .task_states[&task]
            .status,
        TaskStatus::NeedsCorrection
    );
    let normalized = capture();
    assert!(normalized.status.success());
    let baseline = dir.path().join("baseline.json");
    fs::write(&baseline, normalized.stdout).unwrap();
    let operator = |mode: &str, extra: Option<&Path>| {
        let output = Command::new(env!("CARGO_BIN_EXE_labello-upgrade"))
            .arg(mode)
            .arg(&root)
            .args(extra)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    operator("upgrade", None);
    operator("activate", Some(&baseline));
    DatasetRepository::new(&root).load_dataset().await.unwrap();
}

#[tokio::test]
async fn capture_compares_committed_focus_windows_even_without_contributors() {
    let dir = tempfile::tempdir().unwrap();
    let dataset = dir.path().join("ds_synthetic");
    let scoring = dataset.join(".labello/scoring");
    fs::create_dir_all(&scoring).unwrap();
    fs::write(
        dataset.join("labello.dataset.toml"),
        include_str!("fixtures/dataset-v3.toml"),
    )
    .unwrap();
    let baseline = dir.path().join("before");
    let candidate = dir.path().join("after");
    let capture = |out: &Path| {
        let run = Command::new(env!("CARGO_BIN_EXE_labello-replay-capture"))
            .arg(&dataset)
            .output()
            .unwrap();
        assert!(run.status.success());
        fs::write(out, run.stdout).unwrap();
    };
    let compare = || {
        Command::new(env!("CARGO_BIN_EXE_labello-replay-capture"))
            .arg("compare")
            .arg(&baseline)
            .arg(&candidate)
            .output()
            .unwrap()
            .status
            .success()
    };
    let record =
        br#"{"startsAt":"2026-01-01T00:00:00Z","endsAt":"2026-01-01T00:20:00Z","taskId":null}"#;
    let journal = scoring.join("windows.jsonl");
    fs::write(&journal, [record.as_slice(), b"\n"].concat()).unwrap();
    capture(&baseline);
    fs::write(&journal, [record.as_slice(), b"\n{"].concat()).unwrap();
    capture(&candidate);
    assert!(compare());
    assert!(fs::read(&journal).unwrap().ends_with(b"\n{"));
    fs::write(&journal, []).unwrap();
    capture(&candidate);
    assert!(!compare());
}

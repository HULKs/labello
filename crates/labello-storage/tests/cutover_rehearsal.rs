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

// A single ambiguous pose keeps work publication pending until map-plan.
#[cfg(target_os = "linux")]
fn prepare_mapping(root: &Path, plan: &Path, history_path: &Path, history: &[u8]) {
    let mut config: DatasetConfig =
        toml::from_str(include_str!("fixtures/dataset-pose-v4.toml")).unwrap();
    config.schema_version = 3;
    config.pose_templates.clear();
    config.label_classes.push(labello_domain::LabelClass {
        class_id: "animal".into(),
        name: "Animal".into(),
        color: "#ffffff".into(),
        description: None,
    });
    fs::create_dir_all(root.join("images")).unwrap();
    fs::write(
        root.join("labello.dataset.toml"),
        toml::to_string(&config).unwrap(),
    )
    .unwrap();
    fs::write(
        root.join("images-index.json"),
        serde_json::to_vec(&ImagesIndex::default()).unwrap(),
    )
    .unwrap();
    let mut pose: labello_domain::EventLogEntry = serde_json::from_str(
        include_str!("../../labello-domain/tests/fixtures/pose-v4.jsonl")
            .lines()
            .next()
            .unwrap(),
    )
    .unwrap();
    pose.schema_version = 3;
    pose.pose = None;
    let events = include_str!("../../labello-domain/tests/fixtures/mixed-events.jsonl");
    fs::create_dir_all(root.join("annotations/img_1")).unwrap();
    fs::write(
        root.join("annotations/img_1/events.jsonl"),
        format!("{events}{}\n", serde_json::to_string(&pose).unwrap()),
    )
    .unwrap();
    fs::create_dir_all(root.join(history_path.parent().unwrap())).unwrap();
    fs::write(root.join(history_path), history).unwrap();
    let upgraded = Command::new(env!("CARGO_BIN_EXE_labello-upgrade"))
        .arg("upgrade")
        .arg(root)
        .output()
        .unwrap();
    assert!(upgraded.status.success());
    let report: serde_json::Value = serde_json::from_slice(&upgraded.stdout).unwrap();
    fs::write(
        plan,
        serde_json::json!([{"task":"pose","image":"img_1","revision":report["target_revisions"]["pose"]}])
            .to_string(),
    )
    .unwrap();
}

#[cfg(target_os = "linux")]
#[test]
fn short_writes_preserve_the_last_checkpoint_and_event_history() {
    let dir = tempfile::tempdir().unwrap();
    let operator = env!("CARGO_BIN_EXE_labello-upgrade");
    let plan = dir.path().join("plan.json");
    let history = include_bytes!("../../labello-domain/tests/fixtures/browser-reported.jsonl");
    let first: labello_domain::EventLogEntry =
        serde_json::from_slice(history.split(|b| *b == b'\n').next().unwrap()).unwrap();
    let history_path = Path::new("annotations")
        .join(first.image_id.as_str())
        .join("events.jsonl");
    let journal = Path::new(".labello/migrations/schema-v3-to-v4/journal.json");

    let source = dir.path().join("source");
    prepare_mapping(&source, &plan, &history_path, history);
    let run = |root: &Path| {
        let status = Command::new(operator)
            .arg("map-plan")
            .arg(root)
            .arg(&plan)
            .status()
            .unwrap();
        assert!(status.success());
        fs::read(root.join(journal)).unwrap()
    };
    let copy = |name: &str| {
        let copy = dir.path().join(name);
        assert!(
            Command::new("cp")
                .arg("-R")
                .arg(&source)
                .arg(&copy)
                .status()
                .unwrap()
                .success()
        );
        copy
    };
    let original = fs::read(source.join(journal)).unwrap();
    let good = copy("good");
    let expected = run(&good);
    assert!(expected.len() < history.len());
    for (stage, limit) in [
        ("seal", original.len()),
        ("work", expected.len() - 1),
        ("events", history.len() - 1),
    ] {
        let root = copy(stage);
        // Restrict only this operator. Turn SIGXFSZ into a returned write error.
        let failed = Command::new("env")
            .args(["--ignore-signal=XFSZ", "prlimit"])
            .arg(format!("--fsize={limit}"))
            .arg("--")
            .arg(operator)
            .arg("map-plan")
            .arg(&root)
            .arg(&plan)
            .output()
            .unwrap();
        assert_eq!(failed.status.code(), Some(1), "{stage}");
        assert!(
            String::from_utf8_lossy(&failed.stderr).contains("FileTooLarge"),
            "{stage}"
        );
        let bytes = fs::read(root.join(journal)).unwrap();
        let checkpoint: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(checkpoint["phase"], "Verified");
        if stage == "seal" {
            assert!(
                bytes == original,
                "failed seal replaced the original journal"
            );
        } else if stage == "work" {
            assert!(checkpoint["mappings"]["pose"]["img_1"].is_object());
            assert!(checkpoint["work"].is_null());
        } else {
            assert_eq!(checkpoint["work"]["complete"], false);
        }
        assert!(
            fs::read(root.join(&history_path)).unwrap() == history.as_slice(),
            "{stage} replaced historical data"
        );
        assert!(run(&root) == expected, "{stage} retry changed the journal");
        assert!(
            fs::read(root.join(&history_path)).unwrap()
                == fs::read(good.join(&history_path)).unwrap(),
            "{stage} retry changed history"
        );
    }
}

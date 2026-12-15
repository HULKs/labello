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
    let old = baseline.create_snapshot().await.unwrap();
    for entry in walkdir::WalkDir::new(baseline.snapshots_dir()) {
        let entry = entry.unwrap();
        let path = candidate
            .snapshots_dir()
            .join(entry.path().strip_prefix(baseline.snapshots_dir()).unwrap());
        if entry.file_type().is_dir() {
            std::fs::create_dir_all(path).unwrap();
        } else {
            std::fs::copy(entry.path(), path).unwrap();
        }
    }
    candidate.upgrade_v4().await.unwrap();
    candidate.activate_v4().await.unwrap();
    let active = DatasetRepository::new(after.path());
    baseline.verify_v4_copy(&active, &[]).await.unwrap();
    let member = active
        .snapshots_dir()
        .join(&old.snapshot_id)
        .join("annotations/img_1/events.jsonl");
    std::fs::write(&member, []).unwrap();
    assert!(baseline.verify_v4_copy(&active, &[]).await.is_err());
    std::fs::write(member, EVENTS).unwrap();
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
        assert!(upgraded.pose_templates.contains_key(&id));
        if !proven {
            assert!(repo.activate_v4().await.is_err());
            assert!(
                repo.map_v4(id.clone(), "img_1".into(), "wrong", Default::default())
                    .await
                    .is_err()
            );
            for _ in 0..2 {
                repo.map_v4(
                    id.clone(),
                    "img_1".into(),
                    &report.target_revisions[&id],
                    Default::default(),
                )
                .await
                .unwrap();
            }
        }
        repo.activate_v4().await.unwrap();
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
    active.load_dataset_config().await.unwrap();
    let history_before = std::fs::read(active.events_path(&image)).unwrap();
    let legacy = EventLogEntry::new(
        active
            .load_image_state(&image)
            .await
            .unwrap()
            .current_sequence
            + 1,
        image.clone(),
        actor.user_id.clone(),
        actor.role.clone(),
        now(),
        payload.clone(),
    );
    assert!(
        active
            .append_events_atomic(&image, &[legacy])
            .await
            .is_err()
    );
    assert_eq!(
        std::fs::read(active.events_path(&image)).unwrap(),
        history_before
    );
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

#[tokio::test]
async fn detached_and_dot_prefixed_histories_are_both_replayed() {
    let temp = tempfile::tempdir().unwrap();
    let repo = fixture(temp.path(), 3).await;
    let id = ImageId::from(".legacy");
    crate::fsjson::write_bytes_atomic(
        &repo.events_path(&id),
        EVENTS.replace("img_1", ".legacy").as_bytes(),
    )
    .await
    .unwrap();
    let report = repo.v4_report().await.unwrap();
    assert_eq!((report.images, report.events), (2, 4));
    assert_eq!(repo.upgrade_v4().await.unwrap(), report);
    assert_eq!(
        read_json::<ImageState>(&repo.state_path(&id))
            .await
            .unwrap()
            .current_sequence,
        2
    );
}

#[tokio::test]
async fn rehearsal_checks_content_of_immutable_dataset_and_server_files() {
    let root = tempfile::tempdir().unwrap();
    let baseline = fixture(&root.path().join("before/rehearsal"), 3).await;
    let candidate = fixture(&root.path().join("after/rehearsal"), 3).await;
    let paths = [
        "images/a.jpg",
        "users/user/keybindings.toml",
        ".labello/imports/test/manifest.json",
        ".labello/imports/test/source-objects.jsonl",
        ".labello/migrations/schema-v2-to-v3/generations/test",
        ".labello/workspaces/test",
        "../.labello-server/auth.json",
        "../.labello-server/users/user/keybindings.toml",
        "../.labello-server/imports/draft",
        "../.labello-server/exports/job",
        "../.labello-server/jobs/v1/snapshot/job",
        "../.labello-server/jobs/v1/ingest/job",
        "../.labello-server/prelabels/model",
    ];
    let manifest = super::super::tests::import_fixture_manifest("rehearsal".into(), "test".into());
    for relative in paths {
        for repo in [&baseline, &candidate] {
            let file = repo.root().join(relative);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            if relative.ends_with("keybindings.toml") {
                write_toml_atomic(&file, &KeybindingSet::defaults_for("user".into()))
                    .await
                    .unwrap();
            } else if relative.ends_with("manifest.json") {
                write_json_atomic(&file, &manifest).await.unwrap();
            } else {
                std::fs::write(file, b"original").unwrap();
            }
        }
    }
    for repo in [&baseline, &candidate] {
        let history = serde_json::json!({"version":1,"windows":[
            {"startsAt":"2026-01-02T23:40:00Z","endsAt":"2026-01-03T00:00:00Z","taskId":"a"},
            {"startsAt":"2026-01-03T00:00:00Z","endsAt":"2026-01-03T00:20:00Z","taskId":"b","ruleVersion":2,"boostPercent":25}
        ]});
        write_json_atomic(
            &repo.root().join(".labello/scoring/focus-v1.json"),
            &history,
        )
        .await
        .unwrap();
    }
    for repo in [&baseline, &candidate] {
        repo.scoring_focus("2026-01-03T00:20:00Z".parse().unwrap())
            .await
            .unwrap();
    }
    candidate.upgrade_v4().await.unwrap();
    baseline.verify_v4_copy(&candidate, &[]).await.unwrap();
    for relative in paths.into_iter().chain([
        ".labello/scoring/focus-v1.json",
        crate::stats::focus::FOCUS_JOURNAL,
    ]) {
        let file = candidate.root().join(relative);
        let saved = std::fs::read(&file).unwrap();
        std::fs::write(&file, []).unwrap();
        assert!(
            baseline.verify_v4_copy(&candidate, &[]).await.is_err(),
            "{relative}"
        );
        std::fs::write(file, saved).unwrap();
    }
}

#[tokio::test]
async fn displayed_legacy_edits_pin_only_a_live_assignment() {
    use labello_domain::{AssignmentKind, DatasetRole, DatasetRoleAssignment, WorkflowEvent};
    for (live, upgrade) in [(true, false), (true, true), (false, true)] {
        let temp = tempfile::tempdir().unwrap();
        let repo = fixture(temp.path(), 3).await;
        let mut config: DatasetConfig =
            toml::from_str(include_str!("../../../tests/fixtures/dataset-pose-v4.toml")).unwrap();
        config.schema_version = 3;
        config.pose_templates.clear();
        let spec = config.tasks[0].skeleton.as_mut().unwrap();
        let first = spec.keypoints[0].clone();
        spec.keypoints = ["left", "right", "slot-1", "tail"]
            .map(|name| {
                let mut slot = first.clone();
                slot.name = name.into();
                slot
            })
            .into();
        let user: labello_domain::UserId = "alice".into();
        config.role_assignments.push(DatasetRoleAssignment {
            dataset_id: config.dataset_id.clone(),
            user_id: user.clone(),
            roles: [DatasetRole::Annotator].into(),
            assigned_at: now(),
            assigned_by: None,
        });
        write_toml_atomic(&repo.dataset_path(), &config)
            .await
            .unwrap();
        let mut index: ImagesIndex = read_json(&repo.images_index_path()).await.unwrap();
        index.images_by_hash = std::mem::take(&mut index.detached_by_hash);
        write_json_atomic(&repo.images_index_path(), &index)
            .await
            .unwrap();
        let mut log = EVENTS.to_owned();
        let mut next_edits = None;
        for line in include_str!("../../../../labello-domain/tests/fixtures/pose-v4.jsonl")
            .lines()
            .take(3)
        {
            let mut event: EventLogEntry = serde_json::from_str(line).unwrap();
            event.schema_version = 3;
            event.pose = None;
            if let EventPayload::Workflow { event } = &mut event.payload {
                match event.as_mut() {
                    WorkflowEvent::AssignmentOpened {
                        assignment,
                        context,
                    } => {
                        if live {
                            assignment.expires_at =
                                Some(now() + std::time::Duration::from_secs(3600));
                        }
                        context.task_fingerprint =
                            labello_domain::workflow_task_fingerprint(&config.tasks[0]);
                    }
                    WorkflowEvent::EditsSaved { edits, .. } => {
                        let labello_domain::ReviewCorrectionChange::Add {
                            class_id,
                            geometry: labello_domain::AnnotationGeometry::Skeleton(pose),
                            ..
                        } = &mut edits.changes[0]
                        else {
                            panic!()
                        };
                        *class_id = "animal".into();
                        pose.keypoints[2].name = "slot-1".into();
                        pose.keypoints.swap(0, 1);
                        next_edits = Some(edits.clone());
                    }
                    _ => {}
                }
            }
            log.push_str(&serde_json::to_string(&event).unwrap());
            log.push('\n');
        }
        let image = "img_1".into();
        crate::fsjson::write_bytes_atomic(&repo.events_path(&image), log.as_bytes())
            .await
            .unwrap();
        if upgrade {
            assert!(repo.upgrade_v4().await.unwrap().ambiguous_images.is_empty());
            repo.activate_v4().await.unwrap();
        }
        let active = DatasetRepository::new(temp.path());
        let id = "a".into();
        let result = active
            .save_workflow_edits(
                &user,
                crate::assignment::AssignmentContext {
                    assignment_id: &id,
                    image_id: &image,
                    task_id: &"pose".into(),
                    kind: AssignmentKind::Annotation,
                },
                next_edits.unwrap(),
                5,
            )
            .await;
        if !upgrade {
            assert!(result.unwrap().pose_history.is_none());
            continue;
        }
        if live {
            let state = result.unwrap();
            use labello_domain::PoseSlot;
            let history = state.pose_history.as_ref().unwrap();
            let revision = &history.assignments[&id];
            let draft = &history.drafts[&state.current_sequence][0];
            assert_eq!(draft.pin, revision.pin().unwrap());
            assert!(matches!(
                draft.slots[..],
                [
                    PoseSlot::Positioned(_),
                    PoseSlot::Occluded(_),
                    PoseSlot::Absent,
                    PoseSlot::Unanswered
                ]
            ));
            let events = active.load_events(&image).await.unwrap();
            let legacy: Vec<EventLogEntry> = log
                .lines()
                .map(|line| serde_json::from_str(line).unwrap())
                .collect();
            for end in 1..=legacy.len() {
                assert_eq!(
                    labello_domain::rebuild_state(image.clone(), &legacy[..end]).unwrap(),
                    labello_domain::rebuild_state(image.clone(), &events[..end]).unwrap()
                );
            }
            let renewal = labello_domain::rebuild_state(image.clone(), &events[..6]).unwrap();
            assert_eq!(&renewal.pose_history.unwrap().assignments[&id], revision);
            assert_eq!(state, active.rebuild_image_state(&image).await.unwrap());
        } else {
            assert!(result.is_err());
            assert_eq!(active.load_events(&image).await.unwrap().len(), 5);
        }
    }
}

async fn saved_pose_copies(
    dir: &Path,
    retired: bool,
) -> (DatasetRepository, DatasetRepository, TaskId, [ImageId; 2]) {
    let baseline = fixture(&dir.join("before/dataset"), 3).await;
    let candidate = fixture(&dir.join("after/dataset"), 3).await;
    let mut config: DatasetConfig =
        toml::from_str(include_str!("../../../tests/fixtures/dataset-pose-v4.toml")).unwrap();
    config.schema_version = 3;
    config.pose_templates.clear();
    config.label_classes.push(labello_domain::LabelClass {
        class_id: "animal".into(),
        name: "Animal".into(),
        color: "#ffffff".into(),
        description: None,
    });
    if retired {
        config.tasks.clear();
    }
    let task = TaskId::from("pose");
    let images = [ImageId::from("img_1"), ImageId::from("unindexed")];
    let mut history = EVENTS.to_string();
    for line in include_str!("../../../../labello-domain/tests/fixtures/pose-v4.jsonl")
        .lines()
        .take(3)
    {
        let mut event: EventLogEntry = serde_json::from_str(line).unwrap();
        event.schema_version = 3;
        event.pose = None;
        history.push_str(&serde_json::to_string(&event).unwrap());
        history.push('\n');
    }
    for repo in [&baseline, &candidate] {
        write_toml_atomic(&repo.dataset_path(), &config)
            .await
            .unwrap();
        for image in &images {
            crate::fsjson::write_bytes_atomic(
                &repo.events_path(image),
                history.replace("img_1", image.as_str()).as_bytes(),
            )
            .await
            .unwrap();
        }
    }
    (baseline, candidate, task, images)
}

#[tokio::test]
async fn mapping_plan_checks_every_choice_before_sealing_and_resumes_the_same_decisions() {
    for retired in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let (baseline, candidate, task, images) = saved_pose_copies(root.path(), retired).await;
        let report = candidate.upgrade_v4().await.unwrap();
        let revision = report
            .target_revisions
            .get(&task)
            .map_or("historical-only", String::as_str);
        let plan = images.map(|image| PoseMappingChoice {
            task: task.clone(),
            slots: report.historical_slots[&task][&image]
                .iter()
                .map(|name| {
                    (
                        name.clone(),
                        (!retired && name == "left").then(|| "slot-1".into()),
                    )
                })
                .collect(),
            image,
            revision: revision.to_owned(),
        });
        let path = candidate.v4_directory().join(JOURNAL);
        let original = std::fs::read(&path).unwrap();
        let mut bad = plan.to_vec();
        bad[1].slots.remove("nose");
        let mut wrong_layout = plan.to_vec();
        wrong_layout[1].revision.push_str("different");
        for invalid in [
            vec![plan[0].clone()],
            vec![plan[0].clone(); 2],
            bad,
            wrong_layout,
        ] {
            assert!(candidate.map_v4_plan(invalid).await.is_err());
            assert_eq!(std::fs::read(&path).unwrap(), original);
        }
        if retired {
            candidate
                .map_v4(
                    task.clone(),
                    plan[0].image.clone(),
                    revision,
                    plan[0].slots.clone(),
                )
                .await
                .unwrap();
        }
        let interrupted = CRASH
            .scope(Phase::Verified, candidate.map_v4_plan(plan.to_vec()))
            .await;
        assert!(interrupted.is_err());
        let sealed = candidate.v4_journal().await.unwrap().unwrap();
        assert_eq!(sealed.mappings[&task].len(), 2);
        assert!(sealed.work.is_none());
        let reopened = DatasetRepository::new(candidate.root());
        let mut reversed = plan.to_vec();
        reversed.reverse();
        reopened.map_v4_plan(reversed).await.unwrap();
        baseline.verify_v4_copy(&reopened, &[]).await.unwrap();
        reopened.activate_v4().await.unwrap();
        let active = std::fs::read(&path).unwrap();
        reopened.map_v4_plan(plan.to_vec()).await.unwrap();
        if !retired {
            let mut changed = plan.to_vec();
            changed[0].slots.insert("left".into(), None);
            assert!(reopened.map_v4_plan(changed).await.is_err());
        }
        assert_eq!(std::fs::read(&path).unwrap(), active);
    }
}

#[tokio::test]
async fn saved_pose_edits_require_sealed_mappings_even_after_retirement() {
    for retired in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let (baseline, candidate, task, images) = saved_pose_copies(root.path(), retired).await;
        let report = candidate.upgrade_v4().await.unwrap();
        assert_eq!(report.ambiguous_images[&task], images.clone().into());
        let revision = report
            .target_revisions
            .get(&task)
            .map_or("historical-only", String::as_str);
        let staged =
            crate::fsjson::stage_bytes(&candidate.v4_directory().join(JOURNAL), b"incomplete")
                .await
                .unwrap();
        assert_eq!(candidate.upgrade_v4().await.unwrap(), report);
        for image in &images {
            assert!(candidate.activate_v4().await.is_err());
            let names = &report.historical_slots[&task][image];
            assert_eq!(*names, ["left", "right", "nose"].map(String::from).into());
            let slots = names
                .iter()
                .map(|name| {
                    (
                        name.clone(),
                        (!retired && name == "left").then(|| "slot-1".into()),
                    )
                })
                .collect();
            candidate
                .map_v4(task.clone(), image.clone(), revision, slots)
                .await
                .unwrap();
        }
        assert!(!staged.exists());
        let journal_path = candidate.v4_directory().join(JOURNAL);
        let original = std::fs::read(&journal_path).unwrap();
        let staged = crate::fsjson::stage_bytes(&journal_path, b"partial")
            .await
            .unwrap();
        baseline.verify_v4_copy(&candidate, &[]).await.unwrap();
        assert!(staged.exists());
        for tamper in ["missing", "nonexistent", "duplicate"] {
            let mut journal = candidate.v4_journal().await.unwrap().unwrap();
            let choices = journal.mappings.get_mut(&task).unwrap();
            if tamper == "missing" {
                choices.remove(&images[0]);
            } else {
                let name = if tamper == "duplicate" {
                    "slot-1"
                } else {
                    "no-such-slot"
                };
                choices
                    .get_mut(&images[0])
                    .unwrap()
                    .slots
                    .insert("right".into(), Some(name.into()));
            }
            write_json_atomic(&journal_path, &journal).await.unwrap();
            assert!(candidate.activate_v4().await.is_err(), "{tamper}");
            assert!(
                baseline.verify_v4_copy(&candidate, &[]).await.is_err(),
                "{tamper}"
            );
            std::fs::write(&journal_path, &original).unwrap();
        }
        candidate.activate_v4().await.unwrap();
        assert!(!staged.exists());
    }
}

#[tokio::test]
async fn colour_publication_resumes_with_one_record_and_preserves_corrections_policy() {
    for version in [2, 3] {
        for published in [false, true] {
            for compliant in [false, true] {
                let directory = tempfile::tempdir().unwrap();
                let repo = fixture(directory.path(), version).await;
                let mut config: DatasetConfig = read_toml(&repo.dataset_path()).await.unwrap();
                let pose: DatasetConfig =
                    toml::from_str(include_str!("../../../tests/fixtures/dataset-pose-v4.toml"))
                        .unwrap();
                config.tasks = pose.tasks;
                config.tasks[0].review.allow_reviewer_corrections = published;
                let colours: &[&str] = if compliant {
                    &["#FF9A2E"]
                } else {
                    &["#ffffff", "#FF9A2E", "#ff9a2f", "oops"]
                };
                config.label_classes = colours
                    .iter()
                    .enumerate()
                    .map(|(i, c)| labello_domain::LabelClass {
                        class_id: format!("class{i}").into(),
                        name: format!("Class {i}"),
                        color: c.to_string(),
                        description: None,
                    })
                    .collect();
                write_toml_atomic(&repo.dataset_path(), &config)
                    .await
                    .unwrap();
                assert!(
                    COLOUR_CRASH
                        .scope(published, repo.upgrade_v4())
                        .await
                        .is_err()
                );
                let resumed = DatasetRepository::new(directory.path());
                assert!(resumed.activate_v4().await.is_err());
                let plan = resumed.v4_journal().await.unwrap().unwrap();
                let before = std::fs::read(repo.dataset_path()).unwrap();
                resumed.upgrade_v4().await.unwrap();
                let committed = std::fs::read(repo.dataset_path()).unwrap();
                if compliant || published {
                    assert_eq!(before, committed);
                }
                resumed.upgrade_v4().await.unwrap();
                assert_eq!(committed, std::fs::read(repo.dataset_path()).unwrap());
                let record = resumed
                    .v4_journal()
                    .await
                    .unwrap()
                    .unwrap()
                    .colours
                    .unwrap();
                assert!(record.complete);
                assert_eq!(
                    record.migration.changes,
                    plan.colours.unwrap().migration.changes
                );
                let current: DatasetConfig = read_toml(&repo.dataset_path()).await.unwrap();
                assert_eq!(
                    current.tasks[0].review.allow_reviewer_corrections,
                    published
                );
                if compliant {
                    assert!(record.migration.changes.is_empty());
                    assert_eq!(current.label_classes, config.label_classes);
                } else {
                    assert_eq!(record.migration.changes.len(), 3);
                    assert_eq!(
                        current
                            .label_classes
                            .iter()
                            .map(|c| c.color.as_str())
                            .collect::<Vec<_>>(),
                        ["#faf2a2", "#FF9A2E", "#e2916d", "#fe5fd6"]
                    );
                }
                resumed.activate_v4().await.unwrap();
                assert_eq!(
                    std::fs::read(repo.events_path(&"img_1".into())).unwrap(),
                    EVENTS.as_bytes()
                );
            }
        }
    }
}

#[tokio::test]
async fn pre_colour_active_roots_remain_readable_and_upgrade_from_latest_save() {
    for (count, color) in [(0, ""), (1, "#FF9A2E"), (40, "#ffffff")] {
        let directory = tempfile::tempdir().unwrap();
        let repo = fixture(directory.path(), 3).await;
        repo.upgrade_v4().await.unwrap();
        repo.activate_v4().await.unwrap();
        // Reconstruct a root activated before colour migration existed.
        let mut journal = repo.v4_journal().await.unwrap().unwrap();
        journal.colours = None;
        let mut config: DatasetConfig = read_toml(&repo.dataset_path()).await.unwrap();
        config.label_classes = (0..count)
            .map(|index| labello_domain::LabelClass {
                class_id: format!("class{index}").into(),
                name: format!("Class {index}"),
                color: color.into(),
                description: None,
            })
            .collect();
        write_toml_atomic(&repo.dataset_path(), &config)
            .await
            .unwrap();
        journal.config = file_hash(&repo.dataset_path()).await.unwrap();
        record_phase(&repo.v4_directory().join(JOURNAL), &journal)
            .await
            .unwrap();

        let active = DatasetRepository::new(directory.path());
        let mut metadata = active.load_dataset().await.unwrap();
        metadata.name = "Renamed".into();
        active.save_dataset(&metadata).await.unwrap();
        let saved = std::fs::read(active.dataset_path()).unwrap();
        let reopened = DatasetRepository::new(directory.path());
        assert_eq!(reopened.load_dataset().await.unwrap().name, "Renamed");
        assert!(
            COLOUR_CRASH
                .scope(false, reopened.upgrade_v4())
                .await
                .is_err()
        );
        let resumed = DatasetRepository::new(directory.path());
        resumed.upgrade_v4().await.unwrap();
        let after = std::fs::read(resumed.dataset_path()).unwrap();
        resumed.upgrade_v4().await.unwrap();
        assert_eq!(after, std::fs::read(resumed.dataset_path()).unwrap());
        let mut migrated = resumed.load_dataset().await.unwrap();
        assert_eq!(migrated.name, metadata.name);
        assert_eq!(migrated.label_classes.len(), count);
        let migration = resumed
            .v4_journal()
            .await
            .unwrap()
            .unwrap()
            .colours
            .unwrap()
            .migration;
        let changes = migration.changes;
        if count < 40 {
            assert_eq!(saved, after);
            assert!(changes.is_empty());
        } else {
            assert_eq!(changes.len(), count);
            let warning = migration.palette_capacity.first().unwrap();
            assert_ne!(warning.class_id, warning.other_class_id);
            assert!(warning.distance.parse::<f64>().unwrap() < 0.080);
            migrated.label_classes[0].description = Some("Edited".into());
            resumed.save_dataset(&migrated).await.unwrap();
            let mut new_class = migrated.label_classes[0].clone();
            new_class.class_id = "extra".into();
            migrated.label_classes.push(new_class);
            assert!(
                resumed
                    .save_dataset(&migrated)
                    .await
                    .unwrap_err()
                    .to_string()
                    .contains("paletteCapacity")
            );
            migrated.label_classes.pop();
            let mut third = migrated
                .label_classes
                .iter()
                .find(|c| c.class_id != warning.class_id && c.class_id != warning.other_class_id)
                .unwrap()
                .clone();
            migrated
                .label_classes
                .retain(|c| c.class_id == warning.class_id || c.class_id == warning.other_class_id);
            third.color = labello_domain::class_palette::next_class_colour(&migrated.label_classes);
            migrated.label_classes.push(third);
            resumed.save_dataset(&migrated).await.unwrap();
        }
    }
}

#[cfg(unix)]
#[tokio::test]
async fn work_publication_kill_child() {
    if let Some(path) = std::env::var_os("LABELLO_TEST_CUTOVER_DATASET") {
        let repo = DatasetRepository::new(path);
        repo.upgrade_v4().await.unwrap();
        repo.activate_v4().await.unwrap();
    }
}

#[cfg(unix)]
#[tokio::test]
async fn sigkill_converges_to_identical_work_event_and_preserves_original_bytes() {
    use std::os::unix::process::ExitStatusExt;
    let history = include_str!("../../../../labello-domain/tests/fixtures/browser-reported.jsonl");
    let event: EventLogEntry = serde_json::from_str(history.lines().next().unwrap()).unwrap();
    let correction: Vec<serde_json::Value> = serde_json::from_str(include_str!(
        "../../../../labello-domain/tests/fixtures/events-v2.json"
    ))
    .unwrap();
    let correction = correction
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    for version in [2, 3] {
        let mut expected = None;
        let mut boundaries = vec![
            None,
            Some("Prepared"),
            Some("published-Config"),
            Some("Config"),
            Some("published-Schema"),
            Some("Schema"),
            Some("published-Index"),
            Some("Index"),
            Some("published-cache"),
            Some("States"),
            Some("Verified"),
            Some("colour-prepared"),
            Some("colour-published"),
            Some("colour-complete"),
            Some("work-stage"),
            Some("work-prepared"),
            Some("work-log"),
            Some("work-state"),
            Some("work-complete"),
            Some("Active"),
        ];
        if version == 2 {
            boundaries.extend(
                [
                    "v2-GenerationPrepared",
                    "v2-DatasetConfigPublished",
                    "v2-ImagesIndexPublished",
                    "v2-SchemaPublished",
                    "v2-KeybindingsPublished",
                    "v2-StatesRebuilt",
                    "v2-Completed",
                ]
                .map(Some),
            );
        }
        for boundary in boundaries {
            let directory = tempfile::tempdir().unwrap();
            let repo = fixture(directory.path(), version).await;
            let mut config: DatasetConfig = read_toml(&repo.dataset_path()).await.unwrap();
            let pose: DatasetConfig =
                toml::from_str(include_str!("../../../tests/fixtures/dataset-pose-v4.toml"))
                    .unwrap();
            let mut task = pose.tasks.into_iter().next().unwrap();
            task.task_id = "bounding_box:person".into();
            task.class_ids = vec!["person".into()];
            task.annotation_type = AnnotationType::BoundingBox;
            task.skeleton = None;
            task.review = labello_domain::ReviewConfig::default();
            config.tasks.push(task);
            let correction_path = repo.events_path(&"img_1".into());
            crate::fsjson::write_bytes_atomic(&correction_path, correction.as_bytes())
                .await
                .unwrap();
            config.label_classes.push(labello_domain::LabelClass {
                class_id: "pixel".into(),
                name: "Pixel".into(),
                color: "#ffffff".into(),
                description: None,
            });
            write_toml_atomic(&repo.dataset_path(), &config)
                .await
                .unwrap();
            let path = repo.events_path(&event.image_id);
            crate::fsjson::write_bytes_atomic(&path, history.as_bytes())
                .await
                .unwrap();
            if let Some(boundary) = boundary {
                let child = std::process::Command::new(std::env::current_exe().unwrap())
                    .args([
                        "--exact",
                        "repository::v4::tests::work_publication_kill_child",
                    ])
                    .env("LABELLO_TEST_CUTOVER_DATASET", directory.path())
                    .env("LABELLO_TEST_CUTOVER_KILL", boundary)
                    .output()
                    .unwrap();
                assert_eq!(
                    child.status.signal(),
                    Some(9),
                    "{version} {boundary}: {}",
                    String::from_utf8_lossy(&child.stdout)
                );
            }
            let cold = DatasetRepository::new(directory.path());
            cold.upgrade_v4().await.unwrap();
            cold.activate_v4().await.unwrap();
            let published = std::fs::read(&path).unwrap();
            assert!(published.starts_with(history.as_bytes()));
            let published_correction = std::fs::read(&correction_path).unwrap();
            assert!(published_correction.starts_with(correction.as_bytes()));
            let actual = (published.clone(), published_correction);
            let bytes = expected.get_or_insert_with(|| actual.clone());
            assert_eq!(&actual, bytes);
            let next = DatasetRepository::new(directory.path());
            next.upgrade_v4().await.unwrap();
            assert_eq!(std::fs::read(&path).unwrap(), published);
            let events = next.load_events(&event.image_id).await.unwrap();
            assert_eq!(events.len(), history.lines().count() + 1);
            assert_eq!(
                rebuild_state(event.image_id.clone(), &events).unwrap(),
                read_json::<ImageState>(&repo.state_path(&event.image_id))
                    .await
                    .unwrap()
            );
        }
    }
}

#[tokio::test]
async fn earlier_active_root_requires_a_fresh_activation_after_work_upgrade() {
    for pre_colour in [false, true] {
        let directory = tempfile::tempdir().unwrap();
        let repo = fixture(directory.path(), 3).await;
        repo.upgrade_v4().await.unwrap();
        repo.activate_v4().await.unwrap();
        let live = DatasetRepository::new(directory.path());
        let mut config = live.load_dataset_config().await.unwrap();
        config.name = "Saved after activation".into();
        live.save_dataset(&config).await.unwrap();

        let mut index = live.load_images_index().await.unwrap();
        let mut added = index.detached_by_hash.values().next().unwrap().clone();
        added.image_id = "img_added".into();
        added.blake3 = "b".repeat(64);
        index.detached_by_hash.insert(added.blake3.clone(), added);
        live.save_images_index(&index).await.unwrap();

        let mut journal = live.v4_journal().await.unwrap().unwrap();
        if pre_colour {
            journal.colours = None;
            let mut raw: DatasetConfig = read_toml(&repo.dataset_path()).await.unwrap();
            raw.label_classes.push(labello_domain::LabelClass {
                class_id: "person".into(),
                name: "Person".into(),
                color: "#ffffff".into(),
                description: None,
            });
            let mut task: DatasetConfig =
                toml::from_str(include_str!("../../../tests/fixtures/dataset-pose-v4.toml"))
                    .unwrap();
            let mut task = task.tasks.pop().unwrap();
            task.annotation_type = AnnotationType::BoundingBox;
            task.skeleton = None;
            task.class_ids = vec!["person".into()];
            raw.tasks.push(task);
            write_toml_atomic(&repo.dataset_path(), &raw).await.unwrap();
        }
        journal.work = None;
        record_phase(&repo.v4_directory().join(JOURNAL), &journal)
            .await
            .unwrap();
        let offline = DatasetRepository::new(directory.path());
        assert!(offline.load_dataset().await.is_err());
        let baseline_dir = tempfile::tempdir().unwrap();
        for entry in walkdir::WalkDir::new(directory.path()) {
            let entry = entry.unwrap();
            let path = baseline_dir
                .path()
                .join(entry.path().strip_prefix(directory.path()).unwrap());
            if entry.file_type().is_dir() {
                std::fs::create_dir_all(path).unwrap();
            } else {
                std::fs::copy(entry.path(), path).unwrap();
            }
        }
        let baseline = DatasetRepository::new(baseline_dir.path());
        let current = baseline.v4_report().await.unwrap();
        assert_ne!(current, journal.report);
        assert_eq!(offline.upgrade_v4().await.unwrap(), current);
        assert_eq!(offline.upgrade_v4().await.unwrap(), current);
        assert_eq!(offline.v4_report().await.unwrap(), current);
        assert_eq!(
            offline.v4_journal().await.unwrap().unwrap().report,
            journal.report
        );
        assert!(
            DatasetRepository::new(directory.path())
                .load_dataset()
                .await
                .is_err()
        );
        baseline.verify_v4_copy(&offline, &[]).await.unwrap();
        offline.activate_v4().await.unwrap();
        assert_eq!(
            DatasetRepository::new(directory.path())
                .load_dataset_config()
                .await
                .unwrap()
                .name,
            config.name
        );
    }
}

// The base binary (5ba61465) wrote these artifacts using fixture(path, 3).
// One upgrade stopped at the States crash boundary, the other returned from upgrade_v4.
#[tokio::test]
async fn generation_three_journals_resume_and_activate_against_unchanged_history() {
    let artifacts =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/v4-generation-three");
    for (phase, resume) in [("states", true), ("verified", false), ("verified", true)] {
        for changed in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let repo = fixture(root.path(), 3).await;
            let image = ImageId::from("img_1");
            let journal_path = repo.v4_directory().join(JOURNAL);
            let original_journal =
                std::fs::read(artifacts.join(format!("{phase}-journal.json"))).unwrap();
            crate::fsjson::write_bytes_atomic(&journal_path, &original_journal)
                .await
                .unwrap();
            std::fs::copy(
                artifacts.join(format!("{phase}-config.toml")),
                repo.dataset_path(),
            )
            .unwrap();
            std::fs::copy(artifacts.join("index.json"), repo.images_index_path()).unwrap();
            std::fs::copy(artifacts.join("cache.json"), repo.state_path(&image)).unwrap();
            write_json_atomic(&repo.schema_path(), &labello_domain::v4_schema_bundle())
                .await
                .unwrap();
            let sealed = repo.v4_journal().await.unwrap().unwrap().report;
            assert_eq!(repo.v4_report().await.unwrap(), sealed);
            assert_eq!(
                std::fs::read(repo.state_path(&image)).unwrap(),
                std::fs::read(artifacts.join("cache.json")).unwrap()
            );
            if changed {
                // Both logs decode to exactly the same events. The sealed report also pins their bytes.
                std::fs::write(repo.events_path(&image), format!(" {EVENTS}")).unwrap();
            }
            let result = if resume {
                repo.upgrade_v4().await.map(|_| ())
            } else {
                repo.activate_v4().await
            };
            if changed {
                assert!(result.is_err(), "{phase} accepted changed history");
                assert_eq!(std::fs::read(&journal_path).unwrap(), original_journal);
                continue;
            }
            result.unwrap();
            repo.activate_v4().await.unwrap();
            let cache: ImageState = read_json(&repo.state_path(&image)).await.unwrap();
            assert_eq!(
                cache.review_projection_version,
                labello_domain::REVIEW_PROJECTION_VERSION
            );
            assert_eq!(cache, repo.rebuild_image_state(&image).await.unwrap());
            assert_eq!(
                std::fs::read(repo.events_path(&image)).unwrap(),
                EVENTS.as_bytes()
            );
        }
    }
}

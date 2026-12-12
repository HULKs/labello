use super::*;
use std::time::{Duration, Instant};

fn config(tasks: usize) -> DatasetMetadata {
    let mut m = DatasetMetadata::new("ds".into(), "Dataset", now());
    for i in 0..tasks {
        let class_id: ClassId = format!("class{i}").into();
        m.label_classes.push(LabelClass {
            class_id: class_id.clone(),
            name: format!("Class {i}"),
            color: labello_domain::class_palette::default_class_colour(i),
            description: None,
        });
        m.tasks.push(TaskDefinition {
            task_id: format!("t{i}").into(),
            name: format!("Task {i}"),
            annotation_type: AnnotationType::BoundingBox,
            class_ids: vec![class_id],
            instructions: TutorialContent {
                title: String::new(),
                example_text: String::new(),
                example_images: vec![],
            },
            skeleton: None,
            review: ReviewConfig {
                workflow: ReviewWorkflow::None,
                ..Default::default()
            },
            prelabel_config_ids: vec![],
            manual_box_guide_migration: None,
            enabled: true,
        });
    }
    m
}

fn index(n: usize) -> ImagesIndex {
    let mut index = ImagesIndex::default();
    for i in 0..n {
        let key = i.to_string();
        index.images_by_hash.insert(
            key.clone(),
            ImageRecord {
                image_id: key.clone().into(),
                blake3: key.clone(),
                canonical_path: format!("images/{i}.png"),
                known_paths: vec![],
                duplicate_paths: vec![],
                file_name: format!("{i}.png"),
                byte_size: 1,
                width: 1,
                height: 1,
                media_type: "image/png".into(),
                source_memberships: None,
            },
        );
    }
    index.image_count = n;
    index
}

async fn edit(repo: &DatasetRepository, image: usize, task: usize, status: TaskStatus) {
    let id: ImageId = image.to_string().into();
    let sequence = repo.load_events(&id).await.unwrap().len() as u64 + 1;
    let event = EventLogEntry::new(
        sequence,
        id.clone(),
        "worker".into(),
        DatasetRole::Annotator,
        now(),
        EventPayload::TaskStateChanged {
            task_state: TaskState {
                task_id: format!("t{task}").into(),
                outcome: (status == TaskStatus::Completed)
                    .then_some(TaskOutcome::AnnotationCompleted),
                status,
                assigned_to: None,
                completed_by: None,
                completed_at: None,
                updated_at: now(),
            },
        },
    );
    repo.append_events_atomic(&id, &[event]).await.unwrap();
}

pub(crate) async fn ready(repo: &DatasetRepository) -> ProgressSample {
    tokio::time::timeout(Duration::from_secs(90), async {
        loop {
            match repo.dataset_progress() {
                DatasetProgress::Ready { sample } => return sample,
                DatasetProgress::Building { .. } => {
                    tokio::time::sleep(Duration::from_millis(1)).await
                }
                DatasetProgress::Unavailable { .. } => panic!("unavailable progress"),
            }
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn config_writer_refreshes_warm_progress() {
    let root = tempfile::tempdir().unwrap();
    let repo = DatasetRepository::new(root.path());
    repo.initialize(config(1)).await.unwrap();
    repo.save_images_index(&index(1)).await.unwrap();
    assert_eq!(ready(&repo).await.enabled_workflows, 1);

    let (writer, mut metadata) = repo.config_writer().await.unwrap();
    metadata.tasks[0].enabled = false;
    writer.commit(&metadata).await.unwrap();

    let sample = ready(&repo).await;
    assert_eq!(sample.enabled_workflows, 0);
    assert_eq!(sample.no_enabled_workflows, 1);
}

#[tokio::test]
async fn random_edits_policy_and_membership_match_cold_replay() {
    let root = tempfile::tempdir().unwrap();
    let repo = DatasetRepository::new(root.path());
    let mut config = config(3);
    let mut index = index(9);
    let worker: UserId = "worker".into();
    config.role_assignments.push(DatasetRoleAssignment {
        dataset_id: "ds".into(),
        user_id: worker.clone(),
        roles: [DatasetRole::Annotator].into(),
        assigned_at: now(),
        assigned_by: None,
    });
    config.prelabel_configs.push(PrelabelConfig {
        config_id: "model".into(),
        name: "Model".into(),
        model: ModelSpec {
            model_id: "model".into(),
            display_name: "Model".into(),
            version: None,
            location: "model.onnx".into(),
        },
        execution: PrelabelExecution::ServerSide { command: vec![] },
        output_processing: OutputProcessing {
            confidence_threshold: 0.25,
            suppress_overlaps_iou: None,
        },
        available_to_annotators: true,
        yolo: Some(YoloModelSpec {
            input_size: 320,
            class_ids: vec![Some("class0".into())],
            ..Default::default()
        }),
    });
    repo.initialize(config.clone()).await.unwrap();
    repo.save_images_index(&index).await.unwrap();
    let overview = repo
        .claim_workflow_item(
            &worker,
            &WorkflowSelection {
                task_id: "t0".into(),
                kind: AssignmentKind::Annotation,
                variant: WorkflowVariant::Overview,
            },
            &[],
        )
        .await
        .unwrap()
        .unwrap();
    repo.display_workflow_item(
        &worker,
        crate::assignment::AssignmentContext {
            assignment_id: &overview.assignment_id,
            image_id: &overview.image_id,
            task_id: &overview.task_id,
            kind: overview.kind.clone(),
        },
    )
    .await
    .unwrap();
    // Keep this Overview open while the other images undergo random edits.
    let other_images: Vec<_> = (0..9)
        .filter(|i| i.to_string() != overview.image_id.as_str())
        .collect();
    ready(&repo).await;
    let mut checked_rebinding = false;
    let mut seed = 73_u64;
    for _ in 0..128 {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        let image = other_images[(seed >> 11) as usize % other_images.len()];
        let task = (seed >> 27) as usize % 3;
        match seed >> 61 {
            0 => {
                config.tasks[task].enabled ^= true;
                repo.save_dataset(&config).await.unwrap();
            }
            1 => {
                let k = image.to_string();
                if let Some(r) = index.images_by_hash.remove(&k) {
                    index.detached_by_hash.insert(k, r);
                } else {
                    index
                        .images_by_hash
                        .insert(k.clone(), index.detached_by_hash.remove(&k).unwrap());
                }
                repo.save_images_index(&index).await.unwrap();
            }
            2 => {
                let policy = &mut config.tasks[task].review.workflow;
                *policy = if *policy == ReviewWorkflow::None {
                    ReviewWorkflow::Approval
                } else {
                    ReviewWorkflow::None
                };
                repo.save_dataset(&config).await.unwrap();
            }
            5 => {
                let models = &mut config.tasks[0].prelabel_config_ids;
                if models.is_empty() {
                    models.push("model".into());
                } else {
                    models.clear();
                }
                repo.save_dataset(&config).await.unwrap();
            }
            3 => edit(&repo, image, task, TaskStatus::Submitted).await,
            4 => edit(&repo, image, task, TaskStatus::NeedsCorrection).await,
            _ => edit(&repo, image, task, TaskStatus::Completed).await,
        }
        let mut warm = ready(&repo).await;
        if seed >> 61 == 5
            && config.tasks[0].enabled
            && !config.tasks[0].prelabel_config_ids.is_empty()
        {
            assert!(workflow_prelabel_digest(&config, &config.tasks[0]).is_some());
            assert_eq!(
                repo.candidate_distance(&overview.image_id, &overview.task_id)
                    .unwrap()
                    .pair,
                Pair::Label
            );
            checked_rebinding = true;
        }
        let mut cold = ready(&DatasetRepository::new(root.path())).await;
        assert_eq!(warm.indexed_images as usize, index.images_by_hash.len());
        assert_eq!(
            warm.remaining_histogram.iter().sum::<u32>()
                + warm.unknown_images
                + warm.no_enabled_workflows
                + warm.outside_full_coverage,
            warm.indexed_images
        );
        assert_eq!(
            warm.last_blockers
                .values()
                .map(|a| a.needs_labeling + a.needs_review + a.preparation + a.repair)
                .sum::<u32>(),
            warm.remaining_histogram.get(1).copied().unwrap_or_default()
        );
        warm.sampled_at.clear();
        cold.sampled_at.clear();
        cold.revision = warm.revision;
        assert_eq!(warm, cold);
    }
    assert!(checked_rebinding);
}

#[tokio::test]
async fn delta_during_build_and_warm_candidate() {
    let root = tempfile::tempdir().unwrap();
    let repo = DatasetRepository::new(root.path());
    repo.initialize(config(2)).await.unwrap();
    repo.save_images_index(&index(3)).await.unwrap();
    let blocked = repo.images_index_cache.write().await;
    assert!(matches!(
        repo.dataset_progress(),
        DatasetProgress::Building { previous: None }
    ));
    while repo.progress.lock().pending.config {
        tokio::task::yield_now().await;
    }
    edit(&repo, 1, 0, TaskStatus::Completed).await;
    drop(blocked);
    let sample = ready(&repo).await;
    assert_eq!(sample.remaining_histogram, [0, 1, 2]);
    repo.reset_event_load_count();
    let ProgressImagePage::Ready {
        revision,
        items,
        next_after,
    } = repo.progress_images(None, None, 1).unwrap()
    else {
        panic!("warm page expected")
    };

    assert_eq!(next_after.as_deref(), Some(items[0].image_id.as_str()));
    let ProgressImagePage::Ready {
        items: rest,
        next_after,
        ..
    } = repo
        .progress_images(next_after.map(ImageId::from), Some(&revision), 2)
        .unwrap()
    else {
        panic!("warm continuation expected")
    };
    assert_eq!(next_after, None);
    assert_eq!(rest.len(), 2);
    assert!(rest.iter().all(|row| row.image_id > items[0].image_id));
    let changed = items
        .iter()
        .chain(&rest)
        .find(|row| row.image_id == "1")
        .unwrap();
    assert_eq!(changed.remaining, Some(1));
    assert_eq!(repo.event_load_count(), 0);
    assert_eq!(
        repo.candidate_distance(&"1".into(), &"t1".into()),
        Some(CandidateDistance {
            remaining: 1,
            outside_full_coverage: false,
            pair: Pair::Label
        })
    );
    edit(&repo, 1, 1, TaskStatus::Completed).await;
    repo.reset_event_load_count();
    assert!(
        matches!(repo.dataset_progress(), DatasetProgress::Building {previous:Some(old)} if old == sample)
    );
    assert_eq!(ready(&repo).await.remaining_histogram, [1, 0, 2]);
    assert_eq!(repo.event_load_count(), 1);
}

#[tokio::test]
#[ignore = "100k-image repository benchmark"]
async fn benchmark_progress() {
    let root = tempfile::tempdir().unwrap();
    let repo = DatasetRepository::new(root.path());
    let mut metadata = config(10);
    for user in ["alice", "bob", "carol"] {
        metadata.role_assignments.push(DatasetRoleAssignment {
            dataset_id: "ds".into(),
            user_id: user.into(),
            roles: [DatasetRole::Annotator].into(),
            assigned_at: now(),
            assigned_by: None,
        });
    }
    repo.initialize(metadata).await.unwrap();
    repo.save_images_index(&index(100_000)).await.unwrap();
    let start = Instant::now();
    let sample = ready(&repo).await;
    let cold = start.elapsed();
    assert_eq!(sample.remaining_histogram[10], 100_000);
    let start = Instant::now();
    for _ in 0..10_000 {
        std::hint::black_box(repo.dataset_progress());
    }
    let warm = start.elapsed() / 10_000;
    let start = Instant::now();
    for i in 0..100_000 {
        std::hint::black_box(repo.candidate_distance(&i.to_string().into(), &"t1".into()));
    }
    let distance = start.elapsed() / 100_000;
    let start = Instant::now();
    edit(&repo, 1, 0, TaskStatus::Completed).await;
    let updated = ready(&repo).await;
    assert_eq!(updated.remaining_histogram[9], 1);
    println!(
        "cold {cold:?}, warm GET storage {warm:?}, candidate {distance:?}, single commit to sample {:?}",
        start.elapsed()
    );
    let claim = |user: &'static str| {
        let repo = repo.clone();
        async move {
            let selection = WorkflowSelection {
                task_id: "t0".into(),
                kind: AssignmentKind::Annotation,
                variant: WorkflowVariant::Overview,
            };
            let start = Instant::now();
            assert!(
                repo.claim_workflow_item(&user.into(), &selection, &[])
                    .await
                    .unwrap()
                    .is_some()
            );
            start.elapsed()
        }
    };
    claim("alice").await; // Warm the assignment projection independently of the progress cache.
    let (bob, carol) = tokio::join!(claim("bob"), claim("carol"));
    let start = Instant::now();
    assert_eq!(
        ready(&repo).await.remaining_histogram,
        updated.remaining_histogram
    );
    println!(
        "two concurrent warm claims {bob:?}, {carol:?}; progress refresh after claims {:?}",
        start.elapsed()
    );
    if let Ok(status) = std::fs::read_to_string("/proc/self/status")
        && let Some(peak) = status.lines().find(|line| line.starts_with("VmHWM:"))
    {
        println!("process peak including fixture construction and assignment caches: {peak}");
    }
}

#[tokio::test]
async fn progress_wire_fixtures() {
    let root = tempfile::tempdir().unwrap();
    let repo = DatasetRepository::new(root.path());
    repo.initialize(config(0)).await.unwrap();
    let cold = repo.dataset_progress();
    let mut empty = ready(&repo).await;
    empty.sampled_at = "2026-01-01T00:00:00Z".into();
    empty.revision = DecimalU64(1);
    repo.save_dataset(&config(1)).await.unwrap();
    repo.save_images_index(&index(2)).await.unwrap();
    edit(&repo, 1, 0, TaskStatus::Completed).await;
    let mut sample = ready(&repo).await;
    sample.sampled_at = "2026-01-01T00:00:01Z".into();
    sample.revision = DecimalU64(2);
    let samples = [
        cold,
        DatasetProgress::Ready {
            sample: empty.clone(),
        },
        DatasetProgress::Building {
            previous: Some(empty),
        },
        DatasetProgress::Ready {
            sample: sample.clone(),
        },
        DatasetProgress::Unavailable {
            previous: Some(sample),
        },
    ];
    let fixture = format!("{}\n", serde_json::to_string_pretty(&samples).unwrap());
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../labello-contract/fixtures/dataset-progress.json");
    if std::env::var_os("LABELLO_UPDATE_PROGRESS_FIXTURE").is_some() {
        std::fs::write(&path, &fixture).unwrap();
    }
    assert_eq!(fixture, std::fs::read_to_string(path).unwrap());
}

#[test]
fn excluded_unknown_and_last_actions_reconcile() {
    let mut model = Model::new(&config(2));
    for (i, row) in [
        Some([Pair::Review, Pair::Complete]),
        Some([Pair::Complete, Pair::Label]),
        Some([Pair::Preparation, Pair::Complete]),
        Some([Pair::Repair, Pair::Complete]),
        Some([Pair::Excluded, Pair::Label]),
        Some([Pair::Review, Pair::Label]),
        None,
    ]
    .into_iter()
    .enumerate()
    {
        model.replace(i.to_string().into(), row.map(|r| Box::from(r.as_slice())));
    }
    let c = model.counts;
    assert_eq!(c.remaining_histogram, [0, 4, 1]);
    assert_eq!(
        c.next_action_breakdown,
        ImageActions {
            labeling_only: 1,
            review_only: 1,
            mixed: 1,
            waiting_for_preparation: 1,
            needs_repair: 1
        }
    );
    assert_eq!(
        c.last_blockers["t0"],
        ActionCounts {
            needs_labeling: 0,
            needs_review: 1,
            preparation: 1,
            repair: 1
        }
    );
    assert_eq!(c.last_blockers["t1"].needs_labeling, 1);
    assert_eq!(
        (c.indexed_images, c.unknown_images, c.outside_full_coverage),
        (7, 1, 1)
    );
}

#[tokio::test]
async fn imported_empty_excluded_and_unreadable_histories() {
    let root = tempfile::tempdir().unwrap();
    let repo = DatasetRepository::new(root.path());
    let mut metadata = config(1);
    metadata.tasks[0].review.workflow = ReviewWorkflow::Approval;
    repo.initialize(metadata).await.unwrap();
    repo.save_images_index(&index(4)).await.unwrap();
    for (i, (coverage, status)) in [
        (ImportCoverage::VerifiedEmpty, TaskStatus::Completed),
        (ImportCoverage::VerifiedEmpty, TaskStatus::Submitted),
        (ImportCoverage::Excluded, TaskStatus::Pending),
    ]
    .into_iter()
    .enumerate()
    {
        let id: ImageId = i.to_string().into();
        let event = EventLogEntry::new(
            1,
            id.clone(),
            "admin".into(),
            DatasetRole::DataAdmin,
            now(),
            EventPayload::ImportInitialized {
                import_id: "import".into(),
                annotations: vec![],
                migration_target_sets: vec![],
                task_initializations: vec![ImportTaskInitialization {
                    task_id: "t0".into(),
                    coverage,
                    initial_state: TaskState {
                        task_id: "t0".into(),
                        outcome: (status == TaskStatus::Completed)
                            .then_some(TaskOutcome::ImportedGroundTruth),
                        status,
                        assigned_to: None,
                        completed_by: None,
                        completed_at: None,
                        updated_at: now(),
                    },
                }],
            },
        );
        repo.append_events_atomic(&id, &[event]).await.unwrap();
    }
    let unreadable = repo.events_path(&"3".into());
    std::fs::create_dir_all(unreadable.parent().unwrap()).unwrap();
    std::fs::write(&unreadable, b"unrecognized event").unwrap();
    let sample = ready(&repo).await;
    assert_eq!(sample.remaining_histogram, [1, 1]);
    assert_eq!(sample.last_blockers["t0"].needs_review, 1);
    assert_eq!(
        (sample.unknown_images, sample.outside_full_coverage),
        (1, 1)
    );
    assert!(
        repo.candidate_distance(&"2".into(), &"t0".into())
            .unwrap()
            .outside_full_coverage
    );
    assert!(repo.candidate_distance(&"3".into(), &"t0".into()).is_none());
    std::fs::write(unreadable, b"").unwrap();
    repo.rebuild_image_state(&"3".into()).await.unwrap();
    let repaired = ready(&repo).await;
    assert_eq!(repaired.unknown_images, 0);
    assert_eq!(repaired.last_blockers["t0"].needs_labeling, 1);
}

#[tokio::test]
async fn progress_continuation_survives_restart_unless_image_membership_changes() {
    let root = tempfile::tempdir().unwrap();
    let writer = DatasetRepository::new(root.path());
    writer.initialize(config(1)).await.unwrap();
    let mut initial = index(3);
    initial.images_by_hash.remove("0");
    initial.image_count = 2;
    writer.save_images_index(&initial).await.unwrap();
    let first_reader = DatasetRepository::new(root.path());
    let before = ready(&first_reader).await;
    let ProgressImagePage::Ready {
        revision,
        next_after,
        ..
    } = first_reader.progress_images(None, None, 1).unwrap()
    else {
        panic!("ready page expected")
    };
    assert_eq!(next_after.as_deref(), Some("1"));
    drop(first_reader);
    let unchanged = DatasetRepository::new(root.path());
    ready(&unchanged).await;
    let ProgressImagePage::Ready { items, .. } = unchanged
        .progress_images(next_after.clone().map(ImageId::from), Some(&revision), 1)
        .unwrap()
    else {
        panic!("ready page expected")
    };
    assert_eq!(items[0].image_id, "2");
    drop(unchanged);
    writer.save_images_index(&index(3)).await.unwrap();
    let reopened = DatasetRepository::new(root.path());
    assert_eq!(ready(&reopened).await.revision, before.revision);
    assert!(matches!(
        reopened.progress_images(next_after.map(ImageId::from), Some(&revision), 1),
        Err(StorageError::StaleInspectionCursor)
    ));
    let ProgressImagePage::Ready { items, .. } = reopened.progress_images(None, None, 1).unwrap()
    else {
        panic!("ready page expected")
    };
    assert_eq!(items[0].image_id, "0");
}

#[tokio::test]
async fn progress_continuation_survives_image_edit_but_expires_on_workflow_change() {
    let root = tempfile::tempdir().unwrap();
    let repo = DatasetRepository::new(root.path());
    let mut metadata = config(2);
    repo.initialize(metadata.clone()).await.unwrap();
    repo.save_images_index(&index(3)).await.unwrap();
    ready(&repo).await;
    let ProgressImagePage::Ready {
        revision,
        items,
        next_after,
    } = repo.progress_images(None, None, 1).unwrap()
    else {
        panic!("ready page expected")
    };
    assert_eq!(items[0].image_id, "0");
    let after = next_after.map(ImageId::from);
    edit(&repo, 1, 0, TaskStatus::Completed).await;
    ready(&repo).await;
    let ProgressImagePage::Ready {
        items, next_after, ..
    } = repo
        .progress_images(after.clone(), Some(&revision), 2)
        .unwrap()
    else {
        panic!("ready continuation expected")
    };
    assert_eq!(
        items
            .iter()
            .map(|row| (row.image_id.as_str(), row.remaining))
            .collect::<Vec<_>>(),
        [("1", Some(1)), ("2", Some(2))]
    );
    assert!(next_after.is_none());
    metadata.tasks[0].enabled = false;
    repo.save_dataset(&metadata).await.unwrap();
    ready(&repo).await;
    assert!(matches!(
        repo.progress_images(after, Some(&revision), 2),
        Err(StorageError::StaleInspectionCursor)
    ));
}

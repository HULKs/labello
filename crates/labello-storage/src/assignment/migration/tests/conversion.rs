use super::*;
use crate::assignment::{ItemClaim, Workspace};
use crate::{changes::ChangeFeed, conversion_jobs::ConversionJobs};
use labello_contract::jobs::{ConvertTask, JobOutcome, JobPhase};
use std::sync::Arc;
use uuid::Uuid;

pub(super) async fn upgrade(f: &Fixture) -> Arc<DatasetRepository> {
    let report = f.repository.upgrade_v4().await.unwrap();
    for (task, images) in &report.ambiguous_images {
        for image in images {
            let slots = report
                .historical_slots
                .get(task)
                .and_then(|m| m.get(image))
                .into_iter()
                .flatten()
                .map(|name| (name.clone(), Some(name.clone())))
                .collect();
            f.repository
                .map_v4(
                    task.clone(),
                    image.clone(),
                    &report.target_revisions[task],
                    slots,
                )
                .await
                .unwrap();
        }
    }
    f.repository.activate_v4().await.unwrap();
    Arc::new(DatasetRepository::new(f.repository.root()))
}

fn input(f: &Fixture, new: bool) -> ConvertTask {
    ConvertTask {
        dataset_id: "ds".into(),
        source_task: f.guide_task_id.to_string(),
        destination_task: if new {
            "pose-converted".into()
        } else {
            f.task_id.to_string()
        },
        copy_workflow: new.then(|| f.task_id.to_string()),
    }
}

#[tokio::test]
async fn conversion_adopts_mixed_dispositions_without_changing_legacy_history() {
    let f = fixture(ReviewWorkflow::Approval, 3).await;
    let lease = claim_annotator(&f).await;
    let repo = &f.repository;
    let before = repo.load_image_state(&f.image_id).await.unwrap();
    let first = repo
        .save_migration_skeleton(
            &f.annotator,
            context(&lease),
            None,
            &expectation(&before, &f.task_id, &f.targets[0]),
            skeleton(0.4),
            "before-cutover",
        )
        .await
        .unwrap();
    let second = repo
        .exclude_migration_target(
            &f.annotator,
            context(&lease),
            None,
            &expectation(&first.image_state, &f.task_id, &f.targets[1]),
            MigrationExclusionReason::ObjectNotPresent,
            None,
            "exclude-before-cutover",
        )
        .await
        .unwrap();
    let before = second.image_state;
    let history = std::fs::read(repo.events_path(&f.image_id)).unwrap();
    let repo = upgrade(&f).await;
    let jobs = ConversionJobs::new(f._temp.path(), ChangeFeed::default());
    let request = input(&f, false);
    let preview = jobs
        .preview(&repo, &request, &"admin".into())
        .await
        .unwrap();
    let counts = &preview.counts;
    assert_eq!(
        (counts.annotated, counts.excluded, counts.pending),
        (1, 1, 1)
    );
    let key = Uuid::new_v4();
    let job = jobs
        .start(
            repo.clone(),
            request.clone(),
            &preview.revision,
            key,
            "admin".into(),
        )
        .await
        .unwrap();
    jobs.shutdown().await;
    let job = jobs.get(job.id.parse().unwrap()).await.unwrap();
    assert_eq!(job.resource.outcome, Some(JobOutcome::Completed));
    let after = repo.load_image_state(&f.image_id).await.unwrap();
    assert_eq!(before.migration_dispositions, after.migration_dispositions);
    assert_eq!(before.migration_target_sets, after.migration_target_sets);
    assert_eq!(before.annotations, after.annotations);
    assert_eq!(after.assignments[0].status, AssignmentStatus::Cancelled);
    let committed = std::fs::read(repo.events_path(&f.image_id)).unwrap();
    assert!(committed.starts_with(&history));
    assert_eq!(
        jobs.start(
            repo.clone(),
            request,
            &preview.revision,
            key,
            "admin".into()
        )
        .await
        .unwrap()
        .phase,
        JobPhase::Finished
    );
    assert_eq!(
        std::fs::read(repo.events_path(&f.image_id)).unwrap(),
        committed
    );
    let mut state = ImageState::new(f.image_id.clone());
    let events = repo.load_events(&f.image_id).await.unwrap();
    for (i, e) in events.iter().enumerate() {
        state.apply_event(e).unwrap();
        assert_eq!(
            state,
            rebuild_state(f.image_id.clone(), &events[..=i]).unwrap()
        );
    }
    let mut invalid_cache = serde_json::to_value(&after).unwrap();
    invalid_cache["schemaVersion"] = 3.into();
    assert!(serde_json::from_value::<ImageState>(invalid_cache).is_err());
    let conversion = events.last().unwrap();
    let mut wrong_version = serde_json::to_value(conversion).unwrap();
    wrong_version["schemaVersion"] = 3.into();
    assert!(serde_json::from_value::<EventLogEntry>(wrong_version).is_err());
    let mut invalid = conversion.clone();
    let EventPayload::ConversionStarted { selection } = &mut invalid.payload else {
        panic!("expected conversion selection");
    };
    selection
        .versions
        .values_mut()
        .next()
        .unwrap()
        .fingerprint
        .clear();
    let mut prefix = rebuild_state(f.image_id.clone(), &events[..events.len() - 1]).unwrap();
    let original = prefix.clone();
    assert!(prefix.apply_event(&invalid).is_err());
    assert_eq!(prefix, original);
    assert_eq!(state, after);
}

#[tokio::test]
async fn conversion_new_destination_can_resolve_a_changed_native_box() {
    let f = fixture(ReviewWorkflow::Approval, 0).await;
    let repo = upgrade(&f).await;
    let mut guide = AnnotationVersion::native(
        "live-box".into(),
        f.guide_task_id.clone(),
        "person".into(),
        AnnotationType::BoundingBox,
        AnnotationGeometry::BoundingBox(BoundingBox {
            x: 0.1,
            y: 0.1,
            width: 0.4,
            height: 0.4,
        }),
        f.annotator.clone(),
        labello_domain::now(),
    );
    let actor = Actor {
        user_id: f.annotator.clone(),
        role: DatasetRole::Annotator,
    };
    repo.append_payload(
        &f.image_id,
        &actor,
        EventPayload::AnnotationVersionCreated {
            annotation: guide.clone(),
            previous_version: None,
            reason: None,
        },
    )
    .await
    .unwrap();
    let mut second = guide.clone();
    second.annotation_id = "second-box".into();
    second.geometry = AnnotationGeometry::BoundingBox(BoundingBox {
        x: 0.6,
        y: 0.6,
        width: 0.2,
        height: 0.2,
    });
    repo.append_payload(
        &f.image_id,
        &actor,
        EventPayload::AnnotationVersionCreated {
            annotation: second,
            previous_version: None,
            reason: None,
        },
    )
    .await
    .unwrap();
    let jobs = ConversionJobs::new(f._temp.path(), ChangeFeed::default());
    let request = input(&f, true);
    let task = TaskId::from(request.destination_task.clone());
    let preview = jobs
        .preview(&repo, &request, &"admin".into())
        .await
        .unwrap();
    let workflows = preview.counts.workflows.as_ref().unwrap();
    assert_eq!(workflows.source.id, request.source_task);
    assert_eq!(workflows.destination.id, request.destination_task);
    assert_eq!(
        workflows.copied.as_ref().map(|w| &w.id),
        request.copy_workflow.as_ref()
    );
    let metadata = repo.load_dataset_config().await.unwrap();
    assert_eq!(
        workflows.source.name,
        metadata.task(&f.guide_task_id).unwrap().name
    );
    assert_eq!(
        workflows.copied.as_ref().unwrap().name,
        metadata.task(&f.task_id).unwrap().name
    );
    let job = jobs
        .start(
            repo.clone(),
            request,
            &preview.revision,
            Uuid::new_v4(),
            "admin".into(),
        )
        .await
        .unwrap();
    jobs.shutdown().await;
    assert_eq!(
        jobs.get(job.id.parse().unwrap())
            .await
            .unwrap()
            .resource
            .outcome,
        Some(JobOutcome::Completed)
    );
    guide.version = 2;
    repo.append_payload(
        &f.image_id,
        &actor,
        EventPayload::AnnotationVersionCreated {
            annotation: guide.clone(),
            previous_version: Some(1),
            reason: None,
        },
    )
    .await
    .unwrap();
    use crate::assignment::{CommandResult, ItemClaim, Workspace, WorkspaceLease};
    use labello_contract::annotation_work::{AnnotationIntent, EditorGeometry, EditorSlot};
    use labello_contract::review_work::DispositionProposal;
    let workspace = Workspace("conversion-tab".into());
    let selection = labello_domain::WorkflowSelection {
        task_id: task.clone(),
        kind: AssignmentKind::Annotation,
        variant: labello_domain::WorkflowVariant::Objects,
    };
    let ItemClaim::Claimed(work) = repo
        .acquire_workspace_item(&f.annotator, &selection, &workspace, false, &[])
        .await
        .unwrap()
    else {
        panic!("expected a pending guide")
    };
    let lease = WorkspaceLease {
        workspace: &workspace,
        generation: work.generation,
    };
    let ItemClaim::Claimed(other) = repo
        .acquire_workspace_item(
            &f.annotator,
            &selection,
            &workspace,
            true,
            std::slice::from_ref(&work.assignment.assignment_id),
        )
        .await
        .unwrap()
    else {
        panic!("expected a second pose lease");
    };
    assert_ne!(
        other.assignment.assignment_id,
        work.assignment.assignment_id
    );
    let work = repo
        .display_workspace_item(&f.annotator, context(&work.assignment), &lease)
        .await
        .unwrap();
    let editor = work.editor.as_ref().unwrap();
    let source = editor.guide.as_ref().unwrap();
    assert_eq!(editor.conversion.as_ref().unwrap().guides.len(), 2);
    assert!(source.requires_reconciliation);
    assert_eq!((source.frozen_version, source.annotation.version), (1, 2));
    let intent = |version| AnnotationIntent::ResolveGuide {
        disposition: DispositionProposal::Skeleton {
            geometry: EditorGeometry::Pose {
                template_revision: editor.template.as_ref().unwrap().revision.clone(),
                slots: vec![EditorSlot::Positioned { x: 0.3, y: 0.4 }],
            },
        },
        reconcile_version: version,
    };
    for stale in [None, Some(1)] {
        assert!(
            repo.annotation_command(
                None,
                &f.annotator,
                context(&work.assignment),
                &lease,
                &work.revision,
                "resolve",
                &intent(stale)
            )
            .await
            .is_err()
        );
    }
    for _ in 0..2 {
        assert!(matches!(
            repo.annotation_command(
                None,
                &f.annotator,
                context(&work.assignment),
                &lease,
                &work.revision,
                "resolve",
                &intent(Some(2))
            )
            .await
            .unwrap(),
            CommandResult::Confirmed(..)
        ));
    }
    let state = repo.load_image_state(&f.image_id).await.unwrap();
    assert!(state.workflow_migration_object_complete(
        &task,
        &source.disposition.object_group_id.clone().into()
    ));
    assert_eq!(
        state.annotations[&AnnotationId::from(source.output_id.clone())].len(),
        1
    );
    assert_eq!(repo.rebuild_image_state(&f.image_id).await.unwrap(), state);
}

#[cfg(unix)]
#[tokio::test]
async fn conversion_crash_worker() {
    let Some(root) = std::env::var_os("LABELLO_TEST_CONVERSION_ROOT") else {
        return;
    };
    let root = std::path::PathBuf::from(root);
    let jobs = ConversionJobs::new(&root, ChangeFeed::default());
    let repo = Arc::new(DatasetRepository::new(root.join("dataset")));
    if let Some(job) = jobs.list().await.unwrap().first() {
        jobs.recover(repo, job.id).await.unwrap();
        jobs.shutdown().await;
    } else {
        let request = ConvertTask {
            dataset_id: "ds".into(),
            source_task: "bounding_box:person".into(),
            destination_task: "converted".into(),
            copy_workflow: Some("skeleton:person".into()),
        };
        let preview = jobs
            .preview(&repo, &request, &"admin".into())
            .await
            .unwrap();
        jobs.start(
            repo,
            request,
            &preview.revision,
            Uuid::new_v4(),
            "admin".into(),
        )
        .await
        .unwrap();
        jobs.shutdown().await;
    }
}

#[cfg(unix)]
#[tokio::test]
async fn conversion_restart_after_each_publication_matches_uninterrupted_bytes() {
    use std::{os::unix::process::ExitStatusExt, path::Path, process::Command};
    fn copy_tree(source: &Path, target: &Path) {
        std::fs::create_dir_all(target).unwrap();
        for entry in std::fs::read_dir(source).unwrap() {
            let entry = entry.unwrap();
            let destination = target.join(entry.file_name());
            if entry.file_type().unwrap().is_dir() {
                copy_tree(&entry.path(), &destination)
            } else {
                std::fs::copy(entry.path(), destination).unwrap();
            }
        }
    }
    fn worker(root: &Path, point: Option<&str>) {
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.arg("tests::conversion::conversion_crash_worker")
            .env("LABELLO_TEST_CONVERSION_ROOT", root);
        if let Some(point) = point {
            cmd.env("LABELLO_TEST_CONVERSION_KILL", point);
        }
        let result = cmd.output().unwrap();
        if point.is_some() {
            assert_eq!(result.status.signal(), Some(9), "{point:?} {result:?}");
        } else {
            assert!(result.status.success(), "{result:?}");
        }
    }
    let f = fixture(ReviewWorkflow::Approval, 2).await;
    upgrade(&f).await;
    let seed = tempfile::tempdir().unwrap();
    copy_tree(f.repository.root(), &seed.path().join("dataset"));
    worker(seed.path(), Some("queued"));
    let source = DatasetRepository::new(seed.path().join("dataset"));
    source
        .append_payload(
            &f.image_id,
            &Actor {
                user_id: f.annotator.clone(),
                role: DatasetRole::Annotator,
            },
            EventPayload::AnnotationDeleted {
                annotation_id: f.targets[0].guide_annotation_id.clone(),
                version: 1,
                reason: None,
            },
        )
        .await
        .unwrap();
    let baseline = tempfile::tempdir().unwrap();
    copy_tree(seed.path(), baseline.path());
    worker(baseline.path(), None);
    let read = |root: &Path| {
        let repo = DatasetRepository::new(root.join("dataset"));
        [
            repo.dataset_path(),
            repo.events_path(&f.image_id),
            repo.state_path(&f.image_id),
        ]
        .map(|path| std::fs::read(path).unwrap())
    };
    let expected = read(baseline.path());
    let state = DatasetRepository::new(baseline.path().join("dataset"))
        .load_image_state(&f.image_id)
        .await
        .unwrap();
    let task = TaskId::from("converted");
    let group = &state.migration_target_sets[&task].targets[0].object_group_id;
    assert_eq!(
        state.migration_dependencies[&task][group].kind,
        MigrationDependencyKind::GuideUnavailable
    );
    assert!(matches!(
        state.migration_dispositions[&task][group].status,
        MigrationDispositionStatus::Pending
    ));
    for point in [
        "destination_staged",
        "scanning",
        "image_written",
        "publishing",
        "destination_enabled",
        "finished",
    ] {
        let candidate = tempfile::tempdir().unwrap();
        copy_tree(seed.path(), candidate.path());
        worker(candidate.path(), Some(point));
        if point == "publishing" {
            let store = ConversionJobs::new(candidate.path(), Default::default());
            let job = store.list().await.unwrap().pop().unwrap();
            let repo = Arc::new(DatasetRepository::new(candidate.path().join("dataset")));
            store.cancel(job.id).await.unwrap();
            let committed = std::fs::read(repo.events_path(&f.image_id)).unwrap();
            let request = ConvertTask {
                dataset_id: "ds".into(),
                source_task: f.guide_task_id.to_string(),
                destination_task: "converted".into(),
                copy_workflow: Some(f.task_id.to_string()),
            };
            let (writer, mut metadata) = repo.config_writer().await.unwrap();
            let original = metadata.clone();
            metadata
                .tasks
                .iter_mut()
                .find(|t| t.task_id == f.guide_task_id)
                .unwrap()
                .name
                .push_str(" renamed");
            writer.commit(&metadata).await.unwrap();
            let preview = store
                .preview(&repo, &request, &"admin".into())
                .await
                .unwrap();
            assert!(
                preview
                    .counts
                    .blockers
                    .contains(&labello_contract::jobs::ConversionBlocker::ConfigurationChanged)
            );
            assert!(matches!(
                store
                    .start(
                        repo.clone(),
                        request.clone(),
                        &preview.revision,
                        Uuid::new_v4(),
                        "admin".into()
                    )
                    .await,
                Err(crate::StorageError::AssignmentConflict(_))
            ));
            assert_eq!(
                store.get(job.id).await.unwrap().resource.outcome,
                Some(JobOutcome::Cancelled)
            );
            assert_eq!(
                std::fs::read(repo.events_path(&f.image_id)).unwrap(),
                committed
            );
            repo.config_writer()
                .await
                .unwrap()
                .0
                .commit(&original)
                .await
                .unwrap();
            let preview = store
                .preview(&repo, &request, &"admin".into())
                .await
                .unwrap();
            store
                .start(
                    repo.clone(),
                    request,
                    &preview.revision,
                    Uuid::new_v4(),
                    "admin".into(),
                )
                .await
                .unwrap();
            store.shutdown().await;
            assert_eq!(
                std::fs::read(repo.events_path(&f.image_id)).unwrap(),
                committed
            );
        }
        worker(candidate.path(), None);
        assert_eq!(read(candidate.path()), expected, "{point}");
        let job = ConversionJobs::new(candidate.path(), Default::default())
            .list()
            .await
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(job.resource.outcome, Some(JobOutcome::Completed));
    }
}

#[tokio::test]
async fn conversion_transfers_only_outstanding_pass_items_to_current_leases() {
    use crate::assignment::{CommandResult, ItemClaim, Workspace, WorkspaceLease};
    use labello_contract::{
        annotation_work::AnnotationIntent,
        review_work::{DispositionProposal, ExclusionCategory},
    };
    let f = fixture(ReviewWorkflow::Approval, 2).await;
    let lease = claim_annotator(&f).await;
    let repo = &f.repository;
    let state = repo.load_image_state(&f.image_id).await.unwrap();
    let saved = repo
        .save_migration_skeleton(
            &f.annotator,
            context(&lease),
            None,
            &expectation(&state, &f.task_id, &f.targets[0]),
            skeleton(0.4),
            "old-skeleton",
        )
        .await
        .unwrap();
    let excluded = repo
        .exclude_migration_target(
            &f.annotator,
            context(&lease),
            None,
            &expectation(&saved.image_state, &f.task_id, &f.targets[1]),
            MigrationExclusionReason::DuplicateSourceObject,
            None,
            "old-exclusion",
        )
        .await
        .unwrap();
    let state = excluded.image_state;
    let started = repo
        .start_migration_pass(
            &f.annotator,
            context(&lease),
            &state.migration_target_sets[&f.task_id].target_set_hash,
            &state.current_migration_state_hash(&f.task_id).unwrap(),
            "correction-pass",
        )
        .await
        .unwrap();
    let pass = started.active_pass.unwrap().pass_id;
    let before = repo
        .keep_migration_target(
            &f.annotator,
            context(&lease),
            &pass,
            &expectation(&started.image_state, &f.task_id, &f.targets[0]),
            "keep-first",
        )
        .await
        .unwrap()
        .image_state;
    let repo = upgrade(&f).await;
    let jobs = ConversionJobs::new(f._temp.path(), Default::default());
    let request = input(&f, false);
    let preview = jobs
        .preview(&repo, &request, &"admin".into())
        .await
        .unwrap();
    jobs.start(
        repo.clone(),
        request,
        &preview.revision,
        Uuid::new_v4(),
        "admin".into(),
    )
    .await
    .unwrap();
    jobs.shutdown().await;
    let adopted = repo.load_image_state(&f.image_id).await.unwrap();
    assert_eq!(adopted.migration_passes, before.migration_passes);
    assert_eq!(
        adopted.migration_dispositions,
        before.migration_dispositions
    );
    let tab = Workspace("converted-pass".into());
    let selection = labello_domain::WorkflowSelection {
        task_id: f.task_id.clone(),
        kind: AssignmentKind::Annotation,
        variant: labello_domain::WorkflowVariant::Objects,
    };
    let ItemClaim::Claimed(item) = repo
        .acquire_workspace_item(&f.annotator, &selection, &tab, false, &[])
        .await
        .unwrap()
    else {
        panic!("expected outstanding pass target")
    };
    let lease = WorkspaceLease {
        workspace: &tab,
        generation: item.generation,
    };
    let work = repo
        .display_workspace_item(&f.annotator, context(&item.assignment), &lease)
        .await
        .unwrap();
    assert_eq!(
        work.editor
            .as_ref()
            .unwrap()
            .guide
            .as_ref()
            .unwrap()
            .disposition
            .object_group_id,
        f.targets[1].object_group_id.to_string()
    );
    let intent = AnnotationIntent::ResolveGuide {
        disposition: DispositionProposal::Exclude {
            reason: ExclusionCategory::ObjectNotPresent,
            note: None,
        },
        reconcile_version: None,
    };
    assert!(matches!(
        repo.annotation_command(
            None,
            &f.annotator,
            context(&work.assignment),
            &lease,
            &work.revision,
            "confirm-exclusion",
            &intent
        )
        .await
        .unwrap(),
        CommandResult::Confirmed(..)
    ));
    let after = repo.load_image_state(&f.image_id).await.unwrap();
    assert!(after.workflow_pending_objects(&f.task_id).is_empty());
    assert_eq!(before.annotations, after.annotations);
    let overview_selection = labello_domain::WorkflowSelection {
        variant: labello_domain::WorkflowVariant::Overview,
        ..selection
    };
    let ItemClaim::Claimed(overview) = repo
        .acquire_workspace_item(&f.annotator, &overview_selection, &tab, false, &[])
        .await
        .unwrap()
    else {
        panic!("expected overview");
    };
    let lease = WorkspaceLease {
        workspace: &tab,
        generation: overview.generation,
    };
    let overview = repo
        .display_workspace_item(&f.annotator, context(&overview.assignment), &lease)
        .await
        .unwrap();
    let guides = &overview
        .editor
        .as_ref()
        .unwrap()
        .conversion
        .as_ref()
        .unwrap()
        .guides;
    let group = &guides.last().unwrap().disposition;
    let revisit = AnnotationIntent::RevisitGuide {
        object_group_id: group.object_group_id.clone(),
        expected_disposition_version: group.version,
    };
    let wrong = Workspace("other-tab".into());
    let wrong_lease = WorkspaceLease {
        workspace: &wrong,
        generation: lease.generation,
    };
    for (actor, binding, revision) in [
        (&f.annotator, &wrong_lease, overview.revision.as_str()),
        (&f.reviewers[0], &lease, overview.revision.as_str()),
        (&f.annotator, &lease, "stale-revision"),
    ] {
        assert!(
            repo.annotation_command(
                None,
                actor,
                context(&overview.assignment),
                binding,
                revision,
                "revisit",
                &revisit
            )
            .await
            .is_err()
        );
    }
    let before_revisit = repo.load_image_state(&f.image_id).await.unwrap();
    for _ in 0..2 {
        assert!(matches!(
            repo.annotation_command(
                None,
                &f.annotator,
                context(&overview.assignment),
                &lease,
                &overview.revision,
                "revisit",
                &revisit
            )
            .await
            .unwrap(),
            CommandResult::Committed(_)
        ));
    }
    let ItemClaim::Claimed(resumed) = repo
        .acquire_workspace_item(&f.annotator, &overview_selection, &tab, false, &[])
        .await
        .unwrap()
    else {
        panic!("reload must resume the displayed conversion Overview");
    };
    assert_eq!(
        resumed.assignment.assignment_id,
        overview.assignment.assignment_id
    );
    assert_eq!(resumed.generation, lease.generation);
    assert!(resumed.writable);
    let selected = repo
        .display_workspace_item(&f.annotator, context(&overview.assignment), &lease)
        .await
        .unwrap();
    assert_eq!(
        selected
            .editor
            .as_ref()
            .unwrap()
            .guide
            .as_ref()
            .unwrap()
            .disposition
            .object_group_id,
        group.object_group_id
    );
    let active = repo.rebuild_image_state(&f.image_id).await.unwrap();
    assert_eq!(
        active.migration_dispositions,
        before_revisit.migration_dispositions
    );
    assert_eq!(active.annotations, before_revisit.annotations);
    for _ in 0..2 {
        assert!(matches!(
            repo.annotation_command(
                None,
                &f.annotator,
                context(&overview.assignment),
                &lease,
                &selected.revision,
                "resolve-revisit",
                &intent
            )
            .await
            .unwrap(),
            CommandResult::Committed(_)
        ));
    }
    let returned = repo
        .display_workspace_item(&f.annotator, context(&overview.assignment), &lease)
        .await
        .unwrap();
    assert!(returned.editor.unwrap().guide.is_none());
    let state = repo.rebuild_image_state(&f.image_id).await.unwrap();
    assert_eq!(
        state.workflow_confirmations,
        before_revisit.workflow_confirmations
    );
    assert_eq!(
        state.migration_cursor(&f.task_id, None).unwrap(),
        MigrationCursor::FullImage
    );
    let snapshot = repo.create_snapshot().await.unwrap();
    let member = snapshot
        .files
        .iter()
        .find(|entry| entry.path.ends_with("/events.jsonl"))
        .unwrap();
    assert_eq!(
        repo.snapshot_file(&snapshot.snapshot_id, &member.path)
            .await
            .unwrap(),
        std::fs::read(repo.events_path(&f.image_id)).unwrap()
    );
}

#[tokio::test]
async fn conversion_start_requires_the_previewed_guides_configuration_and_template() {
    for mutation in ["delete", "edit", "configuration", "template"] {
        let f = fixture(ReviewWorkflow::Approval, 2).await;
        let repo = upgrade(&f).await;
        let jobs = ConversionJobs::new(f._temp.path(), Default::default());
        let request = input(&f, true);
        let admin = UserId::from("admin");
        let preview = jobs.preview(&repo, &request, &admin).await.unwrap();
        assert_eq!(preview.counts.pending, 2);
        match mutation {
            "delete" | "edit" => {
                let id = &f.targets[0].guide_annotation_id;
                let payload = if mutation == "delete" {
                    EventPayload::AnnotationDeleted {
                        annotation_id: id.clone(),
                        version: 1,
                        reason: None,
                    }
                } else {
                    let state = repo.load_image_state(&f.image_id).await.unwrap();
                    let mut guide = state.current_annotation(id).unwrap().clone();
                    guide.version += 1;
                    let AnnotationGeometry::BoundingBox(b) = &mut guide.geometry else {
                        unreachable!()
                    };
                    b.width *= 0.5;
                    guide.revision_source = RevisionSource::Human {
                        action: HumanRevisionKind::Edited,
                    };
                    EventPayload::AnnotationVersionCreated {
                        annotation: guide,
                        previous_version: Some(1),
                        reason: None,
                    }
                };
                repo.append_payload(
                    &f.image_id,
                    &Actor {
                        user_id: admin.clone(),
                        role: DatasetRole::DataAdmin,
                    },
                    payload,
                )
                .await
                .unwrap();
            }
            _ => {
                let (writer, mut metadata) = repo.config_writer().await.unwrap();
                if mutation == "configuration" {
                    metadata
                        .tasks
                        .iter_mut()
                        .find(|t| t.task_id == f.guide_task_id)
                        .unwrap()
                        .name
                        .push_str(" renamed");
                } else {
                    let template = metadata.pose_templates.get_mut(&f.task_id).unwrap();
                    let slot = template.revisions.last().unwrap().layout.keypoints[0]
                        .name
                        .clone();
                    template.presentation.insert(
                        slot,
                        labello_domain::pose::SlotPresentation {
                            label: "changed".into(),
                            description: None,
                            color: None,
                        },
                    );
                }
                writer.commit(&metadata).await.unwrap();
            }
        }
        assert!(
            matches!(
                jobs.start(repo, request, &preview.revision, Uuid::new_v4(), admin)
                    .await,
                Err(crate::StorageError::StaleConversionRevision)
            ),
            "{mutation}"
        );
        assert!(jobs.list().await.unwrap().is_empty());
    }
}

#[tokio::test]
async fn consecutive_conversions_on_one_image_replay_every_prefix() {
    let f = fixture(ReviewWorkflow::Approval, 2).await;
    let repo = upgrade(&f).await;
    let original = repo.load_events(&f.image_id).await.unwrap();
    for destination in ["pose-first", "pose-second"] {
        let jobs = ConversionJobs::new(f._temp.path(), ChangeFeed::default());
        let mut request = input(&f, true);
        request.destination_task = destination.into();
        let preview = jobs
            .preview(&repo, &request, &"admin".into())
            .await
            .unwrap();
        let job = jobs
            .start(
                repo.clone(),
                request,
                &preview.revision,
                Uuid::new_v4(),
                "admin".into(),
            )
            .await
            .unwrap();
        jobs.shutdown().await;
        assert_eq!(
            jobs.get(job.id.parse().unwrap())
                .await
                .unwrap()
                .resource
                .outcome,
            Some(JobOutcome::Completed)
        );
    }
    let events = repo.load_events(&f.image_id).await.unwrap();
    let appended = &events[original.len()..];
    assert!(
        appended
            .iter()
            .all(|event| event.schema_version == labello_domain::POSE_SCHEMA_VERSION)
    );
    assert_eq!(
        appended
            .iter()
            .filter(|event| matches!(event.payload, EventPayload::ConversionStarted { .. }))
            .count(),
        2
    );
    let mut state = ImageState::new(f.image_id.clone());
    for (index, event) in events.iter().enumerate() {
        state.apply_event(event).unwrap();
        let replay = rebuild_state(f.image_id.clone(), &events[..=index]).unwrap();
        assert_eq!(state, replay);
        assert_eq!(
            blake3::hash(&serde_json::to_vec(&state).unwrap()),
            blake3::hash(&serde_json::to_vec(&replay).unwrap())
        );
    }
    assert_eq!(state, repo.load_image_state(&f.image_id).await.unwrap());
}

#[tokio::test]
async fn cutover_checks_review_for_submitted_pass_with_a_lingering_annotation_lease() {
    let f = submitted_review_fixture(false).await;
    let repo = &f.repository;
    let state = repo.load_image_state(&f.image_id).await.unwrap();
    // Legacy logs can retain a whole-image annotation lease after submission.
    let mut assignment = state
        .assignments
        .iter()
        .find(|a| a.task_id == f.task_id)
        .unwrap()
        .clone();
    assignment.assignment_id = "legacy-held".into();
    assignment.status = AssignmentStatus::Active;
    repo.append_payload(
        &f.image_id,
        &Actor {
            user_id: f.annotator.clone(),
            role: DatasetRole::Annotator,
        },
        EventPayload::AssignmentUpdated { assignment },
    )
    .await
    .unwrap();

    let cold = upgrade(&f).await;
    let migrated = cold.load_image_state(&f.image_id).await.unwrap();
    assert_eq!(
        migrated.migration_confirmations,
        state.migration_confirmations
    );
    assert!(!migrated.assignment_eligible(&f.task_id));
    let mut config: labello_domain::DatasetConfig = crate::fstoml::read_toml(&cold.dataset_path())
        .await
        .unwrap();
    config
        .role_assignments
        .retain(|a| !a.has_role(&DatasetRole::Reviewer));
    assert!(crate::assignment::verify_cutover_queue(&migrated, &config).is_err());

    let selection = labello_domain::WorkflowSelection {
        task_id: f.task_id.clone(),
        kind: AssignmentKind::Review,
        variant: labello_domain::WorkflowVariant::Objects,
    };
    let ItemClaim::Claimed(item) = cold
        .acquire_workspace_item(
            &f.reviewers[0],
            &selection,
            &Workspace("review".into()),
            false,
            &[],
        )
        .await
        .unwrap()
    else {
        panic!("missing migrated review")
    };
    assert_eq!(
        item.item,
        labello_domain::WorkflowItem::Object {
            object: labello_domain::WorkflowObject::Annotation {
                annotation_id: state
                    .active_annotations()
                    .find(|a| a.task_id == f.task_id)
                    .unwrap()
                    .annotation_id
                    .clone(),
            }
        }
    );
}

#[tokio::test]
async fn cutover_transfers_only_unvisited_objects_of_partial_migration_pass() {
    for version in [2, 3] {
        let mut f = fixture(ReviewWorkflow::Approval, 2).await;
        let lease = claim_annotator(&f).await;
        let repo = &f.repository;
        let mut state = repo.load_image_state(&f.image_id).await.unwrap();
        state = repo
            .save_migration_skeleton(
                &f.annotator,
                context(&lease),
                None,
                &expectation(&state, &f.task_id, &f.targets[0]),
                skeleton(0.4),
                "save",
            )
            .await
            .unwrap()
            .image_state;
        state = repo
            .exclude_migration_target(
                &f.annotator,
                context(&lease),
                None,
                &expectation(&state, &f.task_id, &f.targets[1]),
                MigrationExclusionReason::Other,
                Some("hidden".into()),
                "exclude",
            )
            .await
            .unwrap()
            .image_state;
        let pass = repo
            .start_migration_pass(
                &f.annotator,
                context(&lease),
                &state.migration_target_sets[&f.task_id].target_set_hash,
                &state.current_migration_state_hash(&f.task_id).unwrap(),
                "pass",
            )
            .await
            .unwrap();
        let before = repo
            .keep_migration_target(
                &f.annotator,
                context(&lease),
                &pass.active_pass.unwrap().pass_id,
                &expectation(&pass.image_state, &f.task_id, &f.targets[0]),
                "keep",
            )
            .await
            .unwrap()
            .image_state;
        if version == 2 {
            let mut config: labello_domain::DatasetConfig =
                crate::fstoml::read_toml(&repo.dataset_path())
                    .await
                    .unwrap();
            config.schema_version = 2;
            crate::fstoml::write_toml_atomic(&repo.dataset_path(), &config)
                .await
                .unwrap();
            let mut index: ImagesIndex = crate::fsjson::read_json(&repo.images_index_path())
                .await
                .unwrap();
            index.schema_version = 2;
            crate::fsjson::write_json_atomic(&repo.images_index_path(), &index)
                .await
                .unwrap();
        }
        f.repository = DatasetRepository::new(f.repository.root());
        let cold = upgrade(&f).await;
        let state = cold.load_image_state(&f.image_id).await.unwrap();
        assert_eq!(state.migration_dispositions, before.migration_dispositions);
        assert_eq!(state.annotations, before.annotations);
        assert_eq!(
            state.workflow_pending_objects(&f.task_id),
            vec![labello_domain::WorkflowObject::Migration {
                object_group_id: f.targets[1].object_group_id.clone(),
            }]
        );
        let selection = labello_domain::WorkflowSelection {
            task_id: f.task_id.clone(),
            kind: AssignmentKind::Annotation,
            variant: labello_domain::WorkflowVariant::Objects,
        };
        let ItemClaim::Claimed(item) = cold
            .acquire_workspace_item(
                &f.annotator,
                &selection,
                &Workspace("objects".into()),
                false,
                &[],
            )
            .await
            .unwrap()
        else {
            panic!("missing migrated object")
        };
        assert_eq!(
            item.item,
            labello_domain::WorkflowItem::Object {
                object: labello_domain::WorkflowObject::Migration {
                    object_group_id: f.targets[1].object_group_id.clone()
                }
            }
        );
    }
}

#[tokio::test]
async fn conversion_projects_reviewed_companion_separately_from_canonical_guides() {
    let f = fixture(ReviewWorkflow::Approval, 0).await;
    let assignment = claim_annotator(&f).await;
    let added = f
        .repository
        .add_migration_skeleton(
            &f.annotator,
            context(&assignment),
            None,
            skeleton(1.0 + f32::EPSILON),
            "discovered",
        )
        .await
        .unwrap();
    let pose = added.annotation_id.unwrap();
    let link = &added.image_state.migration_companions[&pose];
    f.repository
        .append_payload(
            &f.image_id,
            &Actor {
                user_id: f.reviewers[0].clone(),
                role: DatasetRole::Reviewer,
            },
            EventPayload::ReviewRecorded {
                review: labello_domain::ReviewRecord {
                    review_id: "companion-review".into(),
                    reviewer_user_id: f.reviewers[0].clone(),
                    timestamp: labello_domain::now(),
                    decision: labello_domain::ReviewDecision::Approved,
                    comment: None,
                    target: labello_domain::ReviewTarget::AnnotationVersion {
                        annotation_id: link.box_annotation_id.clone(),
                        version: link.box_version,
                    },
                },
            },
        )
        .await
        .unwrap();
    let repo = upgrade(&f).await;
    let jobs = ConversionJobs::new(f._temp.path(), ChangeFeed::default());
    let request = input(&f, false);
    let preview = jobs
        .preview(&repo, &request, &"admin".into())
        .await
        .unwrap();
    jobs.start(
        repo.clone(),
        request,
        &preview.revision,
        Uuid::new_v4(),
        "admin".into(),
    )
    .await
    .unwrap();
    jobs.shutdown().await;
    let selection = labello_domain::WorkflowSelection {
        task_id: f.task_id.clone(),
        kind: AssignmentKind::Annotation,
        variant: labello_domain::WorkflowVariant::Overview,
    };
    let ItemClaim::Claimed(work) = repo
        .acquire_workspace_item(
            &f.annotator,
            &selection,
            &Workspace("discovery-view".into()),
            false,
            &[],
        )
        .await
        .unwrap()
    else {
        panic!("expected overview")
    };
    let conversion = work.editor.unwrap().conversion.unwrap();
    assert!(conversion.guides.is_empty());
    assert_eq!(conversion.discoveries.len(), 1);
    let discovery = &conversion.discoveries[0];
    assert_eq!(discovery.annotation_id, pose.as_str());
    assert!(matches!(
        discovery.companion,
        labello_contract::annotation_work::CompanionStatus::Independent
    ));
    assert_eq!(conversion.companion_reviews.len(), 1);
    assert_eq!(
        conversion.companion_reviews[0].annotation_id,
        link.box_annotation_id.as_str()
    );
    assert_eq!(conversion.companion_reviews[0].version, link.box_version);
    use crate::assignment::{CommandResult, WorkspaceLease};
    use labello_contract::annotation_work::AnnotationIntent;
    let tab = Workspace("discovery-view".into());
    let lease = WorkspaceLease {
        workspace: &tab,
        generation: work.generation,
    };
    let work = repo
        .display_workspace_item(&f.annotator, context(&work.assignment), &lease)
        .await
        .unwrap();
    let command = |version| AnnotationIntent::ReconcileCompanion {
        annotation_id: pose.to_string(),
        expected_skeleton_version: discovery.version,
        expected_box_version: version,
    };
    let stale_revision = work.revision.clone();
    let mut human = repo
        .load_image_state(&f.image_id)
        .await
        .unwrap()
        .current_annotation(&link.box_annotation_id)
        .unwrap()
        .clone();
    human.version += 1;
    human.revision_source = RevisionSource::Human {
        action: HumanRevisionKind::Edited,
    };
    repo.append_payload(
        &f.image_id,
        &Actor {
            user_id: f.annotator.clone(),
            role: DatasetRole::Annotator,
        },
        EventPayload::AnnotationVersionCreated {
            annotation: human.clone(),
            previous_version: Some(link.box_version),
            reason: None,
        },
    )
    .await
    .unwrap();
    let work = repo
        .display_workspace_item(&f.annotator, context(&work.assignment), &lease)
        .await
        .unwrap();
    for (revision, expected) in [
        (stale_revision.as_str(), Some(link.box_version)),
        (&work.revision, Some(link.box_version)),
        (&work.revision, None),
    ] {
        assert!(
            repo.annotation_command(
                None,
                &f.annotator,
                context(&work.assignment),
                &lease,
                revision,
                "reconcile",
                &command(expected)
            )
            .await
            .is_err()
        );
    }
    for _ in 0..2 {
        assert!(matches!(
            repo.annotation_command(
                None,
                &f.annotator,
                context(&work.assignment),
                &lease,
                &work.revision,
                "reconcile",
                &command(Some(human.version))
            )
            .await
            .unwrap(),
            CommandResult::Committed(_)
        ));
    }
    let state = repo.rebuild_image_state(&f.image_id).await.unwrap();
    assert!(state.migration_companion_is_derived(&pose));
    let versions = &state.annotations[&link.box_annotation_id];
    assert!(versions.contains(&human));
    assert_eq!(versions.last().unwrap().version, human.version + 1);
    let selection = labello_domain::WorkflowSelection {
        task_id: f.guide_task_id.clone(),
        variant: labello_domain::WorkflowVariant::Objects,
        kind: AssignmentKind::Annotation,
    };
    let ItemClaim::Claimed(box_item) = repo
        .acquire_workspace_item(&f.annotator, &selection, &tab, false, &[])
        .await
        .unwrap()
    else {
        panic!("expected companion box")
    };
    let lease = WorkspaceLease {
        workspace: &tab,
        generation: box_item.generation,
    };
    let box_item = repo
        .display_workspace_item(&f.annotator, context(&box_item.assignment), &lease)
        .await
        .unwrap();
    let editor = box_item.editor.unwrap();
    assert_eq!(
        editor.annotations[0].annotation_id,
        link.box_annotation_id.as_str()
    );
    let guide = &editor.companion_guides[0];
    assert_eq!(guide.box_annotation_id, editor.annotations[0].annotation_id);
    assert_eq!(guide.box_version, human.version + 1);
    assert_eq!(guide.skeleton_annotation_id, pose.as_str());
    assert_eq!(guide.skeleton_version, link.skeleton_version);
    assert_eq!(guide.keypoints[0].name, "nose");
    let stored_point = state.annotations[&pose]
        .last()
        .unwrap()
        .geometry
        .as_skeleton()
        .unwrap()
        .keypoints[0]
        .point
        .unwrap();
    assert_eq!(stored_point.x, 1.0 + f32::EPSILON);
    assert!(
        matches!(guide.keypoints[0].slot, labello_contract::annotation_work::EditorSlot::Positioned{x,..} if x == 1.0)
    );
    let mut again = versions.last().unwrap().clone();
    again.version += 1;
    again.revision_source = RevisionSource::Human {
        action: HumanRevisionKind::Edited,
    };
    repo.append_payload(
        &f.image_id,
        &Actor {
            user_id: f.annotator.clone(),
            role: DatasetRole::Annotator,
        },
        EventPayload::AnnotationVersionCreated {
            annotation: again,
            previous_version: Some(guide.box_version),
            reason: None,
        },
    )
    .await
    .unwrap();
    let refreshed = repo
        .display_workspace_item(&f.annotator, context(&box_item.assignment), &lease)
        .await
        .unwrap();
    assert!(refreshed.editor.unwrap().companion_guides.is_empty());
}

#[tokio::test]
async fn conversion_review_overview_can_pose_an_excluded_guide() {
    use crate::assignment::WorkspaceLease;
    use labello_contract::annotation_work::{AnnotationIntent, EditorGeometry, EditorSlot};
    use labello_contract::review_work::{DispositionProposal, ReviewChange};
    use labello_domain::{WorkflowSelection, WorkflowVariant};
    let f = excluded_review_fixture().await;
    let repo = upgrade(&f).await;
    let jobs = ConversionJobs::new(f._temp.path(), ChangeFeed::default());
    let request = input(&f, false);
    let preview = jobs
        .preview(&repo, &request, &"admin".into())
        .await
        .unwrap();
    jobs.start(
        repo.clone(),
        request,
        &preview.revision,
        Uuid::new_v4(),
        "admin".into(),
    )
    .await
    .unwrap();
    jobs.shutdown().await;
    let user = &f.reviewers[0];
    let mut selection = WorkflowSelection {
        task_id: f.task_id.clone(),
        kind: AssignmentKind::Review,
        variant: WorkflowVariant::Objects,
    };
    let object = repo
        .claim_workflow_item(user, &selection, &[])
        .await
        .unwrap()
        .unwrap();
    let state = repo
        .display_workflow_item(user, context(&object))
        .await
        .unwrap();
    let decision = ReviewRecord {
        review_id: labello_domain::ReviewId::generate(),
        target: state.workflow_assignments[&object.assignment_id]
            .review_target
            .clone()
            .unwrap(),
        reviewer_user_id: user.clone(),
        decision: ReviewDecision::Approved,
        timestamp: labello_domain::now(),
        comment: None,
    };
    repo.confirm_workflow_review(user, context(&object), decision)
        .await
        .unwrap();
    selection.variant = WorkflowVariant::Overview;
    let user = &f.reviewers[1];
    let tab = Workspace("review-overview".into());
    let ItemClaim::Claimed(overview) = repo
        .acquire_workspace_item(user, &selection, &tab, false, &[])
        .await
        .unwrap()
    else {
        panic!("expected review Overview")
    };
    let lease = WorkspaceLease {
        workspace: &tab,
        generation: overview.generation,
    };
    let visit = repo
        .display_workspace_item(user, context(&overview.assignment), &lease)
        .await
        .unwrap();
    let editor = visit.editor.unwrap();
    let conversion = editor.conversion.unwrap();
    let [guide] = conversion.guides.as_slice() else {
        panic!("one canonical guide")
    };
    assert!(matches!(
        guide.disposition.status,
        labello_contract::review_work::DispositionState::Excluded { .. }
    ));
    assert_eq!(
        guide.annotation.annotation_id,
        f.targets[0].guide_annotation_id.as_str()
    );
    assert_eq!(
        guide.output_id,
        f.targets[0].reserved_skeleton_annotation_id.as_str()
    );
    assert!(!guide.deleted && !guide.requires_reconciliation);
    let replacement = DispositionProposal::Skeleton {
        geometry: EditorGeometry::Pose {
            template_revision: editor.template.unwrap().revision,
            slots: vec![EditorSlot::Positioned { x: 0.5, y: 0.5 }],
        },
    };
    repo.annotation_command(
        None,
        user,
        context(&overview.assignment),
        &lease,
        &visit.revision,
        "pose-exclusion",
        &AnnotationIntent::SubmitCorrection {
            changes: vec![ReviewChange::Disposition {
                object_group_id: guide.disposition.object_group_id.clone(),
                expected_version: guide.disposition.version,
                replacement,
            }],
            comment: None,
        },
    )
    .await
    .unwrap();
    let after = repo.load_image_state(&f.image_id).await.unwrap();
    assert_eq!(
        after
            .current_annotation(&guide.output_id.clone().into())
            .unwrap()
            .geometry,
        AnnotationGeometry::Skeleton(skeleton(0.5))
    );
    assert_eq!(repo.rebuild_image_state(&f.image_id).await.unwrap(), after);
}

#[tokio::test]
async fn discoveries_commit_and_retry_without_submitting_the_overview() {
    use crate::assignment::{CommandResult, ItemClaim, Workspace, WorkspaceLease};
    use labello_contract::annotation_work::{AnnotationIntent, EditorGeometry, EditorSlot};
    let f = fixture(ReviewWorkflow::Approval, 0).await;
    let repo = upgrade(&f).await;
    let jobs = ConversionJobs::new(f._temp.path(), Default::default());
    let request = input(&f, false);
    let preview = jobs
        .preview(&repo, &request, &"admin".into())
        .await
        .unwrap();
    jobs.start(
        repo.clone(),
        request,
        &preview.revision,
        Uuid::new_v4(),
        "admin".into(),
    )
    .await
    .unwrap();
    jobs.shutdown().await;
    let tab = Workspace("discoveries".into());
    let selection = labello_domain::WorkflowSelection {
        task_id: f.task_id.clone(),
        kind: AssignmentKind::Annotation,
        variant: labello_domain::WorkflowVariant::Overview,
    };
    let ItemClaim::Claimed(overview) = repo
        .acquire_workspace_item(&f.annotator, &selection, &tab, false, &[])
        .await
        .unwrap()
    else {
        panic!("expected Overview")
    };
    let lease = WorkspaceLease {
        workspace: &tab,
        generation: overview.generation,
    };
    let assignment = overview.assignment;
    let display = async || {
        repo.display_workspace_item(&f.annotator, context(&assignment), &lease)
            .await
            .unwrap()
    };
    let command = async |revision: &str, operation: &str, intent: &AnnotationIntent| {
        repo.annotation_command(
            None,
            &f.annotator,
            context(&assignment),
            &lease,
            revision,
            operation,
            intent,
        )
        .await
    };
    let shown = display().await;
    let pin = shown
        .editor
        .as_ref()
        .unwrap()
        .template
        .as_ref()
        .unwrap()
        .revision
        .clone();
    let pose = |x| EditorGeometry::Pose {
        template_revision: pin.clone(),
        slots: vec![EditorSlot::Positioned { x, y: 0.4 }],
    };
    let initial = AnnotationIntent::CreateDiscovery {
        geometry: pose(0.35),
    };
    let CommandResult::DiscoveryChanged(receipt, id) =
        command(&shown.revision, "first", &initial).await.unwrap()
    else {
        panic!("missing discovery receipt")
    };
    let after_first = repo.rebuild_image_state(&f.image_id).await.unwrap();
    assert_eq!(after_first.current_annotation(&id).unwrap().version, 1);
    assert_eq!(after_first.migration_companion_box(&id).unwrap().version, 1);
    assert!(
        matches!(DatasetRepository::new(repo.root()).annotation_command(None, &f.annotator, context(&assignment), &lease, &shown.revision,"first",&initial).await.unwrap(),CommandResult::DiscoveryChanged(replayed, created) if replayed == receipt && created == id)
    );
    // A second queued click fails independently. The first discovery remains
    // durable and the original operation cannot be reused for another geometry.
    let next = AnnotationIntent::CreateDiscovery {
        geometry: pose(0.7),
    };
    assert!(command(&shown.revision, "next", &next).await.is_err());
    assert!(command(&shown.revision, "first", &next).await.is_err());
    assert_eq!(
        after_first,
        repo.rebuild_image_state(&f.image_id).await.unwrap()
    );
    let shown = display().await;
    let CommandResult::DiscoveryChanged(_, second) =
        command(&shown.revision, "next", &next).await.unwrap()
    else {
        panic!("missing second discovery")
    };
    assert_ne!(id, second);
    let shown = display().await;
    let edit = |version| AnnotationIntent::EditDiscovery {
        annotation_id: id.to_string(),
        expected_version: version,
        geometry: pose(0.5),
    };
    assert!(command(&shown.revision, "edit", &edit(2)).await.is_err());
    for _ in 0..2 {
        assert!(
            matches!(command(&shown.revision,"edit",&edit(1)).await.unwrap(),CommandResult::DiscoveryChanged(_,edited) if edited == id)
        );
    }
    let edited = repo.rebuild_image_state(&f.image_id).await.unwrap();
    assert_eq!(edited.current_annotation(&id).unwrap().version, 2);
    assert_eq!(edited.migration_companion_box(&id).unwrap().version, 2);
    let shown = display().await;
    let delete = |version| AnnotationIntent::RemoveDiscovery {
        annotation_id: id.to_string(),
        expected_version: version,
    };
    assert!(
        command(&shown.revision, "delete", &delete(1))
            .await
            .is_err()
    );
    for _ in 0..2 {
        assert!(
            matches!(command(&shown.revision,"delete",&delete(2)).await.unwrap(),CommandResult::DiscoveryChanged(_,removed) if removed == id)
        );
    }
    let final_state = repo.rebuild_image_state(&f.image_id).await.unwrap();
    assert!(final_state.current_annotation(&id).unwrap().deleted);
    assert!(
        final_state
            .current_annotation(&edited.migration_companion_box(&id).unwrap().annotation_id)
            .unwrap()
            .deleted
    );
    assert!(!final_state.current_annotation(&second).unwrap().deleted);
    assert!(!final_state.migration_confirmations.contains_key(&f.task_id));
    assert!(
        !final_state
            .workflow_confirmations
            .contains_key(&assignment.assignment_id)
    );
    assert!(final_state.assignments.iter().any(
        |a| a.assignment_id == assignment.assignment_id && a.status == AssignmentStatus::Active
    ));
}

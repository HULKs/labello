mod selection;
use super::*;
use crate::assignment::AssignmentContext;

fn context(assignment: &Assignment) -> AssignmentContext<'_> {
    AssignmentContext {
        assignment_id: &assignment.assignment_id,
        image_id: &assignment.image_id,
        task_id: &assignment.task_id,
        kind: assignment.kind.clone(),
    }
}

async fn queue_fixture(runner: Runner) -> Fixture {
    let fixture = Fixture::new(runner).await;
    let mut metadata = fixture.repo.load_dataset_config().await.unwrap();
    metadata.tasks[1].enabled = false;
    metadata.role_assignments.push(DatasetRoleAssignment {
        user_id: "admin".into(),
        roles: [DatasetRole::DataAdmin].into(),
        dataset_id: fixture.dataset.clone(),
        assigned_at: now(),
        assigned_by: None,
    });
    metadata.role_assignments.push(DatasetRoleAssignment {
        user_id: UserId::from("worker"),
        roles: [DatasetRole::Annotator].into(),
        dataset_id: fixture.dataset.clone(),
        assigned_at: now(),
        assigned_by: Some(UserId::from("admin")),
    });
    fixture.repo.save_dataset(&metadata).await.unwrap();
    fixture
}

#[tokio::test]
async fn managed_preparation_continues_across_bounded_runs() {
    let mut f = queue_fixture(Runner::default()).await;
    f.service = PrelabelService::new(
        f.temp.path(),
        &f.temp.path().join("models"),
        PrelabelLimits {
            max_work_items: 1,
            ..Default::default()
        },
        Arc::new(f.runner.clone()),
    )
    .await
    .unwrap();
    for expected in 1..=3 {
        f.service
            .synchronize_workflows(&f.dataset, f.repo.clone(), true)
            .await
            .unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                let state = f.service.admin_state(&f.dataset).await.unwrap();
                if state
                    .runs
                    .iter()
                    .all(|run| run.phase == PrelabelRunPhase::Completed)
                {
                    assert_eq!(state.runs.len(), expected);
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
    }
    assert_eq!(f.runner.calls.load(Ordering::SeqCst), 3);
    for image in ["fresh", "active", "correction"] {
        let state = f.repo.load_image_state(&image.into()).await.unwrap();
        assert_eq!(
            state.workflow_preparations[&"boxes".into()].status,
            WorkflowPreparationStatus::Ready
        );
    }
}

#[tokio::test]
async fn cancelled_managed_work_waits_for_admin_retry() {
    let pause = Arc::new(tokio::sync::Notify::new());
    let f = queue_fixture(Runner {
        pause: Some(pause),
        ..Default::default()
    })
    .await;
    f.service
        .synchronize_workflows(&f.dataset, f.repo.clone(), true)
        .await
        .unwrap();
    f.runner.started.notified().await;
    let run_id = f.service.admin_state(&f.dataset).await.unwrap().runs[0]
        .run_id
        .clone();
    f.command(PrelabelAdminCommand::Cancel { run_id }).await;
    f.service
        .synchronize_workflows(&f.dataset, f.repo.clone(), true)
        .await
        .unwrap();
    let admin = f.service.admin_state(&f.dataset).await.unwrap();
    assert_eq!(admin.runs.len(), 1);
    assert_eq!(admin.runs[0].phase, PrelabelRunPhase::Cancelled);
    for image in ["fresh", "active", "correction"] {
        let state = f.repo.load_image_state(&image.into()).await.unwrap();
        assert_eq!(
            state.workflow_preparations[&"boxes".into()].status,
            WorkflowPreparationStatus::Failed
        );
    }
    f.service.shutdown().await;
}

#[tokio::test]
async fn managed_predictions_refresh_unseen_claims_and_preserve_seen_partial_sources() {
    let f = queue_fixture(Runner::default()).await;
    f.service
        .synchronize_workflows(&f.dataset, f.repo.clone(), true)
        .await
        .unwrap();
    assert_eq!(f.finish().await.runs[0].generated, 3);
    let user = UserId::from("worker");
    let selection = WorkflowSelection {
        task_id: TaskId::from("boxes"),
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Objects,
    };
    let first = f
        .repo
        .claim_workflow_item(&user, &selection, &[])
        .await
        .unwrap()
        .unwrap();
    let state = f
        .repo
        .display_workflow_item(&user, context(&first))
        .await
        .unwrap();
    let source = state.workflow_preparations[&selection.task_id].prelabels[0].clone();
    let excluded = WorkflowItemRef {
        image_id: first.image_id.clone(),
        item: state.workflow_assignments[&first.assignment_id]
            .item
            .clone(),
    };
    f.repo
        .save_workflow_draft(&user, context(&first), source.geometry.clone(), 0)
        .await
        .unwrap();
    let unseen = f
        .repo
        .claim_workflow_item(&user, &selection, &[excluded])
        .await
        .unwrap()
        .unwrap();
    let old_unseen = f
        .repo
        .load_image_state(&unseen.image_id)
        .await
        .unwrap()
        .workflow_preparations[&selection.task_id]
        .prelabels[0]
        .clone();
    let mut metadata = f.repo.load_dataset_config().await.unwrap();
    metadata.prelabel_configs[0].model.version = Some("2".into());
    f.repo.save_dataset(&metadata).await.unwrap();
    f.service
        .synchronize_workflows(&f.dataset, f.repo.clone(), true)
        .await
        .unwrap();
    f.finish().await;
    let seen = f.repo.load_image_state(&first.image_id).await.unwrap();
    assert_eq!(
        seen.workflow_preparations[&selection.task_id].prelabels,
        vec![source.clone()]
    );
    assert_eq!(
        seen.assignments
            .iter()
            .find(|a| a.assignment_id == first.assignment_id)
            .unwrap()
            .status,
        AssignmentStatus::Active
    );
    let refreshed = f.repo.load_image_state(&unseen.image_id).await.unwrap();
    assert_eq!(
        refreshed
            .assignments
            .iter()
            .find(|a| a.assignment_id == unseen.assignment_id)
            .unwrap()
            .status,
        AssignmentStatus::Cancelled
    );
    assert_ne!(
        refreshed.workflow_preparations[&selection.task_id].prelabels[0].suggestion_id,
        old_unseen.suggestion_id
    );
    assert!(
        f.repo
            .display_workflow_item(&user, context(&unseen))
            .await
            .is_err()
    );
    let guard = f
        .service
        .authorize_acceptance(
            &f.dataset,
            &f.repo,
            &first.image_id,
            &BTreeMap::from([(
                AnnotationId::from("accepted"),
                source.evidence.clone().unwrap(),
            )]),
        )
        .await
        .unwrap();
    drop(guard);
    metadata.prelabel_configs[0].available_to_annotators = false;
    f.repo.save_dataset(&metadata).await.unwrap();
    f.service
        .synchronize_workflows(&f.dataset, f.repo.clone(), true)
        .await
        .unwrap();
    let seen = f.repo.load_image_state(&first.image_id).await.unwrap();
    assert_eq!(
        seen.workflow_preparations[&selection.task_id].prelabels,
        vec![source]
    );
    let unseen = f.repo.load_image_state(&unseen.image_id).await.unwrap();
    assert!(
        unseen.workflow_preparations[&selection.task_id]
            .objects
            .is_empty()
    );
    assert!(
        seen.workflow_object_draft(
            &selection.task_id,
            &seen.workflow_assignments[&first.assignment_id].item
        )
        .is_some()
    );
    assert_eq!(
        f.repo.rebuild_image_state(&first.image_id).await.unwrap(),
        seen
    );
}

#[tokio::test]
async fn managed_pose_predictions_execute_on_the_server_and_split_skeleton_objects() {
    let f = queue_fixture(Runner {
        keypoints: 1,
        ..Default::default()
    })
    .await;
    let mut metadata = f.repo.load_dataset_config().await.unwrap();
    metadata.tasks[0].annotation_type = AnnotationType::Skeleton;
    metadata.tasks[0].skeleton = Some(SkeletonSpec {
        keypoints: vec![KeypointSpec {
            name: "nose".into(),
            required: true,
        }],
        edges: vec![],
        allow_hidden: false,
        allow_absent: false,
    });
    metadata.prelabel_configs[0]
        .yolo
        .as_mut()
        .unwrap()
        .keypoints = vec!["nose".into()];
    f.repo.save_dataset(&metadata).await.unwrap();
    f.service
        .synchronize_workflows(&f.dataset, f.repo.clone(), true)
        .await
        .unwrap();
    assert_eq!(f.finish().await.runs[0].generated, 3);
    let selection = labello_contract::predictions::PredictionSelection {
        workflow_ids: ["boxes".to_owned()].into(),
    };
    let dry_run = f
        .service
        .prediction_dry_run(&f.dataset, &f.repo, &selection)
        .await
        .unwrap();
    assert_eq!(dry_run.workflows[0].reusable, 3);
    let job = f
        .service
        .generate_predictions(
            &f.dataset,
            f.repo.clone(),
            "admin".into(),
            labello_contract::predictions::GeneratePredictions {
                selection,
                revision: dry_run.revision,
            },
        )
        .await
        .unwrap();
    assert_eq!(job.progress.total, Some(3));
    assert_eq!(f.finish().await.runs[0].generated, 3);
    assert_eq!(f.runner.calls.load(Ordering::SeqCst), 3);
    let item = f
        .repo
        .claim_workflow_item(
            &UserId::from("worker"),
            &WorkflowSelection {
                task_id: TaskId::from("boxes"),
                kind: AssignmentKind::Annotation,
                variant: WorkflowVariant::Objects,
            },
            &[],
        )
        .await
        .unwrap()
        .unwrap();
    let state = f.repo.load_image_state(&item.image_id).await.unwrap();
    let source = &state.workflow_preparations[&TaskId::from("boxes")].prelabels[0];
    assert!(matches!(source.geometry, AnnotationGeometry::Skeleton(_)));
    assert_eq!(
        source.evidence.as_ref().unwrap().provenance.execution,
        PrelabelExecutionKind::ServerCpu
    );
    assert!(
        f.runner
            .owners
            .lock()
            .unwrap()
            .iter()
            .all(|owner| matches!(owner, InferenceOwner::Batch { .. }))
    );
}

#[tokio::test]
async fn late_model_results_cannot_interrupt_a_displayed_overview() {
    let pause = Arc::new(tokio::sync::Notify::new());
    let f = queue_fixture(Runner {
        pause: Some(pause.clone()),
        ..Default::default()
    })
    .await;
    f.service
        .synchronize_workflows(&f.dataset, f.repo.clone(), true)
        .await
        .unwrap();
    f.runner.started.notified().await;
    let mut metadata = f.repo.load_dataset_config().await.unwrap();
    metadata.tasks[0].prelabel_config_ids.clear();
    f.repo.save_dataset(&metadata).await.unwrap();
    f.service
        .synchronize_workflows(&f.dataset, f.repo.clone(), true)
        .await
        .unwrap();
    let selection = WorkflowSelection {
        task_id: TaskId::from("boxes"),
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    let item = f
        .repo
        .claim_workflow_item(&UserId::from("worker"), &selection, &[])
        .await
        .unwrap()
        .unwrap();
    let before = f
        .repo
        .display_workflow_item(&UserId::from("worker"), context(&item))
        .await
        .unwrap();
    pause.notify_waiters();
    assert_eq!(f.finish().await.runs[0].skipped, 3);
    assert_eq!(
        f.repo.load_image_state(&item.image_id).await.unwrap(),
        before
    );
    metadata.tasks[0].prelabel_config_ids = vec![PrelabelConfigId::from("model")];
    f.repo.save_dataset(&metadata).await.unwrap();
    let sample = crate::progress::tests::ready(&f.repo).await;
    let distance = f
        .repo
        .candidate_distance(&item.image_id, &item.task_id)
        .unwrap();
    assert_eq!(distance.remaining, 1);
    assert_eq!(distance.pair, crate::progress::Pair::Label);
    assert_eq!(
        sample.last_blockers[item.task_id.as_str()].needs_labeling,
        1
    );
    f.service
        .synchronize_workflows(&f.dataset, f.repo.clone(), true)
        .await
        .unwrap();
    assert_eq!(
        f.repo.load_image_state(&item.image_id).await.unwrap(),
        before
    );
    f.service.shutdown().await;
}

#[tokio::test]
async fn managed_preparation_uses_configured_overlap_filtering() {
    for (threshold, offset) in [(0.9, 0.05), (0.1, 0.2)] {
        let f = queue_fixture(Runner::default()).await;
        let mut metadata = f.repo.load_dataset().await.unwrap();
        metadata.prelabel_configs[0]
            .output_processing
            .suppress_overlaps_iou = Some(threshold);
        f.repo.save_dataset(&metadata).await.unwrap();
        let first = f.hints().await.suggestions[0].clone();

        let mut second = first.clone();
        second.suggestion_id = "second-hint".into();
        second.confidence = 0.8;
        if let AnnotationGeometry::BoundingBox(bounds) = &mut second.geometry {
            bounds.x += offset;
        }
        let provenance = &first.evidence.as_ref().unwrap().provenance;
        let control = f.service.lock(&f.dataset).await.unwrap();
        let item = WorkItem {
            image_id: provenance.image_id.clone(),
            image_hash: provenance.image_hash.clone(),
            task_id: provenance.task_id.clone(),
            config_id: provenance.config_id.clone(),
            config_digest: provenance.config_digest.clone(),
            model_digest: provenance.model_digest.clone(),
            generation: PrelabelService::generation(
                &control,
                &provenance.task_id,
                &provenance.config_id,
            ),
            outcome: PrelabelItemOutcome::Pending,
        };
        let hints = predictions::certify(
            &f.dataset,
            &control,
            &item,
            &metadata.prelabel_configs[0],
            metadata.task(&item.task_id).unwrap(),
            ImageDimensions {
                width: 100,
                height: 100,
            },
            vec![second, first],
            PrelabelExecutionKind::ServerCpu,
        )
        .unwrap();
        drop(control);
        let expected =
            filter_prelabels(&hints, &[], &metadata.prelabel_configs[0].output_processing);
        let task = metadata.task(&TaskId::from("boxes")).unwrap();
        f.repo
            .prepare_workflow_predictions(
                &"fresh".into(),
                &task.task_id,
                workflow_prelabel_digest(&metadata, task),
                None,
                WorkflowPreparationStatus::Ready,
                hints,
            )
            .await
            .unwrap();
        let state = f.repo.load_image_state(&"fresh".into()).await.unwrap();
        assert_eq!(
            state.workflow_preparations[&task.task_id].prelabels,
            expected
        );
    }
}

#[tokio::test]
async fn managed_quotas_never_publish_unretained_predictions_and_retry_after_restart() {
    let probe = queue_fixture(Runner::default()).await;
    let hints = probe.hints().await.suggestions;
    let compact = serde_json::to_vec(&hints).unwrap().len() + 128;
    let total = (serde_json::to_vec_pretty(&hints).unwrap().len() + 128).max(compact) as u64;
    for (limits, retained) in [
        (
            PrelabelLimits {
                max_result_bytes: 1,
                ..Default::default()
            },
            0,
        ),
        (
            PrelabelLimits {
                max_retained_results: 1,
                ..Default::default()
            },
            1,
        ),
        (
            PrelabelLimits {
                max_result_bytes: compact,
                max_total_result_bytes: total,
                ..Default::default()
            },
            1,
        ),
    ] {
        let mut f = queue_fixture(Runner::default()).await;
        f.service = PrelabelService::new(
            f.temp.path(),
            &f.temp.path().join("models"),
            limits.clone(),
            Arc::new(f.runner.clone()),
        )
        .await
        .unwrap();
        f.service
            .synchronize_workflows(&f.dataset, f.repo.clone(), true)
            .await
            .unwrap();
        let admin = f.finish().await;
        assert_eq!(admin.runs[0].phase, PrelabelRunPhase::Interrupted);
        let run_id = admin.runs[0].run_id.clone();
        for restart in [false, true] {
            if restart {
                f.service.shutdown().await;
                f.service = PrelabelService::new(
                    f.temp.path(),
                    &f.temp.path().join("models"),
                    limits.clone(),
                    Arc::new(f.runner.clone()),
                )
                .await
                .unwrap();
                f.service
                    .synchronize_workflows(&f.dataset, f.repo.clone(), true)
                    .await
                    .unwrap();
            }
            let cached = f.service.lock(&f.dataset).await.unwrap().results.len();
            assert_eq!(cached, retained);
            let mut ready = 0;
            for image in ["fresh", "active", "correction"] {
                let state = f.repo.rebuild_image_state(&image.into()).await.unwrap();
                let prep = &state.workflow_preparations[&TaskId::from("boxes")];
                if prep.status == WorkflowPreparationStatus::Ready && !prep.prelabels.is_empty() {
                    ready += 1;
                } else {
                    assert!(
                        prep.prelabels.is_empty(),
                        "unretained predictions must never become queue sources"
                    );
                }
            }
            assert_eq!(
                ready, cached,
                "every published prediction must have passed retention limits"
            );
            let availability = f
                .repo
                .workflow_availability(&"worker".into(), AssignmentKind::Annotation)
                .await
                .unwrap();
            assert_eq!(
                availability
                    .iter()
                    .any(|a| a.selection.variant == WorkflowVariant::Objects && a.available),
                retained > 0
            );
        }
        f.service.shutdown().await;
        f.service = PrelabelService::new(
            f.temp.path(),
            &f.temp.path().join("models"),
            PrelabelLimits::default(),
            Arc::new(f.runner.clone()),
        )
        .await
        .unwrap();
        f.command(PrelabelAdminCommand::Retry {
            run_id: run_id.clone(),
        })
        .await;
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                let state = f.service.admin_state(&f.dataset).await.unwrap();
                let run = state.runs.iter().find(|run| run.run_id == run_id).unwrap();
                if run.phase != PrelabelRunPhase::Running {
                    assert_eq!(run.generated, 3);
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        f.service.shutdown().await;
    }
}

#[tokio::test]
async fn managed_restart_reuses_retained_pending_results_across_publication_boundary() {
    for published in [false, true] {
        let mut f = queue_fixture(Runner::default()).await;
        f.service
            .synchronize_workflows(&f.dataset, f.repo.clone(), true)
            .await
            .unwrap();
        assert_eq!(f.finish().await.runs[0].generated, 3);
        let calls = f.runner.calls.load(Ordering::SeqCst);
        // Reconstruct process loss after durable result retention, either before
        // or after queue publication, but before recording the item outcome.
        let run_id = {
            let mut control = f.service.lock(&f.dataset).await.unwrap();
            if !published {
                for item in &control.runs[0].items {
                    f.service
                        .publish_managed(&f.repo, item, WorkflowPreparationStatus::Pending, vec![])
                        .await
                        .unwrap();
                }
            }
            let mut next = control.clone();
            let run = &mut next.runs[0];
            run.summary.phase = PrelabelRunPhase::Running;
            for item in &mut run.items {
                item.outcome = PrelabelItemOutcome::Pending;
            }
            runs::update_counts(run);
            let id = run.summary.run_id.clone();
            f.service
                .commit(&f.dataset, &mut control, next)
                .await
                .unwrap();
            id
        };
        f.service = PrelabelService::new(
            f.temp.path(),
            &f.temp.path().join("models"),
            PrelabelLimits::default(),
            Arc::new(f.runner.clone()),
        )
        .await
        .unwrap();
        assert_eq!(
            f.service.admin_state(&f.dataset).await.unwrap().runs[0].phase,
            PrelabelRunPhase::Interrupted
        );
        f.command(PrelabelAdminCommand::Retry { run_id }).await;
        assert_eq!(f.finish().await.runs[0].generated, 3);
        assert_eq!(
            f.runner.calls.load(Ordering::SeqCst),
            calls,
            "retained results must not require inference again"
        );
        for image in ["fresh", "active", "correction"] {
            let state = f.repo.rebuild_image_state(&image.into()).await.unwrap();
            let preparation = &state.workflow_preparations[&TaskId::from("boxes")];
            assert_eq!(preparation.status, WorkflowPreparationStatus::Ready);
            assert_eq!(preparation.prelabels.len(), 1);
        }
    }
}

async fn prepared_queue(pose: bool) -> Fixture {
    let f = queue_fixture(Runner::default()).await;
    let mut metadata = f.repo.load_dataset_config().await.unwrap();
    if pose {
        metadata.tasks[0].annotation_type = AnnotationType::Skeleton;
        metadata.tasks[0].skeleton = Some(SkeletonSpec {
            keypoints: vec![KeypointSpec {
                name: "nose".into(),
                required: true,
            }],
            edges: vec![],
            allow_hidden: false,
            allow_absent: false,
        });
        metadata.prelabel_configs[0]
            .yolo
            .as_mut()
            .unwrap()
            .keypoints = vec!["nose".into()];
        f.repo.save_dataset(&metadata).await.unwrap();
    }
    f.service
        .synchronize_workflows(&f.dataset, f.repo.clone(), true)
        .await
        .unwrap();
    f.finish().await;
    f
}

pub(crate) async fn prepared_command_dataset(
    pose: bool,
) -> (tempfile::TempDir, DatasetRepository, TaskId, Vec<UserId>) {
    let f = prepared_queue(pose).await;
    (f.temp, f.repo, "boxes".into(), vec!["worker".into()])
}

#[tokio::test]
async fn leased_prediction_decisions_match_annotation_batches() {
    use crate::assignment::{CommandResult, ItemClaim, Workspace, WorkspaceLease};
    use labello_contract::annotation_work::{AnnotationIntent, EditorGeometry, EditorSlot};

    for pose in [false, true] {
        for decision in ["unchanged", "edited", "delete"] {
            let f = prepared_queue(pose).await;
            let metadata = f.repo.load_dataset_config().await.unwrap();
            let user = UserId::from("worker");
            let selection = WorkflowSelection {
                task_id: "boxes".into(),
                kind: AssignmentKind::Annotation,
                variant: WorkflowVariant::Objects,
            };
            let tab = Workspace("test".into());
            let mut observations = Vec::new();
            for coordinator in [false, true] {
                let assignment = if coordinator {
                    let ItemClaim::Claimed(item) = f
                        .repo
                        .acquire_workspace_item(&user, &selection, &tab, false, &[])
                        .await
                        .unwrap()
                    else {
                        panic!("expected prepared work");
                    };
                    item.assignment
                } else {
                    f.repo
                        .claim_workflow_item(&user, &selection, &[])
                        .await
                        .unwrap()
                        .unwrap()
                };
                let lease = WorkspaceLease {
                    workspace: &tab,
                    generation: 1,
                };
                let displayed = if coordinator {
                    Some(
                        f.repo
                            .display_workspace_item(&user, context(&assignment), &lease)
                            .await
                            .unwrap(),
                    )
                } else {
                    f.repo
                        .display_workflow_item(&user, context(&assignment))
                        .await
                        .unwrap();
                    None
                };
                let state = f.repo.load_image_state(&assignment.image_id).await.unwrap();
                let hint = &state.workflow_preparations[&selection.task_id].prelabels[0];
                let proof = hint.evidence.as_deref().unwrap();
                let mut geometry = hint.geometry.clone();
                if decision == "edited" {
                    match &mut geometry {
                        AnnotationGeometry::BoundingBox(b) => b.x = 0.05,
                        AnnotationGeometry::Skeleton(s) => {
                            s.keypoints[0].point.as_mut().unwrap().x = 0.05
                        }
                    }
                }
                if let Some(displayed) = displayed {
                    let suggestion = &displayed.editor.as_ref().unwrap().suggestions[0];
                    assert_eq!(suggestion.suggestion_id, hint.suggestion_id);
                    assert_eq!(suggestion.confidence, hint.confidence);
                    let revision = &displayed.revision;
                    assert!(
                        f.repo
                            .annotation_command(
                                None,
                                &user,
                                context(&assignment),
                                &lease,
                                revision,
                                "ambiguous",
                                &AnnotationIntent::Confirm { changes: vec![] }
                            )
                            .await
                            .is_err()
                    );
                    if !pose {
                        assert!(
                            f.repo
                                .confirm_box_object(
                                    &user,
                                    context(&assignment),
                                    revision,
                                    "shortcut",
                                    Some(&lease)
                                )
                                .await
                                .is_err()
                        );
                    }
                    let edited = match &geometry {
                        AnnotationGeometry::BoundingBox(b) => EditorGeometry::Box {
                            x: b.x,
                            y: b.y,
                            width: b.width,
                            height: b.height,
                        },
                        AnnotationGeometry::Skeleton(s) => {
                            let p = s.keypoints[0].point.unwrap();
                            EditorGeometry::Pose {
                                template_revision: displayed
                                    .editor
                                    .unwrap()
                                    .template
                                    .unwrap()
                                    .revision,
                                slots: vec![EditorSlot::Positioned { x: p.x, y: p.y }],
                            }
                        }
                    };
                    f.repo
                        .annotation_command(
                            None,
                            &user,
                            context(&assignment),
                            &lease,
                            revision,
                            "draft",
                            &AnnotationIntent::SaveDraft {
                                draft: labello_contract::annotation_work::AnnotationDraft::Object {
                                    geometry: edited.clone(),
                                },
                            },
                        )
                        .await
                        .unwrap();
                    let refreshed = f
                        .repo
                        .display_workspace_item(&user, context(&assignment), &lease)
                        .await
                        .unwrap();
                    let revision = &refreshed.revision;
                    let intent = if decision == "delete" {
                        AnnotationIntent::ConfirmSuggestionDeletion
                    } else {
                        AnnotationIntent::ConfirmSuggestion {
                            annotation_id: "accepted".into(),
                            geometry: (decision == "edited").then_some(edited),
                        }
                    };
                    if decision != "delete" {
                        assert!(
                            f.repo
                                .annotation_command(
                                    None,
                                    &user,
                                    context(&assignment),
                                    &lease,
                                    revision,
                                    "unsigned",
                                    &intent
                                )
                                .await
                                .is_err()
                        );
                    }
                    let guard = f.service.configuration_guard(&f.dataset).await.unwrap();
                    for _ in 0..2 {
                        assert!(matches!(
                            f.repo
                                .annotation_command(
                                    Some(&guard),
                                    &user,
                                    context(&assignment),
                                    &lease,
                                    revision,
                                    "decide",
                                    &intent
                                )
                                .await
                                .unwrap(),
                            CommandResult::Confirmed(..)
                        ));
                    }
                } else {
                    f.repo
                        .save_workflow_draft(&user, context(&assignment), geometry.clone(), 0)
                        .await
                        .unwrap();
                    f.repo
                        .display_workflow_item(&user, context(&assignment))
                        .await
                        .unwrap();
                    let mut payloads = Vec::new();
                    if decision != "delete" {
                        let mut annotation = AnnotationVersion::native(
                            "accepted".into(),
                            selection.task_id.clone(),
                            hint.class_id.clone(),
                            metadata.tasks[0].annotation_type.clone(),
                            geometry.clone(),
                            user.clone(),
                            now(),
                        );
                        annotation.accept_prediction(proof);
                        payloads.push(EventPayload::AnnotationVersionCreated {
                            annotation,
                            previous_version: None,
                            reason: None,
                        });
                    }
                    f.repo
                        .apply_annotation_batch(&user, context(&assignment), payloads, true)
                        .await
                        .unwrap();
                }
                let after = f.repo.load_image_state(&assignment.image_id).await.unwrap();
                let events = f.repo.load_events(&assignment.image_id).await.unwrap();
                let batch: Vec<_> = events
                    .iter()
                    .skip(state.current_sequence as usize)
                    .map(|e| std::mem::discriminant(&e.payload))
                    .collect();
                let current = after.active_annotations().next();
                assert_eq!(current.is_some(), decision != "delete");
                if let Some(annotation) = current {
                    assert_eq!(annotation.geometry, geometry);
                    assert!(
                        matches!(&annotation.origin, AnnotationOrigin::Prelabel {prelabel} if prelabel.provenance == proof.provenance && prelabel.predicted_geometry == proof.predicted_geometry)
                    );
                }
                let mut scoring = ScoringProjection::default();
                scoring.record_image(&after, &events);
                let mut scores = Default::default();
                scoring.finish(&mut scores, &[]);
                observations.push((
                    batch,
                    current.map(|a| a.revision_source.clone()),
                    after
                        .task_states
                        .get(&selection.task_id)
                        .map(|s| s.status.clone()),
                    scores,
                ));
                if coordinator && decision == "edited" {
                    // The accepted prediction is now a versioned annotation.
                    // Previous must let the worker revise that exact version.
                    let ItemClaim::Claimed(next) = f
                        .repo
                        .acquire_workspace_item(&user, &selection, &tab, false, &[])
                        .await
                        .unwrap()
                    else {
                        panic!("expected next prediction");
                    };
                    let next = f
                        .repo
                        .display_workspace_item(&user, context(&next.assignment), &lease)
                        .await
                        .unwrap();
                    let CommandResult::Navigated(_, image_id, id, generation) = f
                        .repo
                        .annotation_command(
                            None,
                            &user,
                            context(&next.assignment),
                            &lease,
                            &next.revision,
                            "previous",
                            &AnnotationIntent::Previous,
                        )
                        .await
                        .unwrap()
                    else {
                        panic!("expected previous prediction");
                    };
                    assert_eq!(image_id, assignment.image_id);
                    let lease = WorkspaceLease {
                        workspace: &tab,
                        generation,
                    };
                    let previous = f
                        .repo
                        .display_workspace_item(
                            &user,
                            AssignmentContext {
                                assignment_id: &id,
                                image_id: &image_id,
                                task_id: &selection.task_id,
                                kind: AssignmentKind::Annotation,
                            },
                            &lease,
                        )
                        .await
                        .unwrap();
                    let editor = previous.editor.unwrap();
                    assert!(editor.suggestions.is_empty());
                    let source = &editor.annotations[0];
                    let change = labello_contract::annotation_work::EditorChange::Edit {
                        annotation_id: source.annotation_id.clone(),
                        expected_version: source.version,
                        geometry: source.geometry.clone(),
                    };
                    f.repo
                        .annotation_command(
                            None,
                            &user,
                            context(&previous.assignment),
                            &lease,
                            &previous.revision,
                            "revise",
                            &AnnotationIntent::Confirm {
                                changes: vec![change],
                            },
                        )
                        .await
                        .unwrap();
                    let revised = f.repo.load_image_state(&image_id).await.unwrap();
                    let revised = revised.current_annotation(&"accepted".into()).unwrap();
                    assert_eq!(revised.version, 2);
                    assert_eq!(revised.origin, current.unwrap().origin);
                }
            }
            assert_eq!(observations[0], observations[1], "{pose} {decision}");
        }
    }
}

#[tokio::test]
async fn failed_predictions_leave_untouched_overview_claimable() {
    let f = queue_fixture(Runner {
        failures: 3.into(),
        ..Default::default()
    })
    .await;
    f.service
        .synchronize_workflows(&f.dataset, f.repo.clone(), true)
        .await
        .unwrap();
    assert_eq!(f.finish().await.runs[0].failed, 3);
    let assignment = f
        .repo
        .claim_workflow_item(
            &"worker".into(),
            &WorkflowSelection {
                task_id: "boxes".into(),
                kind: AssignmentKind::Annotation,
                variant: WorkflowVariant::Overview,
            },
            &[],
        )
        .await
        .unwrap()
        .unwrap();
    let state = f.repo.load_image_state(&assignment.image_id).await.unwrap();
    assert_eq!(
        state.workflow_preparations[&TaskId::from("boxes")].status,
        WorkflowPreparationStatus::Failed
    );
}

#[tokio::test]
async fn review_reset_blocks_first_display_after_success() {
    use labello_contract::predictions::*;
    let mut f = prepared_queue(false).await;
    let user = UserId::from("worker");
    let selection = WorkflowSelection {
        task_id: "boxes".into(),
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Objects,
    };
    let prefetched = f
        .repo
        .claim_workflow_item(&user, &selection, &[])
        .await
        .unwrap()
        .unwrap();
    let mut metadata = f.repo.load_dataset_config().await.unwrap();
    metadata.tasks[1].enabled = true;
    metadata.tasks.swap(0, 1);
    f.repo.save_dataset(&metadata).await.unwrap();
    f.service = PrelabelService::new(
        f.temp.path(),
        &f.temp.path().join("models"),
        PrelabelLimits {
            max_work_items: 1,
            ..Default::default()
        },
        Arc::new(f.runner.clone()),
    )
    .await
    .unwrap();
    let admin = UserId::from("admin");
    let request = PredictionScopeRequest {
        action: ScopeAction::Reset,
        scope: ScopeSelection::Workflow {
            workflow_id: "boxes".into(),
        },
    };
    let plan = f
        .service
        .prediction_scope_preview(&f.dataset, &f.repo, &admin, &request)
        .await
        .unwrap();
    assert!(plan.retained_results > 0);
    f.service
        .change_prediction_scope(
            &f.dataset,
            &f.repo,
            &admin,
            &ChangePredictionScope {
                request,
                revision: plan.revision,
            },
        )
        .await
        .unwrap();
    // The earlier workflow owns the one admitted background item. Compare
    // replay only after its legitimate preparation event has been published.
    assert_eq!(f.finish().await.runs[0].phase, PrelabelRunPhase::Completed);
    let before = f.repo.load_image_state(&prefetched.image_id).await.unwrap();
    assert!(matches!(
        f.repo.display_workflow_item(&user, context(&prefetched)).await,
        Err(crate::StorageError::AssignmentConflict(reason)) if reason == "prediction was reset before display"
    ));
    assert!(
        f.repo
            .revalidate_assignment_on_image(
                &user,
                &prefetched.assignment_id,
                &prefetched.image_id,
                &selection.task_id,
                selection.kind.clone()
            )
            .await
            .unwrap()
            .is_none()
    );
    let replayed = f
        .repo
        .rebuild_image_state(&prefetched.image_id)
        .await
        .unwrap();
    assert!(
        replayed == before,
        "denied display or renewal changed image history"
    );
}

#[tokio::test]
async fn first_display_after_reset_and_resume_checks_generation_across_restart() {
    use crate::assignment::{ItemClaim, Workspace, WorkspaceLease};
    let f = prepared_queue(false).await;
    let user = UserId::from("worker");
    let selection = WorkflowSelection {
        task_id: "boxes".into(),
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Objects,
    };
    let seen = f
        .repo
        .claim_workflow_item(&user, &selection, &[])
        .await
        .unwrap()
        .unwrap();
    let state = f
        .repo
        .display_workflow_item(&user, context(&seen))
        .await
        .unwrap();
    let suggestion = state.workflow_preparations[&selection.task_id].prelabels[0].clone();
    let tab = Workspace("prefetch".into());
    let ItemClaim::Claimed(prefetched) = f
        .repo
        .acquire_workspace_item(
            &user,
            &selection,
            &tab,
            true,
            std::slice::from_ref(&seen.assignment_id),
        )
        .await
        .unwrap()
    else {
        panic!("expected prefetched item")
    };
    let lease = WorkspaceLease {
        workspace: &tab,
        generation: prefetched.generation,
    };
    let metadata = f.repo.load_dataset_config().await.unwrap();
    let scope = PrelabelScope {
        task_id: Some(selection.task_id.clone()),
        config_id: Some(suggestion.config_id.clone()),
    };
    // Stop at the durable boundary before either maintenance sweep.
    let mut control = f.service.lock(&f.dataset).await.unwrap();
    for reset in [true, false] {
        f.service
            .apply_scope(&f.repo, &f.dataset, &metadata, &mut control, &scope, reset)
            .await
            .unwrap();
    }
    drop(control);
    let unchanged = f
        .repo
        .load_image_state(&prefetched.assignment.image_id)
        .await
        .unwrap();
    for repo in [f.repo.clone(), DatasetRepository::new(f.repo.root())] {
        assert!(matches!(
            repo.display_workspace_item(&user, context(&prefetched.assignment), &lease).await,
            Err(crate::StorageError::AssignmentConflict(reason)) if reason == "prediction was reset before display"
        ));
        assert_eq!(
            unchanged,
            repo.rebuild_image_state(&prefetched.assignment.image_id)
                .await
                .unwrap()
        );
    }
    let repo = DatasetRepository::new(f.repo.root());
    let displayed = repo
        .display_workflow_item(&user, context(&seen))
        .await
        .unwrap();
    assert_eq!(
        displayed.workflow_preparations[&selection.task_id].prelabels[0],
        suggestion
    );
    repo.save_workflow_draft(&user, context(&seen), suggestion.geometry.clone(), 0)
        .await
        .unwrap();
    f.service
        .authorize_acceptance(
            &f.dataset,
            &repo,
            &seen.image_id,
            &BTreeMap::from([(AnnotationId::from("accepted"), suggestion.evidence.unwrap())]),
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn cancelled_reset_after_control_publication_should_keep_fence() {
    use labello_contract::predictions::*;
    use std::{future::Future, task::Poll, time::Duration};
    let f = prepared_queue(false).await;
    let user = UserId::from("worker");
    let admin = UserId::from("admin");
    let selection = WorkflowSelection {
        task_id: "boxes".into(),
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Objects,
    };
    let displayed = f
        .repo
        .claim_workflow_item(&user, &selection, &[])
        .await
        .unwrap()
        .unwrap();
    let state = f
        .repo
        .display_workflow_item(&user, context(&displayed))
        .await
        .unwrap();
    let suggestion = state.workflow_preparations[&selection.task_id].prelabels[0].clone();
    let excluded = WorkflowItemRef {
        image_id: displayed.image_id.clone(),
        item: state.workflow_assignments[&displayed.assignment_id]
            .item
            .clone(),
    };
    let prefetched = f
        .repo
        .claim_workflow_item_with_prefetch(&user, &selection, &[excluded], true)
        .await
        .unwrap()
        .unwrap();
    let request = PredictionScopeRequest {
        action: ScopeAction::Reset,
        scope: ScopeSelection::Workflow {
            workflow_id: "boxes".into(),
        },
    };
    let plan = f
        .service
        .prediction_scope_preview(&f.dataset, &f.repo, &admin, &request)
        .await
        .unwrap();
    let change = ChangePredictionScope {
        request,
        revision: plan.revision,
    };
    let path = f
        .service
        .directory(&f.dataset)
        .unwrap()
        .join("control.json");
    let published_generation = || {
        let control: Control = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        PrelabelService::generation(&control, &selection.task_id, &suggestion.config_id)
    };
    let original = published_generation();
    assert!(!original.paused);
    // Poll the real request only until its atomic replacement is visible, then
    // disconnect before the request can drive maintenance or return success.
    let mut op = Box::pin(
        f.service
            .change_prediction_scope(&f.dataset, &f.repo, &admin, &change),
    );
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let poll = std::future::poll_fn(|cx| Poll::Ready(op.as_mut().poll(cx))).await;
            assert!(poll.is_pending());
            tokio::time::sleep(Duration::from_millis(5)).await;
            if published_generation().paused {
                break;
            }
        }
    })
    .await
    .unwrap();
    drop(op);
    let reset = published_generation();
    assert!(reset.scope_generation > original.scope_generation);
    assert!(matches!(
        f.repo
            .display_workflow_item(&user, context(&prefetched))
            .await,
        Err(crate::StorageError::AssignmentConflict(_))
    ));
    f.service
        .command(
            &f.dataset,
            f.repo.clone(),
            PrelabelAdminCommand::Preflight {
                mappings: Default::default(),
            },
        )
        .await
        .unwrap();
    assert_eq!(published_generation(), reset);
    assert!(matches!(
        f.repo.display_workflow_item(&user, context(&prefetched)).await,
        Err(crate::StorageError::AssignmentConflict(reason)) if reason == "prediction was reset before display"
    ));
    f.repo
        .save_workflow_draft(&user, context(&displayed), suggestion.geometry.clone(), 0)
        .await
        .unwrap();
    f.service
        .authorize_acceptance(
            &f.dataset,
            &f.repo,
            &displayed.image_id,
            &BTreeMap::from([(AnnotationId::from("accepted"), suggestion.evidence.unwrap())]),
        )
        .await
        .unwrap();
}

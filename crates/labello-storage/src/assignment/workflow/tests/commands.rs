use super::super::commands::CommandResult;
use super::*;
use labello_contract::annotation_work::*;

async fn acquire(
    repo: &DatasetRepository,
    user: &UserId,
    selection: &WorkflowSelection,
    w: &Workspace,
    excluded: &[AssignmentId],
) -> ClaimedItem {
    let ItemClaim::Claimed(item) = repo
        .acquire_workspace_item(user, selection, w, false, excluded)
        .await
        .unwrap()
    else {
        panic!("expected item")
    };
    repo.display_workspace_item(
        user,
        context(&item.assignment),
        &WorkspaceLease {
            workspace: w,
            generation: item.generation,
        },
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn navigation_preserves_lineage_and_forward_leases_through_retries() {
    let (_tmp, mut repo, task, users) =
        crate::assignment::tests::annotation_repo(3, &["worker"]).await;
    let user = &users[0];
    let selection = WorkflowSelection {
        task_id: task,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    let w = Workspace("history-tab".into());
    let lease = WorkspaceLease {
        workspace: &w,
        generation: 1,
    };
    let mut items = Vec::new();
    let mut ids = Vec::new();
    for _ in 0..3 {
        let item = acquire(&repo, user, &selection, &w, &ids).await;
        ids.push(item.assignment.assignment_id.clone());
        items.push(item);
    }
    let mut displayed = items.pop().unwrap();
    for (step, (index, intent)) in [
        (1, AnnotationIntent::Previous),
        (0, AnnotationIntent::Previous),
        (1, AnnotationIntent::Forward),
        (2, AnnotationIntent::Forward),
    ]
    .into_iter()
    .enumerate()
    {
        let op = format!("move-{step}");
        // Interrupt the destination publication once before append, then once
        // after append but before the cache/HTTP receipt. Both retries must
        // still identify this visit.
        if step == 0 {
            let image = &items[index].assignment.image_id;
            let events = repo.events_path(image);
            let original = std::fs::read(&events).unwrap();
            repo.fail_next_state_cache_write_after_completion();
            let interrupted = repo
                .annotation_command(
                    None,
                    user,
                    context(&displayed.assignment),
                    &lease,
                    &displayed.revision,
                    &op,
                    &intent,
                )
                .await;
            assert!(interrupted.is_err());
            let restart = DatasetRepository::new(repo.root());
            let after = std::fs::read(&events).unwrap();
            assert_ne!(after, original);
            let recovered = restart
                .annotation_command(
                    None,
                    user,
                    context(&displayed.assignment),
                    &lease,
                    &displayed.revision,
                    &op,
                    &intent,
                )
                .await
                .unwrap();
            assert!(matches!(recovered, CommandResult::Navigated(..)));
            assert_eq!(std::fs::read(&events).unwrap(), after);
            // Reconstruct the earlier crash boundary with the intent still on
            // disk but neither the destination append nor its cache published.
            std::fs::write(&events, original).unwrap();
            std::fs::remove_file(repo.state_path(image)).unwrap();
            repo = DatasetRepository::new(repo.root());
        }
        let mut reply: Option<(labello_domain::EventId, ImageId, AssignmentId)> = None;
        for _ in 0..2 {
            let CommandResult::Navigated(id, image, destination, generation) = repo
                .annotation_command(
                    None,
                    user,
                    context(&displayed.assignment),
                    &lease,
                    &displayed.revision,
                    &op,
                    &intent,
                )
                .await
                .unwrap()
            else {
                panic!("expected navigation")
            };
            assert_eq!(destination, ids[index]);
            assert_eq!(generation, 1);
            if let Some((previous, ..)) = &reply {
                assert_eq!(&id, previous);
            }
            reply = Some((id, image, destination));
        }
        let (_, image, id) = reply.unwrap();
        displayed = repo
            .display_workspace_item(
                user,
                AssignmentContext {
                    image_id: &image,
                    assignment_id: &id,
                    task_id: &selection.task_id,
                    kind: AssignmentKind::Annotation,
                },
                &lease,
            )
            .await
            .unwrap();
    }
    assert!(matches!(
        repo.annotation_command(
            None,
            user,
            context(&displayed.assignment),
            &lease,
            &displayed.revision,
            "end",
            &AnnotationIntent::Forward
        )
        .await
        .unwrap(),
        CommandResult::HistoryBoundary
    ));
}

#[tokio::test]
async fn skip_gates_absence_and_replays_partial_pose_for_another_worker() {
    let (_tmp, repo, task, users) =
        crate::assignment::tests::annotation_repo(1, &["alice", "bob"]).await;
    let mut metadata = repo.load_dataset().await.unwrap();
    metadata.tasks[0].annotation_type = AnnotationType::Skeleton;
    metadata.tasks[0].skeleton = Some(labello_domain::SkeletonSpec {
        keypoints: ["left", "right", "tail", "nose"]
            .iter()
            .map(|n| labello_domain::KeypointSpec {
                name: n.to_string(),
                required: false,
            })
            .collect(),
        edges: vec![],
        allow_hidden: true,
        allow_absent: true,
    });
    repo.save_dataset(&metadata).await.unwrap();
    let selection = WorkflowSelection {
        task_id: task,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    let w = Workspace("alice-tab".into());
    let a = acquire(&repo, &users[0], &selection, &w, &[]).await;
    let editor = a.editor.as_ref().unwrap();
    let pin = &editor.template.as_ref().unwrap().revision;
    let skip = |last| AnnotationIntent::Skip {
        draft: Some(AnnotationDraft::Overview {
            changes: vec![EditorChange::Add {
                annotation_id: "person1".into(),
                class_id: "person".into(),
                geometry: EditorGeometry::Pose {
                    template_revision: pin.clone(),
                    slots: vec![
                        EditorSlot::Positioned { x: 0.2, y: 0.4 },
                        EditorSlot::Occluded { x: 0.4, y: 0.8 },
                        EditorSlot::Unanswered,
                        last,
                    ],
                },
            }],
        }),
    };
    let lease = WorkspaceLease {
        workspace: &w,
        generation: a.generation,
    };
    let before = repo.load_events(&a.assignment.image_id).await.unwrap();
    let command = |intent| {
        repo.annotation_command(
            None,
            &users[0],
            context(&a.assignment),
            &lease,
            &a.revision,
            "skip",
            intent,
        )
    };
    let gated = skip(EditorSlot::Absent);
    assert!(matches!(
        command(&gated).await.unwrap(),
        CommandResult::Blocked(AnnotationBlockReason::RequiresUpgradedDataset)
    ));
    assert_eq!(
        before,
        repo.load_events(&a.assignment.image_id).await.unwrap()
    );
    let intent = skip(EditorSlot::Unanswered);
    let CommandResult::Committed(id) = command(&intent).await.unwrap() else {
        panic!()
    };
    let committed = repo.load_events(&a.assignment.image_id).await.unwrap();
    let repo = DatasetRepository::new(repo.root());
    assert!(
        matches!(repo.annotation_command(None,&users[0],context(&a.assignment),&lease,&a.revision,"skip",&intent).await.unwrap(),CommandResult::Committed(replayed) if id==replayed)
    );
    assert_eq!(
        committed,
        repo.load_events(&a.assignment.image_id).await.unwrap()
    );
    let b = acquire(
        &repo,
        &users[1],
        &selection,
        &Workspace("bob-tab".into()),
        &[],
    )
    .await;
    let AnnotationIntent::Skip { draft } = intent else {
        unreachable!()
    };
    assert_eq!(
        serde_json::to_value(b.editor.unwrap().draft).unwrap(),
        serde_json::to_value(draft).unwrap()
    );
}

#[tokio::test]
async fn concurrent_overview_confirmations_commit_once_and_fence_tabs() {
    let (_tmp, repo, task, users) = crate::assignment::tests::annotation_repo(1, &["user"]).await;
    let selection = WorkflowSelection {
        task_id: task,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    let w = Workspace("tab".into());
    let a = acquire(&repo, &users[0], &selection, &w, &[]).await;
    let intent = AnnotationIntent::Confirm {
        changes: vec![EditorChange::Add {
            annotation_id: "new".into(),
            class_id: "person".into(),
            geometry: EditorGeometry::Box {
                x: 0.1,
                y: 0.2,
                width: 0.3,
                height: 0.4,
            },
        }],
    };
    let lease = WorkspaceLease {
        workspace: &w,
        generation: a.generation,
    };
    let foreign = Workspace("other".into());
    let other = WorkspaceLease {
        workspace: &foreign,
        generation: lease.generation,
    };
    let run = |op, l| {
        repo.annotation_command(
            None,
            &users[0],
            context(&a.assignment),
            l,
            &a.revision,
            op,
            &intent,
        )
    };
    assert!(run("a", &other).await.is_err());
    let (first, second) = tokio::join!(run("a", &lease), run("b", &lease));
    assert_ne!(first.is_ok(), second.is_ok());
    let op = if first.is_ok() { "a" } else { "b" };
    assert!(run(op, &lease).await.is_ok());
    assert!(
        repo.annotation_command(
            None,
            &users[0],
            context(&a.assignment),
            &lease,
            &a.revision,
            op,
            &AnnotationIntent::Skip { draft: None }
        )
        .await
        .is_err()
    );
    let state = repo.load_image_state(&a.assignment.image_id).await.unwrap();
    assert_eq!(state.workflow_confirmations.len(), 1);
    assert_eq!(state.current_annotation(&"new".into()).unwrap().version, 1);
}

#[tokio::test]
async fn failing_next_claim_preserves_completion_and_retry_receipt() {
    let (_tmp, repo, task, users) = crate::assignment::tests::annotation_repo(2, &["worker"]).await;
    let selection = WorkflowSelection {
        task_id: task,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    let w = Workspace("tab".into());
    let a = acquire(&repo, &users[0], &selection, &w, &[]).await;
    let metadata = repo.load_dataset().await.unwrap();
    let other = metadata
        .images
        .keys()
        .find(|id| **id != a.assignment.image_id)
        .unwrap();
    let binding_directory = repo.root().join(".labello/workspaces").join(other.as_str());
    std::fs::write(&binding_directory, b"unavailable").unwrap();
    let intent = AnnotationIntent::Confirm { changes: vec![] };
    let lease = WorkspaceLease {
        workspace: &w,
        generation: a.generation,
    };
    let command = || {
        repo.annotation_command(
            None,
            &users[0],
            context(&a.assignment),
            &lease,
            &a.revision,
            "complete",
            &intent,
        )
    };
    let CommandResult::Confirmed(id, ItemClaim::RetryLater) = command().await.unwrap() else {
        panic!("expected committed confirmation despite failed acquisition")
    };
    std::fs::remove_file(binding_directory).unwrap();
    let events = repo.load_events(&a.assignment.image_id).await.unwrap();
    assert!(
        matches!(command().await.unwrap(),CommandResult::Confirmed(replayed,ItemClaim::RetryLater) if id==replayed)
    );
    assert_eq!(
        events,
        repo.load_events(&a.assignment.image_id).await.unwrap()
    );
    assert_eq!(
        repo.load_image_state(&a.assignment.image_id)
            .await
            .unwrap()
            .workflow_confirmations
            .len(),
        1
    );
}

#[tokio::test]
async fn skip_after_previous_prefers_another_image() {
    let (_tmp, repo, task_id, users) =
        crate::assignment::tests::annotation_repo(2, &["worker"]).await;
    let user = &users[0];
    let selection = WorkflowSelection {
        task_id,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    let w = Workspace("skip-tab".into());
    let lease = WorkspaceLease {
        workspace: &w,
        generation: 1,
    };
    let first = acquire(&repo, user, &selection, &w, &[]).await;
    let second = acquire(
        &repo,
        user,
        &selection,
        &w,
        std::slice::from_ref(&first.assignment.assignment_id),
    )
    .await;
    let CommandResult::Navigated(..) = repo
        .annotation_command(
            None,
            user,
            context(&second.assignment),
            &lease,
            &second.revision,
            "previous",
            &AnnotationIntent::Previous,
        )
        .await
        .unwrap()
    else {
        panic!("expected previous visit");
    };
    let previous = repo
        .display_workspace_item(user, context(&first.assignment), &lease)
        .await
        .unwrap();
    repo.annotation_command(
        None,
        user,
        context(&previous.assignment),
        &lease,
        &previous.revision,
        "skip",
        &AnnotationIntent::Skip { draft: None },
    )
    .await
    .unwrap();
    let next = acquire(&repo, user, &selection, &w, &[]).await;
    assert_eq!(next.assignment.image_id, second.assignment.image_id);
}

#[tokio::test]
async fn skip_returns_the_only_eligible_item() {
    let (_tmp, repo, task_id, users) =
        crate::assignment::tests::annotation_repo(1, &["worker"]).await;
    let selection = WorkflowSelection {
        task_id,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    let tab = Workspace("skip-tab".into());
    let item = acquire(&repo, &users[0], &selection, &tab, &[]).await;
    let lease = WorkspaceLease {
        workspace: &tab,
        generation: item.generation,
    };
    repo.annotation_command(
        None,
        &users[0],
        context(&item.assignment),
        &lease,
        &item.revision,
        "skip",
        &AnnotationIntent::Skip { draft: None },
    )
    .await
    .unwrap();
    let next = acquire(&repo, &users[0], &selection, &tab, &[]).await;
    assert_eq!(next.assignment.image_id, item.assignment.image_id);
    assert_ne!(next.assignment.assignment_id, item.assignment.assignment_id);
}

#[tokio::test]
async fn overview_suppression_uses_boxes_in_other_tasks_and_rejects_writes() {
    let (_tmp, repo, task_id, users) =
        crate::assignment::tests::annotation_repo(1, &["worker"]).await;
    let mut metadata = repo.load_dataset().await.unwrap();
    let mut other = metadata.tasks[0].clone();
    other.task_id = "other".into();
    metadata.tasks.push(other.clone());
    repo.save_dataset(&metadata).await.unwrap();
    seed(&repo, &other.task_id, &users[0], "img_0", "first").await;
    seed(&repo, &task_id, &users[0], "img_0", "second").await;
    let w = Workspace("boxes".into());
    let selection = WorkflowSelection {
        task_id,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    let item = acquire(&repo, &users[0], &selection, &w, &[]).await;
    let editor = item.editor.unwrap();
    assert!(editor.annotations.is_empty());
    assert_eq!(editor.suppressed.len(), 1);
    assert_eq!(editor.suppressed[0].annotation.annotation_id, "second");
    assert_eq!(editor.suppressed[0].retained_annotation_id, "first");
    let lease = WorkspaceLease {
        workspace: &w,
        generation: item.generation,
    };
    let changes = vec![EditorChange::Remove {
        annotation_id: "second".into(),
        expected_version: 1,
    }];
    assert!(
        repo.annotation_command(
            None,
            &users[0],
            context(&item.assignment),
            &lease,
            &item.revision,
            "remove",
            &AnnotationIntent::Confirm { changes }
        )
        .await
        .is_err()
    );
}

/// Compare the durable effects from two independently initialized datasets.
/// Only server-generated identities and wall-clock fields vary between runs.
fn comparable(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::Object(map) => {
            for (key, value) in map {
                if matches!(
                    key.as_str(),
                    "assignmentId"
                        | "suggestion_id"
                        | "suggestionId"
                        | "assignment_id"
                        | "eventId"
                        | "sourceAssignmentId"
                        | "timestamp"
                        | "createdAt"
                        | "updatedAt"
                        | "expiresAt"
                        | "completedAt"
                ) && !value.is_null()
                {
                    *value = serde_json::Value::from("generated");
                } else {
                    comparable(value);
                }
            }
        }
        serde_json::Value::Array(values) => values.iter_mut().for_each(comparable),
        _ => {}
    }
}

async fn ordinary_command_effects(
    pose: bool,
    prepared: bool,
    variant: WorkflowVariant,
    command: &str,
    coordinator: bool,
) -> serde_json::Value {
    use labello_domain::{
        KeypointAnnotation, KeypointSpec, KeypointState, NormalizedPoint, SkeletonGeometry,
        SkeletonSpec, WorkflowEdits,
    };
    let (_tmp, repo, task_id, users) = if prepared {
        crate::prelabel::prepared_command_dataset(pose).await
    } else {
        crate::assignment::tests::annotation_repo(2, &["worker"]).await
    };
    let user = &users[0];
    let mut metadata = repo.load_dataset().await.unwrap();
    let geometry = if prepared {
        let state = repo
            .load_image_state(metadata.images.keys().next().unwrap())
            .await
            .unwrap();
        state.workflow_preparations[&task_id].prelabels[0]
            .geometry
            .clone()
    } else if pose {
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
        repo.save_dataset(&metadata).await.unwrap();
        AnnotationGeometry::Skeleton(SkeletonGeometry {
            keypoints: vec![KeypointAnnotation {
                name: "nose".into(),
                state: KeypointState::Visible,
                point: Some(NormalizedPoint { x: 0.2, y: 0.3 }),
            }],
        })
    } else {
        AnnotationGeometry::BoundingBox(BoundingBox {
            x: 0.1,
            y: 0.1,
            width: 0.2,
            height: 0.2,
        })
    };
    let object = variant == WorkflowVariant::Objects;
    if object && !prepared {
        for image in metadata.images.keys() {
            repo.append_payload(
                image,
                &Actor {
                    user_id: user.clone(),
                    role: DatasetRole::Annotator,
                },
                EventPayload::AnnotationVersionCreated {
                    annotation: AnnotationVersion::native(
                        "seed".into(),
                        task_id.clone(),
                        "person".into(),
                        metadata.tasks[0].annotation_type.clone(),
                        geometry.clone(),
                        user.clone(),
                        labello_domain::now(),
                    ),
                    previous_version: None,
                    reason: None,
                },
            )
            .await
            .unwrap();
        }
    }
    let selection = WorkflowSelection {
        task_id: task_id.clone(),
        kind: AssignmentKind::Annotation,
        variant,
    };
    if prepared && !object {
        let objects = WorkflowSelection {
            variant: WorkflowVariant::Objects,
            ..selection.clone()
        };
        while let Some(assignment) = repo.claim_workflow_item(user, &objects, &[]).await.unwrap() {
            repo.display_workflow_item(user, context(&assignment))
                .await
                .unwrap();
            repo.apply_annotation_batch(user, context(&assignment), vec![], true)
                .await
                .unwrap();
        }
    }
    let mut starts = std::collections::BTreeMap::new();
    for image in metadata.images.keys() {
        starts.insert(image.clone(), repo.load_events(image).await.unwrap().len());
    }
    let tab = Workspace("parity".into());
    let lease = WorkspaceLease {
        workspace: &tab,
        generation: 1,
    };
    let mut displayed = None;
    let assignment = if coordinator {
        let item = acquire(&repo, user, &selection, &tab, &[]).await;
        let assignment = item.assignment.clone();
        displayed = Some(item);
        assignment
    } else {
        let assignment = repo
            .claim_workflow_item(user, &selection, &[])
            .await
            .unwrap()
            .unwrap();
        repo.display_workflow_item(user, context(&assignment))
            .await
            .unwrap();
        assignment
    };
    if command == "history" {
        let source = &assignment;
        let other = if coordinator {
            let second = acquire(
                &repo,
                user,
                &selection,
                &tab,
                std::slice::from_ref(&source.assignment_id),
            )
            .await;
            let mut current = second;
            let second_id = current.assignment.assignment_id.clone();
            for (operation, intent, expected) in [
                (
                    "previous",
                    AnnotationIntent::Previous,
                    &source.assignment_id,
                ),
                ("forward", AnnotationIntent::Forward, &second_id),
            ] {
                let CommandResult::Navigated(_, image, id, generation) = repo
                    .annotation_command(
                        None,
                        user,
                        context(&current.assignment),
                        &lease,
                        &current.revision,
                        operation,
                        &intent,
                    )
                    .await
                    .unwrap()
                else {
                    panic!("expected a history lease");
                };
                assert_eq!(&id, expected);
                current = repo
                    .display_workspace_item(
                        user,
                        AssignmentContext {
                            assignment_id: &id,
                            image_id: &image,
                            task_id: &task_id,
                            kind: AssignmentKind::Annotation,
                        },
                        &WorkspaceLease {
                            workspace: &tab,
                            generation,
                        },
                    )
                    .await
                    .unwrap();
            }
            current.assignment
        } else {
            let state = repo.load_image_state(&source.image_id).await.unwrap();
            let excluded = WorkflowItemRef {
                image_id: source.image_id.clone(),
                item: state.workflow_assignments[&source.assignment_id]
                    .item
                    .clone(),
            };
            let second = repo
                .claim_workflow_item(user, &selection, &[excluded])
                .await
                .unwrap()
                .unwrap();
            repo.display_workflow_item(user, context(&second))
                .await
                .unwrap();
            for target in [source, &second] {
                let visit = repo
                    .reopen_workflow_item(user, context(target))
                    .await
                    .unwrap();
                assert_eq!(visit.assignment_id, target.assignment_id);
                repo.display_workflow_item(user, context(&visit))
                    .await
                    .unwrap();
            }
            second
        };
        let mut effects = Vec::new();
        for visit in [source, &other] {
            let state = repo.load_image_state(&visit.image_id).await.unwrap();
            let events = repo.load_events(&visit.image_id).await.unwrap();
            let mut credits = Default::default();
            let mut scoring = labello_domain::ScoringProjection::default();
            scoring.record_image(&state, &events);
            scoring.finish(&mut credits, &[]);
            // Navigation in an existing tab appends a lease renewal bearing its
            // retry receipt. Legacy navigation returns the existing assignment.
            let history: Vec<_> = events[starts[&visit.image_id]..]
                .iter()
                .filter(|e| !matches!(&e.payload, EventPayload::AssignmentUpdated { assignment } if assignment.status == AssignmentStatus::Active))
                .map(|e| &e.payload)
                .collect();
            let mut effect =
                serde_json::json!({"events":history,"tasks":state.task_states,"credits":credits});
            comparable(&mut effect);
            effects.push(effect);
        }
        return effects.into();
    }
    let start = repo.load_events(&assignment.image_id).await.unwrap().len();
    if let Some(item) = displayed {
        let editor = item.editor.unwrap();
        let draft = if object {
            AnnotationDraft::Object {
                geometry: if prepared {
                    editor.suggestions[0].geometry.clone()
                } else {
                    editor.annotations[0].geometry.clone()
                },
            }
        } else {
            AnnotationDraft::Overview { changes: vec![] }
        };
        let intent = match command {
            "draft" => AnnotationIntent::SaveDraft { draft },
            "skip" => AnnotationIntent::Skip { draft: None },
            "leave" => AnnotationIntent::Leave {
                transferred: Default::default(),
            },
            "confirm" if prepared && object => AnnotationIntent::ConfirmSuggestionDeletion,
            "confirm" => AnnotationIntent::Confirm { changes: vec![] },
            _ => unreachable!(),
        };
        repo.annotation_command(
            None,
            user,
            context(&assignment),
            &lease,
            &item.revision,
            "compare",
            &intent,
        )
        .await
        .unwrap();
    } else {
        match command {
            "draft" if object => {
                repo.save_workflow_draft(user, context(&assignment), geometry, 0)
                    .await
                    .unwrap();
            }
            "draft" => {
                repo.save_workflow_edits(user, context(&assignment), WorkflowEdits::default(), 0)
                    .await
                    .unwrap();
            }
            "skip" => {
                repo.release_assignment(
                    user,
                    &assignment.assignment_id,
                    &assignment.image_id,
                    &task_id,
                    AssignmentKind::Annotation,
                )
                .await
                .unwrap();
            }
            "leave" => {
                repo.leave_workflow(user, &selection).await.unwrap();
            }
            "confirm" => {
                repo.apply_annotation_batch(user, context(&assignment), vec![], true)
                    .await
                    .unwrap();
            }
            _ => unreachable!(),
        }
    }
    let state = repo.load_image_state(&assignment.image_id).await.unwrap();
    let events = repo.load_events(&assignment.image_id).await.unwrap();
    let mut projection = labello_domain::ScoringProjection::default();
    projection.record_image(&state, &events);
    let mut credits = Default::default();
    projection.finish(&mut credits, &[]);
    let mut observation = serde_json::json!({
        "events": events[start..].iter().map(|e| &e.payload).collect::<Vec<_>>(),
        "tasks":state.task_states,
        "credits":credits,
    });
    comparable(&mut observation);
    observation
}

#[tokio::test]
async fn annotation_command_matrix_matches_legacy_events_state_and_credit() {
    for pose in [false, true] {
        for variant in [WorkflowVariant::Objects, WorkflowVariant::Overview] {
            for command in ["draft", "skip", "leave", "confirm", "history"] {
                for prepared in [false, true] {
                    let legacy =
                        ordinary_command_effects(pose, prepared, variant, command, false).await;
                    let workspace =
                        ordinary_command_effects(pose, prepared, variant, command, true).await;
                    assert_eq!(
                        legacy, workspace,
                        "pose={pose}, prepared={prepared}, {variant:?}, {command}"
                    );
                }
            }
        }
    }
}

pub(super) async fn assert_review_commands_rejected(
    repo: &DatasetRepository,
    user: &UserId,
    assignment: &Assignment,
) {
    let before = repo.load_events(&assignment.image_id).await.unwrap();
    let tab = Workspace("review".into());
    let lease = WorkspaceLease {
        workspace: &tab,
        generation: 1,
    };
    for intent in [
        AnnotationIntent::SaveDraft {
            draft: AnnotationDraft::Overview { changes: vec![] },
        },
        AnnotationIntent::Confirm { changes: vec![] },
        AnnotationIntent::ConfirmSuggestion {
            annotation_id: "review".into(),
            geometry: None,
        },
        AnnotationIntent::ConfirmSuggestionDeletion,
        AnnotationIntent::Previous,
        AnnotationIntent::Forward,
        AnnotationIntent::Skip { draft: None },
        AnnotationIntent::Leave {
            transferred: Default::default(),
        },
    ] {
        assert!(
            repo.annotation_command(
                None,
                user,
                context(assignment),
                &lease,
                "revision",
                "denied",
                &intent
            )
            .await
            .is_err()
        );
    }
    assert_eq!(
        repo.load_events(&assignment.image_id).await.unwrap(),
        before
    );
}

#[tokio::test]
async fn review_workspace_matches_legacy_transactions_and_credits() {
    for correction in [false, true] {
        let mut observations = Vec::new();
        for scoped in [false, true] {
            let (_temp, repo, task, users) =
                crate::assignment::tests::annotation_repo(1, &["author", "reviewer"]).await;
            let mut metadata = repo.load_dataset().await.unwrap();
            for role in &mut metadata.role_assignments {
                role.roles.insert(DatasetRole::Reviewer);
            }
            repo.save_dataset(&metadata).await.unwrap();
            seed(&repo, &task, &users[0], "img_0", "box").await;
            for variant in [WorkflowVariant::Objects, WorkflowVariant::Overview] {
                let selection = WorkflowSelection {
                    task_id: task.clone(),
                    kind: AssignmentKind::Annotation,
                    variant,
                };
                let item = repo
                    .claim_workflow_item(&users[0], &selection, &[])
                    .await
                    .unwrap()
                    .unwrap();
                repo.display_workflow_item(&users[0], context(&item))
                    .await
                    .unwrap();
                repo.apply_annotation_batch(&users[0], context(&item), vec![], true)
                    .await
                    .unwrap();
            }
            let selection = WorkflowSelection {
                task_id: task.clone(),
                kind: AssignmentKind::Review,
                variant: WorkflowVariant::Objects,
            };
            let tab = Workspace("review-tab".into());
            let user = &users[1];
            let geometry = BoundingBox {
                x: 0.35,
                y: 0.3,
                width: 0.2,
                height: 0.2,
            };
            let image = ImageId::new("img_0");
            let before;
            if scoped {
                let displayed = acquire(&repo, user, &selection, &tab, &[]).await;
                let editor = displayed.editor.as_ref().unwrap();
                let review = editor.review.as_ref().unwrap();
                assert_eq!(review.target_token, displayed.revision);
                assert!(!review.self_review_exception);
                let source = &editor.annotations[0];
                let lease = WorkspaceLease {
                    workspace: &tab,
                    generation: displayed.generation,
                };
                before = repo.load_events(&image).await.unwrap().len();
                assert!(matches!(
                    repo.annotation_command(
                        None,
                        user,
                        context(&displayed.assignment),
                        &lease,
                        &review.target_token,
                        "comment",
                        &AnnotationIntent::SubmitCorrection {
                            changes: vec![],
                            comment: Some("check".into())
                        }
                    )
                    .await
                    .unwrap(),
                    CommandResult::Blocked(AnnotationBlockReason::NoSubstantiveChanges)
                ));
                let intent = if correction {
                    AnnotationIntent::SubmitCorrection {
                        changes: vec![labello_contract::review_work::ReviewChange::Annotation {
                            change: EditorChange::Edit {
                                annotation_id: source.annotation_id.clone(),
                                expected_version: source.version,
                                geometry: EditorGeometry::Box {
                                    x: geometry.x,
                                    y: geometry.y,
                                    width: geometry.width,
                                    height: geometry.height,
                                },
                            },
                        }],
                        comment: None,
                    }
                } else {
                    AnnotationIntent::ApproveUnchanged
                };
                let mut receipt = None;
                for _ in 0..2 {
                    let CommandResult::Reviewed(id, Some(labello_contract::WorkPass::Overview)) =
                        repo.annotation_command(
                            None,
                            user,
                            context(&displayed.assignment),
                            &lease,
                            &review.target_token,
                            "review",
                            &intent,
                        )
                        .await
                        .unwrap()
                    else {
                        panic!("expected review receipt")
                    };
                    if let Some(previous) = receipt {
                        assert_eq!(previous, id);
                    }
                    receipt = Some(id);
                }
            } else {
                let item = repo
                    .claim_workflow_item(user, &selection, &[])
                    .await
                    .unwrap()
                    .unwrap();
                let state = repo
                    .display_workflow_item(user, context(&item))
                    .await
                    .unwrap();
                before = repo.load_events(&image).await.unwrap().len();
                if correction {
                    let source = state.current_annotation(&"box".into()).unwrap();
                    repo.submit_review_corrections(
                        user,
                        context(&item),
                        labello_domain::ReviewCorrectionSubmission {
                            correction_id: CorrectionId::generate(),
                            round: state.review_round(&task).unwrap().clone(),
                            target_fingerprint: state.review_target_fingerprint(&metadata.tasks[0]),
                            changes: vec![labello_domain::ReviewCorrectionChange::Edit {
                                annotation_id: source.annotation_id.clone(),
                                expected_version: source.version,
                                geometry: AnnotationGeometry::BoundingBox(geometry),
                            }],
                            reason: None,
                        },
                    )
                    .await
                    .unwrap();
                } else {
                    repo.confirm_workflow_review(
                        user,
                        context(&item),
                        ReviewRecord {
                            review_id: ReviewId::generate(),
                            target: state.workflow_assignments[&item.assignment_id]
                                .review_target
                                .clone()
                                .unwrap(),
                            reviewer_user_id: user.clone(),
                            decision: ReviewDecision::Approved,
                            timestamp: labello_domain::now(),
                            comment: None,
                        },
                    )
                    .await
                    .unwrap();
                }
            }
            let events = repo.load_events(&image).await.unwrap();
            let state = repo.load_image_state(&image).await.unwrap();
            let stats = repo.dataset_stats().await.unwrap().contributors.unwrap();
            observations.push((
                events[before..]
                    .iter()
                    .map(|e| e.payload.event_type())
                    .collect::<Vec<_>>(),
                state.task_states[&task].status.clone(),
                state.current_annotation(&"box".into()).unwrap().version,
                stats
                    .get(user)
                    .map_or(0, |s| s.history.iter().map(|d| d.reviewed).sum::<usize>()),
            ));
        }
        assert_eq!(observations[0], observations[1]);
    }
}

async fn submit_annotation_item(
    repo: &DatasetRepository,
    user: &UserId,
    selection: &WorkflowSelection,
) {
    let item = repo
        .claim_workflow_item(user, selection, &[])
        .await
        .unwrap()
        .unwrap();
    repo.display_workflow_item(user, context(&item))
        .await
        .unwrap();
    repo.apply_annotation_batch(user, context(&item), vec![], true)
        .await
        .unwrap();
}

#[tokio::test]
async fn previous_refuses_original_self_review_after_independent_work_arrives() {
    let (_tmp, repo, task, users) =
        crate::assignment::tests::annotation_repo(3, &["reviewer", "author"]).await;
    let mut metadata = repo.load_dataset().await.unwrap();
    for role in &mut metadata.role_assignments {
        role.roles.insert(DatasetRole::Reviewer);
    }
    repo.save_dataset(&metadata).await.unwrap();
    let annotation = WorkflowSelection {
        task_id: task,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    for _ in 0..2 {
        submit_annotation_item(&repo, &users[0], &annotation).await;
    }
    let selection = WorkflowSelection {
        kind: AssignmentKind::Review,
        ..annotation.clone()
    };
    let tab = Workspace("review-tab".into());
    let user = &users[0];
    let first = acquire(&repo, user, &selection, &tab, &[]).await;
    assert!(
        first
            .editor
            .as_ref()
            .unwrap()
            .review
            .as_ref()
            .unwrap()
            .self_review_exception
    );
    let lease = WorkspaceLease {
        workspace: &tab,
        generation: first.generation,
    };
    repo.annotation_command(
        None,
        user,
        context(&first.assignment),
        &lease,
        &first.revision,
        "approve-a",
        &AnnotationIntent::ApproveUnchanged,
    )
    .await
    .unwrap();
    let second = acquire(&repo, user, &selection, &tab, &[]).await;
    assert_ne!(first.assignment.image_id, second.assignment.image_id);
    submit_annotation_item(&repo, &users[1], &annotation).await;
    let path = repo.events_path(&first.assignment.image_id);
    let before = std::fs::read(&path).unwrap();
    let result = repo
        .annotation_command(
            None,
            user,
            context(&second.assignment),
            &WorkspaceLease {
                workspace: &tab,
                generation: second.generation,
            },
            &second.revision,
            "previous",
            &AnnotationIntent::Previous,
        )
        .await
        .unwrap();
    assert!(matches!(
        result,
        CommandResult::Blocked(AnnotationBlockReason::IndependentReviewerRequired)
    ));
    assert_eq!(std::fs::read(path).unwrap(), before);
}

#[tokio::test]
async fn stale_overview_history_cannot_replace_the_corrected_prefetch() {
    use labello_domain::{CorrectionId, ReviewCorrectionChange, ReviewCorrectionSubmission};
    let (_temp, repo, task, users) =
        crate::assignment::tests::annotation_repo(1, &["reviewer"]).await;
    let user = &users[0];
    let mut metadata = repo.load_dataset().await.unwrap();
    metadata.role_assignments[0]
        .roles
        .insert(DatasetRole::Reviewer);
    repo.save_dataset(&metadata).await.unwrap();
    seed(&repo, &task, user, "img_0", "box").await;
    let mut selection = WorkflowSelection {
        task_id: task.clone(),
        variant: WorkflowVariant::Objects,
        kind: AssignmentKind::Annotation,
    };
    submit_annotation_item(&repo, user, &selection).await;
    selection.variant = WorkflowVariant::Overview;
    submit_annotation_item(&repo, user, &selection).await;
    selection.kind = AssignmentKind::Review;
    selection.variant = WorkflowVariant::Objects;
    let object = repo
        .claim_workflow_item(user, &selection, &[])
        .await
        .unwrap()
        .unwrap();
    approve_item(&repo, user, &object).await;
    selection.variant = WorkflowVariant::Overview;
    let old = repo
        .claim_workflow_item(user, &selection, &[])
        .await
        .unwrap()
        .unwrap();
    let state = repo
        .display_workflow_item(user, context(&old))
        .await
        .unwrap();
    let submission = ReviewCorrectionSubmission {
        correction_id: CorrectionId::generate(),
        round: state.review_round(&task).unwrap().clone(),
        target_fingerprint: state.review_target_fingerprint(&metadata.tasks[0]),
        changes: vec![ReviewCorrectionChange::Remove {
            annotation_id: "box".into(),
            expected_version: state.current_annotation(&"box".into()).unwrap().version,
        }],
        reason: None,
    };
    repo.submit_review_corrections(user, context(&old), submission)
        .await
        .unwrap();

    // Older writers could reopen the original target after this correction.
    let mut stale = state.workflow_assignments[&old.assignment_id].clone();
    stale.source_assignment_id = Some(old.assignment_id.clone());
    let (inherited, mut opening) = opening_payloads(
        user,
        &old.image_id,
        &selection,
        stale,
        false,
        labello_domain::now(),
    );
    repo.append_payload(
        &old.image_id,
        &Actor {
            user_id: user.clone(),
            role: DatasetRole::Reviewer,
        },
        opening.pop().unwrap(),
    )
    .await
    .unwrap();
    let repo = DatasetRepository::new(repo.root());
    let path = repo.events_path(&old.image_id);
    let inherited_history = std::fs::read(&path).unwrap();
    let passes = repo
        .workflow_availability(user, AssignmentKind::Review)
        .await
        .unwrap();
    assert!(
        passes
            .iter()
            .any(|pass| pass.selection == selection && pass.available)
    );
    assert_eq!(std::fs::read(&path).unwrap(), inherited_history);
    let fresh = repo
        .claim_workflow_item_with_prefetch(user, &selection, &[], true)
        .await
        .unwrap()
        .unwrap();
    assert_ne!(fresh.assignment_id, inherited.assignment_id);
    assert!(
        std::fs::read(&path)
            .unwrap()
            .starts_with(&inherited_history)
    );
    let before = std::fs::read(&path).unwrap();
    assert!(matches!(
        repo.reopen_workflow_item(user, context(&old)).await,
        Err(StorageError::AssignmentConflict(_))
    ));
    assert_eq!(std::fs::read(path).unwrap(), before);
    repo.display_workflow_item(user, context(&fresh))
        .await
        .unwrap();
}

#[tokio::test]
async fn identical_objects_drafts_approve_and_overview_has_both_version_receipts() {
    use labello_contract::review_work::*;
    let (_tmp, repo, task, users) =
        crate::assignment::tests::annotation_repo(1, &["author", "reviewer"]).await;
    let mut metadata = repo.load_dataset().await.unwrap();
    for role in &mut metadata.role_assignments {
        role.roles.insert(DatasetRole::Reviewer);
    }
    repo.save_dataset(&metadata).await.unwrap();
    let mut selection = WorkflowSelection {
        task_id: task.clone(),
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Objects,
    };
    for id in ["a", "b"] {
        seed(&repo, &task, &users[0], "img_0", id).await;
    }
    for _ in 0..2 {
        submit_annotation_item(&repo, &users[0], &selection).await;
    }
    selection.variant = WorkflowVariant::Overview;
    submit_annotation_item(&repo, &users[0], &selection).await;
    selection.kind = AssignmentKind::Review;
    selection.variant = WorkflowVariant::Objects;
    let tab = Workspace("review".into());
    let user = &users[1];
    for _ in 0..2 {
        let item = acquire(&repo, user, &selection, &tab, &[]).await;
        let source = &item.editor.as_ref().unwrap().annotations[0];
        let changes = vec![ReviewChange::Annotation {
            change: EditorChange::Edit {
                annotation_id: source.annotation_id.clone(),
                expected_version: source.version,
                geometry: source.geometry.clone(),
            },
        }];
        let lease = WorkspaceLease {
            workspace: &tab,
            generation: item.generation,
        };
        let command = async |revision: &str, id: &str, intent: AnnotationIntent| {
            repo.annotation_command(
                None,
                user,
                context(&item.assignment),
                &lease,
                revision,
                id,
                &intent,
            )
            .await
            .unwrap()
        };
        command(
            &item.revision,
            "save",
            AnnotationIntent::SaveReviewDraft {
                changes: changes.clone(),
                comment: None,
            },
        )
        .await;
        let displayed = repo
            .display_workspace_item(user, context(&item.assignment), &lease)
            .await
            .unwrap();
        let review = displayed.editor.as_ref().unwrap().review.as_ref().unwrap();
        assert!(review.changes.is_empty());
        assert!(
            review
                .operations
                .iter()
                .any(|o| matches!(o.action, ReviewAction::ApproveUnchanged) && o.blocked.is_none())
        );
        assert!(review.operations.iter().any(|o| matches!(
            o.action,
            ReviewAction::SubmitCorrection
        ) && matches!(
            o.blocked,
            Some(ReviewBlock::NoSubstantiveChanges)
        )));
        assert!(matches!(
            command(
                &displayed.revision,
                "submit",
                AnnotationIntent::SubmitCorrection {
                    changes,
                    comment: None
                }
            )
            .await,
            CommandResult::Blocked(AnnotationBlockReason::NoSubstantiveChanges)
        ));
        command(
            &displayed.revision,
            "approve",
            AnnotationIntent::ApproveUnchanged,
        )
        .await;
    }
    selection.variant = WorkflowVariant::Overview;
    let overview = acquire(&repo, user, &selection, &tab, &[]).await;
    let receipts = overview.editor.unwrap().review.unwrap().version_receipts;
    let state = repo
        .load_image_state(&overview.assignment.image_id)
        .await
        .unwrap();
    let mut wire = serde_json::to_value(receipts).unwrap();
    for receipt in wire.as_array_mut().unwrap() {
        let source = state.reviews.iter().find(|review| matches!(
            &review.target, ReviewTarget::AnnotationVersion { annotation_id, version }
                if receipt["annotationId"] == annotation_id.as_str() && receipt["version"] == *version
        )).unwrap();
        assert_eq!(receipt["timestamp"], source.timestamp.to_rfc3339());
        receipt["timestamp"] = "2026-01-01T12:00:00+00:00".into();
    }
    let fixture = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../labello-contract/fixtures/review-version-receipts.json"
    ));
    assert_eq!(
        wire,
        serde_json::from_str::<serde_json::Value>(fixture).unwrap()
    );
}

#[tokio::test]
async fn v3_draft_revert_clears_edit_with_original_absent_slot() {
    use labello_contract::review_work::{ReviewAction, ReviewChange};
    use labello_domain::{
        KeypointAnnotation, KeypointSpec, KeypointState, NormalizedPoint, SkeletonGeometry,
        SkeletonSpec,
    };
    let (_tmp, repo, task, users) =
        crate::assignment::tests::annotation_repo(1, &["author", "reviewer"]).await;
    let mut metadata = repo.load_dataset().await.unwrap();
    assert_eq!(metadata.schema_version, 3);
    for role in &mut metadata.role_assignments {
        role.roles.insert(DatasetRole::Reviewer);
    }
    metadata.tasks[0].annotation_type = AnnotationType::Skeleton;
    metadata.tasks[0].skeleton = Some(SkeletonSpec {
        keypoints: vec![
            KeypointSpec {
                name: "nose".into(),
                required: true,
            },
            KeypointSpec {
                name: "tail".into(),
                required: false,
            },
        ],
        edges: vec![],
        allow_hidden: false,
        allow_absent: true,
    });
    repo.save_dataset(&metadata).await.unwrap();
    let image = ImageId::from("img_0");
    repo.append_payload(
        &image,
        &Actor {
            user_id: users[0].clone(),
            role: DatasetRole::Annotator,
        },
        EventPayload::AnnotationVersionCreated {
            annotation: AnnotationVersion::native(
                "pose".into(),
                task.clone(),
                "person".into(),
                AnnotationType::Skeleton,
                AnnotationGeometry::Skeleton(SkeletonGeometry {
                    keypoints: vec![
                        KeypointAnnotation {
                            name: "nose".into(),
                            state: KeypointState::Visible,
                            point: Some(NormalizedPoint { x: 0.1, y: 0.2 }),
                        },
                        KeypointAnnotation {
                            name: "tail".into(),
                            state: KeypointState::Absent,
                            point: None,
                        },
                    ],
                }),
                users[0].clone(),
                labello_domain::now(),
            ),
            previous_version: None,
            reason: None,
        },
    )
    .await
    .unwrap();
    let mut selection = WorkflowSelection {
        task_id: task,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Objects,
    };
    submit_annotation_item(&repo, &users[0], &selection).await;
    selection.variant = WorkflowVariant::Overview;
    for (review, user) in [(false, &users[0]), (true, &users[1])] {
        if review {
            selection.kind = AssignmentKind::Review;
            selection.variant = WorkflowVariant::Objects;
        }
        let tab = Workspace("tab".into());
        let item = acquire(&repo, user, &selection, &tab, &[]).await;
        let lease = WorkspaceLease {
            workspace: &tab,
            generation: item.generation,
        };
        let source = &item.editor.as_ref().unwrap().annotations[0];
        let save = |geometry| {
            let edit = EditorChange::Edit {
                annotation_id: source.annotation_id.clone(),
                expected_version: source.version,
                geometry,
            };
            if review {
                AnnotationIntent::SaveReviewDraft {
                    changes: vec![ReviewChange::Annotation { change: edit }],
                    comment: None,
                }
            } else {
                AnnotationIntent::SaveDraft {
                    draft: AnnotationDraft::Overview {
                        changes: vec![edit],
                    },
                }
            }
        };
        let command = async |revision: &str, id: &str, intent: AnnotationIntent| {
            repo.annotation_command(
                None,
                user,
                context(&item.assignment),
                &lease,
                revision,
                id,
                &intent,
            )
            .await
            .unwrap()
        };
        let display = || repo.display_workspace_item(user, context(&item.assignment), &lease);
        let mut geometry = source.geometry.clone();
        let EditorGeometry::Pose { slots, .. } = &mut geometry else {
            panic!("expected pose")
        };
        assert!(matches!(slots[1], EditorSlot::Absent));
        slots[0] = EditorSlot::Positioned { x: 0.3, y: 0.4 };
        let before = repo.load_events(&image).await.unwrap();
        assert!(matches!(
            command(&item.revision, "gated", save(geometry.clone())).await,
            CommandResult::Blocked(AnnotationBlockReason::RequiresUpgradedDataset)
        ));
        assert_eq!(before, repo.load_events(&image).await.unwrap());
        let EditorGeometry::Pose { slots, .. } = &mut geometry else {
            unreachable!()
        };
        slots[1] = EditorSlot::Positioned { x: 0.5, y: 0.6 };
        assert!(matches!(
            command(&item.revision, "edit", save(geometry)).await,
            CommandResult::Committed(_)
        ));
        let edited = display().await.unwrap();
        assert!(matches!(
            command(&edited.revision, "revert", save(source.geometry.clone())).await,
            CommandResult::Committed(_)
        ));
        let reverted = display().await.unwrap();
        let editor = reverted.editor.unwrap();
        if review {
            let review = editor.review.unwrap();
            assert!(review.changes.is_empty());
            assert!(
                review
                    .operations
                    .iter()
                    .any(|o| matches!(o.action, ReviewAction::ApproveUnchanged)
                        && o.blocked.is_none())
            );
            assert!(matches!(
                command(
                    &reverted.revision,
                    "approve",
                    AnnotationIntent::ApproveUnchanged
                )
                .await,
                CommandResult::Reviewed(..)
            ));
        } else {
            assert!(
                matches!(editor.draft, Some(AnnotationDraft::Overview { changes }) if changes.is_empty())
            );
            assert!(matches!(
                command(
                    &reverted.revision,
                    "confirm",
                    AnnotationIntent::Confirm { changes: vec![] }
                )
                .await,
                CommandResult::Confirmed(..)
            ));
        }
    }
}

mod legacy_draft;
mod prefetch;

#[tokio::test]
async fn independent_overview_reviewer_can_finish_own_saved_correction() {
    use labello_contract::review_work::{ReviewAction, ReviewChange};
    let (_tmp, repo, task, users) =
        crate::assignment::tests::annotation_repo(1, &["author", "reviewer"]).await;
    let mut metadata = repo.load_dataset().await.unwrap();
    metadata.role_assignments[1]
        .roles
        .insert(DatasetRole::Reviewer);
    repo.save_dataset(&metadata).await.unwrap();
    let mut selection = WorkflowSelection {
        task_id: task,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    submit_annotation_item(&repo, &users[0], &selection).await;
    selection.kind = AssignmentKind::Review;
    let tab = Workspace("review-tab".into());
    let user = &users[1];
    let item = acquire(&repo, user, &selection, &tab, &[]).await;
    let lease = WorkspaceLease {
        workspace: &tab,
        generation: item.generation,
    };
    let changes = vec![ReviewChange::Annotation {
        change: EditorChange::Add {
            annotation_id: "missing".into(),
            class_id: "person".into(),
            geometry: EditorGeometry::Box {
                x: 0.1,
                y: 0.2,
                width: 0.3,
                height: 0.4,
            },
        },
    }];
    let command = async |revision: &str, id: &str, intent: AnnotationIntent| {
        repo.annotation_command(
            None,
            user,
            context(&item.assignment),
            &lease,
            revision,
            id,
            &intent,
        )
        .await
        .unwrap()
    };
    let display = || repo.display_workspace_item(user, context(&item.assignment), &lease);
    let mut revision = item.revision;
    for (id, intent) in [
        (
            "save",
            AnnotationIntent::SaveReviewDraft {
                changes: changes.clone(),
                comment: None,
            },
        ),
        ("reset", AnnotationIntent::ResetItem),
        (
            "save-again",
            AnnotationIntent::SaveReviewDraft {
                changes: changes.clone(),
                comment: None,
            },
        ),
    ] {
        command(&revision, id, intent).await;
        let state = repo
            .rebuild_image_state(&item.assignment.image_id)
            .await
            .unwrap();
        if id == "save" {
            // A sequence-current v4 projection has the contributor but no draft attribution.
            let mut cache = serde_json::to_value(&state).unwrap();
            cache["reviewProjectionVersion"] = 4.into();
            assert!(
                cache
                    .as_object_mut()
                    .unwrap()
                    .remove("overviewDraftContributors")
                    .is_some()
            );
            crate::fsjson::write_json_atomic(&repo.state_path(&item.assignment.image_id), &cache)
                .await
                .unwrap();
            let reloaded = repo
                .load_image_state(&item.assignment.image_id)
                .await
                .unwrap();
            assert_eq!(
                reloaded.review_projection_version,
                labello_domain::REVIEW_PROJECTION_VERSION
            );
            assert!(reloaded.workflow_held_review_allowed(
                &item.assignment.assignment_id,
                user,
                true
            ));
        }
        let captured = &state.workflow_assignments[&item.assignment.assignment_id];
        assert!(!captured.review_exception);
        assert!(state.workflow_contributors.contains(user));
        assert!(!state.workflow_independent_reviewer(
            &captured.item,
            captured.review_target.as_ref().unwrap(),
            user
        ));
        assert!(
            repo.has_independent_workflow_review(&metadata, user)
                .await
                .unwrap()
        );
        assert!(
            repo.workflow_availability(user, AssignmentKind::Review)
                .await
                .unwrap()
                .iter()
                .any(|entry| entry.selection == selection && entry.available)
        );
        let resumed = acquire(&repo, user, &selection, &tab, &[]).await;
        assert_eq!(
            resumed.assignment.assignment_id,
            item.assignment.assignment_id
        );
        let refreshed = display().await.unwrap();
        let review = refreshed.editor.unwrap().review.unwrap();
        assert!(!review.self_review_exception);
        if id != "reset" {
            assert!(
                review
                    .operations
                    .iter()
                    .any(|op| matches!(op.action, ReviewAction::SubmitCorrection)
                        && op.blocked.is_none())
            );
        }
        revision = refreshed.revision;
    }
    assert!(matches!(
        command(
            &revision,
            "submit",
            AnnotationIntent::SubmitCorrection {
                changes,
                comment: None
            }
        )
        .await,
        CommandResult::Reviewed(..) | CommandResult::Advanced(..)
    ));
}

#[tokio::test]
async fn displaced_fallback_counts_toward_prefetch_but_allows_independent_foreground_work() {
    let (_tmp, repo, task, users) =
        crate::assignment::tests::annotation_repo(3, &["reviewer", "peer"]).await;
    let mut metadata = repo.load_dataset().await.unwrap();
    metadata.preload_queue_size = 1;
    metadata.role_assignments[0]
        .roles
        .insert(DatasetRole::Reviewer);
    repo.save_dataset(&metadata).await.unwrap();
    let annotation = WorkflowSelection {
        task_id: task,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    let review = WorkflowSelection {
        kind: AssignmentKind::Review,
        ..annotation.clone()
    };
    let tab = Workspace("review-tab".into());
    let user = &users[0];
    submit_annotation_item(&repo, user, &annotation).await;
    submit_annotation_item(&repo, user, &annotation).await;
    let fallback = acquire(&repo, user, &review, &tab, &[]).await;
    assert!(
        fallback
            .editor
            .unwrap()
            .review
            .unwrap()
            .self_review_exception
    );
    let displayed = fallback.assignment.assignment_id;
    let ItemClaim::Claimed(reserved) = repo
        .acquire_workspace_item(user, &review, &tab, true, std::slice::from_ref(&displayed))
        .await
        .unwrap()
    else {
        panic!("expected an unseen fallback");
    };
    submit_annotation_item(&repo, &users[1], &annotation).await;

    let excluded = [displayed, reserved.assignment.assignment_id.clone()];
    let restarted = DatasetRepository::new(repo.root());
    for store in [&repo, &restarted] {
        for ids in [&excluded[..1], &excluded[..]] {
            assert!(matches!(
                store
                    .acquire_workspace_item(user, &review, &tab, true, ids)
                    .await
                    .unwrap(),
                ItemClaim::ReservationLimit
            ));
        }
    }
    assert!(matches!(
        repo.display_workspace_item(
            user,
            context(&reserved.assignment),
            &WorkspaceLease {
                workspace: &tab,
                generation: reserved.generation,
            },
        )
        .await,
        Err(StorageError::AssignmentConflict(_))
    ));
    let independent = acquire(&repo, user, &review, &tab, &[]).await;
    assert_ne!(
        independent.assignment.image_id,
        reserved.assignment.image_id
    );
    assert_ne!(
        independent.assignment.image_id,
        fallback.assignment.image_id
    );
    assert!(
        !independent
            .editor
            .unwrap()
            .review
            .unwrap()
            .self_review_exception
    );
}

#[tokio::test]
async fn shrinking_a_displaced_queue_keeps_the_visit_and_makes_room_for_independent_review() {
    let (_tmp, repo, task, users) =
        crate::assignment::tests::annotation_repo(4, &["reviewer", "peer"]).await;
    let (writer, mut config) = repo.config_writer().await.unwrap();
    config.preload_queue_size = 2;
    config.role_assignments[0]
        .roles
        .insert(DatasetRole::Reviewer);
    writer.commit(&config).await.unwrap();
    let annotation = WorkflowSelection {
        task_id: task,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    let review = WorkflowSelection {
        kind: AssignmentKind::Review,
        ..annotation.clone()
    };
    let user = &users[0];
    for _ in 0..3 {
        submit_annotation_item(&repo, user, &annotation).await;
    }
    let tab = Workspace("review-tab".into());
    let displayed = acquire(&repo, user, &review, &tab, &[]).await.assignment;
    let mut ids = vec![displayed.assignment_id.clone()];
    let mut reserved = Vec::new();
    for _ in 0..2 {
        let ItemClaim::Claimed(item) = repo
            .acquire_workspace_item(user, &review, &tab, true, &ids)
            .await
            .unwrap()
        else {
            panic!("expected an unseen fallback");
        };
        ids.push(item.assignment.assignment_id.clone());
        reserved.push(item.assignment);
    }
    let (writer, mut config) = repo.config_writer().await.unwrap();
    config.preload_queue_size = 1;
    writer.commit(&config).await.unwrap();
    submit_annotation_item(&repo, &users[1], &annotation).await;
    let repo = DatasetRepository::new(repo.root());
    let sibling = Workspace("next-tab".into());
    let next = acquire(&repo, user, &review, &sibling, &[]).await;
    assert!(!next.editor.unwrap().review.unwrap().self_review_exception);
    let status = async |a: &Assignment| {
        repo.rebuild_image_state(&a.image_id)
            .await
            .unwrap()
            .assignments
            .into_iter()
            .find(|other| other.assignment_id == a.assignment_id)
            .unwrap()
            .status
    };
    assert_eq!(status(&displayed).await, AssignmentStatus::Active);
    let states = [status(&reserved[0]).await, status(&reserved[1]).await];
    assert!(states.contains(&AssignmentStatus::Active));
    assert!(states.contains(&AssignmentStatus::Cancelled));
}

#[tokio::test]
async fn contribution_before_display_retires_the_unseen_independent_claim() {
    let (_tmp, repo, task, users) =
        crate::assignment::tests::annotation_repo(1, &["reviewer", "peer"]).await;
    let (writer, mut config) = repo.config_writer().await.unwrap();
    config.role_assignments[0]
        .roles
        .insert(DatasetRole::Reviewer);
    let mut second = config.tasks[0].clone();
    second.task_id = "second".into();
    second.review.workflow = labello_domain::ReviewWorkflow::None;
    config.tasks.push(second.clone());
    writer.commit(&config).await.unwrap();
    let mut annotation = WorkflowSelection {
        task_id: task,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    let review = WorkflowSelection {
        kind: AssignmentKind::Review,
        ..annotation.clone()
    };
    let user = &users[0];
    let tab = Workspace("review-tab".into());
    submit_annotation_item(&repo, &users[1], &annotation).await;
    let ItemClaim::Claimed(pending) = repo
        .acquire_workspace_item(user, &review, &tab, false, &[])
        .await
        .unwrap()
    else {
        panic!("expected an independent review");
    };
    assert!(
        !pending
            .editor
            .unwrap()
            .review
            .unwrap()
            .self_review_exception
    );
    annotation.task_id = second.task_id;
    submit_annotation_item(&repo, user, &annotation).await;
    let before = repo
        .load_events(&pending.assignment.image_id)
        .await
        .unwrap();
    for store in [&repo, &DatasetRepository::new(repo.root())] {
        let queues = store
            .role_queues(user, AssignmentKind::Review)
            .await
            .unwrap();
        let pass = queues
            .passes
            .iter()
            .find(|p| p.selection == review)
            .unwrap();
        assert!(pass.available);
        assert!(pass.reason.is_none());
        assert!(
            queues.opportunities.is_empty(),
            "the lease is still reserved"
        );
        assert_eq!(
            store
                .load_events(&pending.assignment.image_id)
                .await
                .unwrap(),
            before
        );
    }
    assert!(matches!(
        repo.display_workspace_item(
            user,
            context(&pending.assignment),
            &WorkspaceLease {
                workspace: &tab,
                generation: pending.generation
            }
        )
        .await,
        Err(StorageError::AssignmentConflict(_))
    ));
    let next = acquire(&repo, user, &review, &tab, &[]).await;
    assert_ne!(
        next.assignment.assignment_id,
        pending.assignment.assignment_id
    );
    assert!(next.editor.unwrap().review.unwrap().self_review_exception);
}

#[tokio::test]
async fn renaming_the_independent_task_does_not_unlock_self_review_elsewhere() {
    let (_tmp, repo, task, users) =
        crate::assignment::tests::annotation_repo(2, &["reviewer", "peer"]).await;
    let (writer, mut config) = repo.config_writer().await.unwrap();
    config.role_assignments[0]
        .roles
        .insert(DatasetRole::Reviewer);
    let mut second = config.tasks[0].clone();
    second.task_id = "second".into();
    second.name = "Second".into();
    config.tasks.push(second.clone());
    writer.commit(&config).await.unwrap();
    let mut selection = WorkflowSelection {
        task_id: task,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    let user = &users[0];
    let tab = Workspace("review-tab".into());
    submit_annotation_item(&repo, &users[1], &selection).await;
    let review = WorkflowSelection {
        kind: AssignmentKind::Review,
        ..selection.clone()
    };
    let held = acquire(&repo, user, &review, &tab, &[]).await;
    selection.task_id = second.task_id;
    let other = repo
        .claim_workflow_item(
            user,
            &selection,
            &[WorkflowItemRef {
                image_id: held.assignment.image_id.clone(),
                item: WorkflowItem::Overview,
            }],
        )
        .await
        .unwrap()
        .unwrap();
    assert_ne!(other.image_id, held.assignment.image_id);
    repo.display_workflow_item(user, context(&other))
        .await
        .unwrap();
    repo.apply_annotation_batch(user, context(&other), vec![], true)
        .await
        .unwrap();
    selection.kind = AssignmentKind::Review;

    let (writer, mut config) = repo.config_writer().await.unwrap();
    config.tasks[0].name.push_str(" renamed");
    writer.commit(&config).await.unwrap();
    let before = repo.load_events(&held.assignment.image_id).await.unwrap();
    let restarted = DatasetRepository::new(repo.root());
    for store in [&repo, &restarted] {
        assert!(!matches!(
            store
                .acquire_workspace_item(user, &selection, &tab, false, &[])
                .await
                .unwrap(),
            ItemClaim::Claimed(_)
        ));
        let queues = store
            .role_queues(user, AssignmentKind::Review)
            .await
            .unwrap();
        assert!(
            queues
                .passes
                .iter()
                .any(|p| p.selection == review && p.available)
        );
        assert!(
            queues
                .passes
                .iter()
                .any(|p| p.selection == selection && !p.available)
        );
        assert!(queues.opportunities.is_empty());
        assert_eq!(
            store.load_events(&held.assignment.image_id).await.unwrap(),
            before
        );
    }
    let fresh = acquire(&restarted, user, &review, &tab, &[]).await;
    assert_eq!(fresh.assignment.image_id, held.assignment.image_id);
    assert_ne!(
        fresh.assignment.assignment_id,
        held.assignment.assignment_id
    );
    assert!(!fresh.editor.unwrap().review.unwrap().self_review_exception);
}

#[tokio::test]
async fn overview_cap_counts_only_object_reservations_that_survive_acquisition() {
    for (rename, displayed, other_owner) in [
        (false, false, false),
        (true, true, false),
        (true, false, true),
        (true, false, false),
    ] {
        let (_tmp, repo, task, users) =
            crate::assignment::tests::annotation_repo(2, &["reviewer", "peer"]).await;
        let (writer, mut config) = repo.config_writer().await.unwrap();
        for grant in &mut config.role_assignments {
            grant.roles.insert(DatasetRole::Reviewer);
        }
        let mut second = config.tasks[0].clone();
        second.task_id = "second".into();
        second.name = "Second".into();
        config.tasks.push(second.clone());
        config.workflow_queue.max_pending_overviews = Some(1);
        writer.commit(&config).await.unwrap();
        let user = &users[0];
        let holder = if other_owner { &users[1] } else { user };
        let objects = WorkflowSelection {
            task_id: task.clone(),
            kind: AssignmentKind::Review,
            variant: WorkflowVariant::Objects,
        };
        let own = WorkflowSelection {
            task_id: second.task_id.clone(),
            kind: AssignmentKind::Review,
            variant: WorkflowVariant::Overview,
        };
        let submit_boxes = async |author: &UserId, image: &str| {
            seed(&repo, &task, author, image, "box").await;
            let mut annotation = WorkflowSelection {
                kind: AssignmentKind::Annotation,
                ..objects.clone()
            };
            submit_annotation_item(&repo, author, &annotation).await;
            annotation.variant = WorkflowVariant::Overview;
            submit_annotation_item(&repo, author, &annotation).await;
        };
        // Fill the cap before independent Objects work becomes available.
        submit_boxes(user, "img_0").await;
        let held = repo
            .claim_workflow_item_with_prefetch(holder, &objects, &[], true)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(held.image_id.as_str(), "img_0");
        if displayed {
            repo.display_workflow_item(holder, context(&held))
                .await
                .unwrap();
        }
        submit_boxes(&users[1], "img_1").await;
        submit_annotation_item(
            &repo,
            user,
            &WorkflowSelection {
                kind: AssignmentKind::Annotation,
                ..own.clone()
            },
        )
        .await;
        if rename {
            let (writer, mut config) = repo.config_writer().await.unwrap();
            config.tasks[0].name.push_str(" renamed");
            writer.commit(&config).await.unwrap();
        }
        let freed = rename && !displayed && !other_owner;
        let before = repo.load_events(&held.image_id).await.unwrap();
        let queues = repo
            .role_queues(user, AssignmentKind::Review)
            .await
            .unwrap();
        assert_eq!(
            queues
                .passes
                .iter()
                .find(|p| p.selection == own)
                .unwrap()
                .available,
            !freed
        );
        assert_eq!(repo.load_events(&held.image_id).await.unwrap(), before);
        let restarted = DatasetRepository::new(repo.root());
        let fallback = restarted
            .claim_workflow_item(user, &own, &[])
            .await
            .unwrap();
        assert_eq!(fallback.is_none(), freed);
        let next = restarted
            .claim_workflow_item(user, &objects, &[])
            .await
            .unwrap();
        assert_eq!(next.is_some_and(|a| a.image_id.as_str() == "img_1"), freed);
    }
}

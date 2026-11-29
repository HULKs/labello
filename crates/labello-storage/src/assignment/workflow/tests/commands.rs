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
        CommandResult::RequiresUpgradedDataset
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
        matches!(repo.annotation_command(&users[0],context(&a.assignment),&lease,&a.revision,"skip",&intent).await.unwrap(),CommandResult::Committed(replayed) if id==replayed)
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

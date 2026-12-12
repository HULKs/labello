use super::*;
use labello_domain::now;

fn annotation(task_id: TaskId) -> WorkflowSelection {
    WorkflowSelection {
        task_id,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    }
}

#[tokio::test]
async fn workers_in_distinct_queues_converge_then_fall_back_to_ordinary_work() {
    let (_temp, repo, task, users) =
        crate::assignment::tests::annotation_repo(35, &["first", "second"]).await;
    let mut metadata = repo.load_dataset().await.unwrap();
    metadata.tasks[0].review.workflow = ReviewWorkflow::None;
    let mut peer = metadata.tasks[0].clone();
    peer.task_id = "peer".into();
    metadata.tasks.push(peer.clone());
    repo.save_dataset(&metadata).await.unwrap();
    // ID order and both individual queues disagree. Only the last image needs
    // just two Overviews. All others still need object work in one queue.
    for i in 0..34 {
        let which = if i % 2 == 0 { &task } else { &peer.task_id };
        seed(&repo, which, &users[0], &format!("img_{i}"), "box").await;
    }
    let a = annotation(task.clone());
    let b = annotation(peer.task_id);
    let at = now();
    let mut plan = Schedule::new(&metadata, Some(&users[0]), at, false);
    for id in metadata.images.keys() {
        let state = repo.load_image_state(id).await.unwrap();
        plan.observe(&repo, &state).await.unwrap();
    }
    assert_eq!(plan.leading_count(), 32);
    let (a_claim, b_claim) = tokio::join!(
        repo.claim_workflow_item(&users[0], &a, &[]),
        repo.claim_workflow_item(&users[1], &b, &[])
    );
    let a_claim = a_claim.unwrap().unwrap();
    let b_claim = b_claim.unwrap().unwrap();
    assert_eq!(a_claim.image_id.as_str(), "img_34");
    assert_eq!(a_claim.image_id, b_claim.image_id);
    for (user, claim) in users.iter().zip([a_claim, b_claim]) {
        repo.display_workflow_item(user, context(&claim))
            .await
            .unwrap();
        repo.apply_annotation_batch(user, context(&claim), vec![], true)
            .await
            .unwrap();
    }
    let complete = repo.load_image_state(&"img_34".into()).await.unwrap();
    let events = repo.load_events(&complete.image_id).await.unwrap();
    assert!(metadata.tasks.iter().all(|t| {
        t.annotation_type
            .kind()
            .completion_evidence(&complete, t, &events)
    }));
    let next = repo
        .claim_workflow_item(&users[0], &a, &[])
        .await
        .unwrap()
        .unwrap();
    assert_ne!(next.image_id, complete.image_id);
}

#[tokio::test]
async fn object_review_preserves_an_independent_overview_when_possible() {
    let (_temp, repo, task, users) =
        crate::assignment::tests::annotation_repo(2, &["author", "worker", "peer"]).await;
    let mut metadata = repo.load_dataset().await.unwrap();
    for a in &mut metadata.role_assignments[1..] {
        a.roles.insert(DatasetRole::Reviewer);
    }
    repo.save_dataset(&metadata).await.unwrap();
    for (i, author) in [&users[2], &users[0]].into_iter().enumerate() {
        let id = format!("img_{i}");
        seed(&repo, &task, author, &id, "box").await;
        repo.append_payload(
            &id.into(),
            &Actor {
                user_id: author.clone(),
                role: DatasetRole::Annotator,
            },
            EventPayload::TaskStateChanged {
                task_state: TaskState {
                    task_id: task.clone(),
                    status: TaskStatus::Submitted,
                    completed_by: Some(author.clone()),
                    ..TaskState::new(task.clone(), now())
                },
            },
        )
        .await
        .unwrap();
    }
    let selection = WorkflowSelection {
        task_id: task,
        kind: AssignmentKind::Review,
        variant: WorkflowVariant::Objects,
    };
    let first = repo
        .claim_workflow_item(&users[1], &selection, &[])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(first.image_id.as_str(), "img_1");
    approve_item(&repo, &users[1], &first).await;
    let other = repo
        .claim_workflow_item(&users[1], &selection, &[])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        other.image_id.as_str(),
        "img_0",
        "advisory ranking cannot deny eligible fallback"
    );
}

#[tokio::test]
async fn periodically_promote_old_work_without_counting_a_retry() {
    let (_temp, repo, task, users) =
        crate::assignment::tests::annotation_repo(2, &["author"]).await;
    let mut metadata = repo.load_dataset().await.unwrap();
    let mut peer = metadata.tasks[0].clone();
    peer.task_id = "peer".into();
    metadata.tasks.push(peer.clone());
    repo.save_dataset(&metadata).await.unwrap();
    let stamp = now() - std::time::Duration::from_secs(86400);
    seed(&repo, &peer.task_id, &users[0], "img_1", "box").await;
    repo.append_payload(
        &"img_1".into(),
        &Actor {
            user_id: users[0].clone(),
            role: DatasetRole::Annotator,
        },
        EventPayload::TaskStateChanged {
            task_state: TaskState::new(task.clone(), stamp),
        },
    )
    .await
    .unwrap();
    repo.scheduled_claims
        .store(31, std::sync::atomic::Ordering::Relaxed);
    let selection = annotation(task);
    let a = repo
        .claim_workflow_item(&users[0], &selection, &[])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(a.image_id.as_str(), "img_1");
    let retry = repo
        .claim_workflow_item(&users[0], &selection, &[])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(a.assignment_id, retry.assignment_id);
    assert_eq!(
        repo.scheduled_claims
            .load(std::sync::atomic::Ordering::Relaxed),
        32
    );
}

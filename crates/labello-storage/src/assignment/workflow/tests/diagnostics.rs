use super::*;
use labello_contract::queue_diagnostics::{QueueDiagnostics, QueueDiagnosticsSample};
use labello_domain::ImagesIndex;

async fn sample(repo: &DatasetRepository) -> QueueDiagnosticsSample {
    crate::progress::tests::ready(repo).await;
    let QueueDiagnostics::Ready { sample } = repo.queue_diagnostics() else {
        panic!("warm diagnostics expected");
    };
    sample
}

#[tokio::test]
async fn queue_diagnostics_reserve_an_independent_overview_and_preserve_fallback() {
    let (_temp, repo, task, users) =
        crate::assignment::tests::annotation_repo(1, &["author", "reviewer", "other"]).await;
    let mut metadata = repo.load_dataset().await.unwrap();
    let id = ImageId::from("img_0");
    seed(&repo, &task, &users[0], id.as_str(), "a").await;
    let selection = |kind, variant| WorkflowSelection {
        task_id: task.clone(),
        kind,
        variant,
    };
    for variant in [WorkflowVariant::Objects, WorkflowVariant::Overview] {
        let item = repo
            .claim_workflow_item(
                &users[0],
                &selection(AssignmentKind::Annotation, variant),
                &[],
            )
            .await
            .unwrap()
            .unwrap();
        repo.display_workflow_item(&users[0], context(&item))
            .await
            .unwrap();
        repo.apply_annotation_batch(&users[0], context(&item), vec![], true)
            .await
            .unwrap();
        if variant == WorkflowVariant::Objects {
            let counts = sample(&repo).await;
            assert_eq!(counts.awaiting_overview_images, 1);
            assert!(counts.oldest_eligible_seconds.is_some());
            assert!(counts.oldest_overview_seconds.is_some());
            assert!(counts.oldest_review_seconds.is_none());
            assert_eq!(counts.no_independent_reviewer_images, 0);
        }
    }
    let before = repo.load_events(&id).await.unwrap();
    let counts = sample(&repo).await;
    assert_eq!(counts.configured_reviewers, 0);
    assert_eq!(counts.awaiting_overview_images, 0);
    assert_eq!(counts.awaiting_review_images, 1);
    assert_eq!(counts.review_capacity_blocked_images, 1);
    assert!(counts.oldest_eligible_seconds.is_none());
    assert_eq!(counts.review_only_images, 1);
    assert_eq!(counts.one_workflow_remaining, 1);
    assert_eq!(counts.last_review_images, 1);
    assert_eq!(counts.no_independent_reviewer_images, 1);
    assert!(counts.oldest_overview_seconds.is_none());
    assert!(counts.oldest_review_seconds.is_some());
    for (index, blocked) in [(0, 1), (1, 1), (2, 0)] {
        metadata.role_assignments[index]
            .roles
            .insert(DatasetRole::Reviewer);
        repo.save_dataset(&metadata).await.unwrap();
        let counts = sample(&repo).await;
        assert_eq!(counts.configured_reviewers, (index + 1) as u32);
        assert_eq!(counts.no_independent_reviewer_images, blocked);
        assert_eq!(counts.review_capacity_blocked_images, blocked);
        assert_eq!(counts.oldest_eligible_seconds.is_some(), index >= 1);
        assert_eq!(counts.observed_displays, 2);
    }
    assert_eq!(repo.load_events(&id).await.unwrap(), before);
    repo.reset_event_load_count();
    for _ in 0..5 {
        assert_eq!(sample(&repo).await.no_independent_reviewer_images, 0);
    }
    assert_eq!(repo.event_load_count(), 0);

    let review = |variant| selection(AssignmentKind::Review, variant);
    let item = repo
        .claim_workflow_item(&users[1], &review(WorkflowVariant::Objects), &[])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        sample(&repo).await.observed_displays,
        2,
        "prefetch is not a display"
    );
    approve_item(&repo, &users[1], &item).await;
    let counts = sample(&repo).await;
    assert_eq!(counts.no_independent_reviewer_images, 0);
    assert!(counts.oldest_overview_seconds.is_some());
    metadata.role_assignments[2]
        .roles
        .remove(&DatasetRole::Reviewer);
    repo.save_dataset(&metadata).await.unwrap();
    assert_eq!(sample(&repo).await.no_independent_reviewer_images, 1);
    let overview = repo
        .claim_workflow_item(&users[1], &review(WorkflowVariant::Overview), &[])
        .await
        .unwrap()
        .unwrap();
    let state = approve_item(&repo, &users[1], &overview).await;
    assert!(state.workflow_assignments[&overview.assignment_id].review_exception);
    let counts = sample(&repo).await;
    assert_eq!(counts.complete_images, 1);
    assert_eq!(counts.awaiting_overview_images, 0);
    assert_eq!(counts.awaiting_review_images, 0);
    assert!(counts.median_assignment_to_completion_seconds.is_some());
    assert!(counts.oldest_eligible_seconds.is_none());
    assert_eq!(counts.timed_completions, 1);
    assert_eq!(counts.completed_today_utc, 1);
    assert!(counts.mean_completion_seconds.is_some());
    assert_eq!(counts.no_independent_reviewer_images, 0);
    assert!(counts.oldest_overview_seconds.is_none());
    assert!(counts.oldest_review_seconds.is_none());
    repo.save_images_index(&ImagesIndex::default())
        .await
        .unwrap();
    let counts = sample(&repo).await;
    assert_eq!(counts.observed_displays, 0);
    assert_eq!(counts.timed_completions, 0);
    assert_eq!(counts.mean_completion_seconds, None);
    assert_eq!(counts.median_assignment_to_completion_seconds, None);
}

#[tokio::test]
async fn queue_diagnostics_and_claims_share_capacity_across_submitted_workflows() {
    let (_temp, repo, task, users) =
        crate::assignment::tests::annotation_repo(2, &["a", "b", "c", "d"]).await;
    let mut metadata = repo.load_dataset().await.unwrap();
    let mut peer = metadata.tasks[0].clone();
    peer.task_id = "second".into();
    metadata.tasks.push(peer.clone());
    repo.save_dataset(&metadata).await.unwrap();
    for (image, other, author) in [("img_0", "img_1", &users[0]), ("img_1", "img_0", &users[3])] {
        seed(&repo, &task, author, image, "box").await;
        for (task_id, variant) in [
            (task.clone(), WorkflowVariant::Objects),
            (task.clone(), WorkflowVariant::Overview),
            (peer.task_id.clone(), WorkflowVariant::Overview),
        ] {
            let item = repo
                .claim_workflow_item(
                    author,
                    &WorkflowSelection {
                        task_id,
                        variant,
                        kind: AssignmentKind::Annotation,
                    },
                    &[WorkflowItemRef {
                        image_id: other.into(),
                        item: WorkflowItem::Overview,
                    }],
                )
                .await
                .unwrap()
                .unwrap();
            assert_eq!(item.image_id.as_str(), image);
            repo.display_workflow_item(author, context(&item))
                .await
                .unwrap();
            repo.apply_annotation_batch(author, context(&item), vec![], true)
                .await
                .unwrap();
        }
    }

    // A cannot review their own Object. B and C are both needed for
    // img_0's Overviews, while A can review D's Object on img_1.
    for (count, blocked) in [(2, 2), (3, 1), (4, 0), (3, 1)] {
        for (i, grant) in metadata.role_assignments.iter_mut().enumerate() {
            if i < count {
                grant.roles.insert(DatasetRole::Reviewer);
            } else {
                grant.roles.remove(&DatasetRole::Reviewer);
            }
        }
        repo.save_dataset(&metadata).await.unwrap();
        let counts = sample(&repo).await;
        assert_eq!(counts.awaiting_review_images, 2);
        assert_eq!(counts.last_review_images, 0);
        assert_eq!(counts.review_capacity_blocked_images, blocked);
    }
    let item = repo
        .claim_workflow_item(
            &users[1],
            &WorkflowSelection {
                task_id: task,
                variant: WorkflowVariant::Objects,
                kind: AssignmentKind::Review,
            },
            &[],
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(item.image_id.as_str(), "img_1");
}

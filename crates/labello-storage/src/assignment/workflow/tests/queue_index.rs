use super::*;
use std::sync::Arc;

// A fresh reader has no live polling projections, so queues_at takes the
// uncached policy path over exactly the same state and scheduling inputs.
async fn check_against_scan(repo: &DatasetRepository, user: &UserId) -> RoleQueues {
    let metadata = repo.load_dataset().await.unwrap();
    let mut states = Vec::new();
    for image in metadata.images.keys() {
        states.push(Arc::new(repo.load_image_state(image).await.unwrap()));
    }
    let reference = DatasetRepository::new(repo.root());
    let ordering = std::sync::atomic::Ordering::Relaxed;
    reference
        .scheduled_claims
        .store(repo.scheduled_claims.load(ordering), ordering);
    let expected = reference
        .queues_at::<true>(
            &metadata,
            &mut states,
            AssignmentKind::Annotation,
            Some(user),
            labello_domain::now(),
            false,
        )
        .await
        .unwrap();
    let picker = repo
        .workflow_availability(user, AssignmentKind::Annotation)
        .await
        .unwrap();
    assert_eq!(picker, expected.passes);
    let actual = repo
        .role_queues(user, AssignmentKind::Annotation)
        .await
        .unwrap();
    assert_eq!(actual.passes, expected.passes);
    assert_eq!(actual.switch_dwell, expected.switch_dwell);
    assert_eq!(actual.opportunities.len(), expected.opportunities.len());
    for ((score, row), (expected_score, expected_row)) in
        actual.opportunities.iter().zip(expected.opportunities)
    {
        assert_eq!(*score, expected_score);
        assert_eq!(
            serde_json::to_value(row).unwrap(),
            serde_json::to_value(expected_row).unwrap()
        );
    }
    actual
}

fn row(repo: &DatasetRepository, image: &str) -> availability::AnnotationRow {
    let projection = repo.polling_images.lock()[&ImageId::from(image)].clone();
    projection
        .schedule
        .lock()
        .as_ref()
        .unwrap()
        .annotation
        .clone()
        .unwrap()
}

#[tokio::test]
async fn shared_annotation_rows_preserve_personal_ranks_counts_and_invalidations() {
    let (_temp, repo, task, users) =
        crate::assignment::tests::annotation_repo(40, &["worker", "peer"]).await;
    let mut metadata = repo.load_dataset().await.unwrap();
    metadata.role_assignments[1]
        .roles
        .insert(DatasetRole::Reviewer);
    repo.save_dataset(&metadata).await.unwrap();
    for i in 0..12 {
        seed(&repo, &task, &users[0], &format!("img_{i}"), "a").await;
    }
    let worker = check_against_scan(&repo, &users[0]).await;
    let before = row(&repo, "img_0");
    let untouched = row(&repo, "img_39");
    let peer = check_against_scan(&repo, &users[1]).await;
    assert!(Arc::ptr_eq(&before, &row(&repo, "img_0")));
    assert_ne!(worker.opportunities[0].0, peer.opportunities[0].0);
    seed(&repo, &task, &users[0], "img_0", "b").await;
    check_against_scan(&repo, &users[1]).await;
    assert!(!Arc::ptr_eq(&before, &row(&repo, "img_0")));
    assert!(Arc::ptr_eq(&untouched, &row(&repo, "img_39")));

    let mut other = metadata.tasks[0].clone();
    other.task_id = "second".into();
    other.review.workflow = ReviewWorkflow::None;
    metadata.tasks.insert(0, other);
    metadata.workflow_queue.max_pending_overviews = Some(1);
    repo.save_dataset(&metadata).await.unwrap();
    check_against_scan(&repo, &users[0]).await;
    assert!(!Arc::ptr_eq(&untouched, &row(&repo, "img_39")));
    let selection = WorkflowSelection {
        task_id: task,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Objects,
    };
    let held = repo
        .claim_workflow_item(&users[0], &selection, &[])
        .await
        .unwrap()
        .unwrap();
    repo.display_workflow_item(&users[0], context(&held))
        .await
        .unwrap();
    check_against_scan(&repo, &users[0]).await;
    check_against_scan(&repo, &users[1]).await;
    let mut index = repo.load_images_index().await.unwrap();
    index
        .images_by_hash
        .retain(|_, r| r.image_id.as_str() != "img_39");
    repo.save_images_index(&index).await.unwrap();
    check_against_scan(&repo, &users[1]).await;
    assert!(
        !repo
            .polling_images
            .lock()
            .contains_key(&ImageId::from("img_39"))
    );
}

#[tokio::test]
async fn one_remaining_lease_is_only_available_to_its_owner() {
    let (_temp, repo, task, users) =
        crate::assignment::tests::annotation_repo(1, &["a", "b"]).await;
    check_against_scan(&repo, &users[1]).await;
    let selection = WorkflowSelection {
        task_id: task,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    repo.claim_workflow_item(&users[0], &selection, &[])
        .await
        .unwrap()
        .unwrap();
    let owner = check_against_scan(&repo, &users[0]).await;
    let other = check_against_scan(&repo, &users[1]).await;
    assert!(
        owner
            .passes
            .iter()
            .any(|p| p.selection == selection && p.available)
    );
    assert!(!other.passes.iter().any(|p| p.available));
    assert!(owner.opportunities.is_empty() && other.opportunities.is_empty());
}

#[tokio::test]
async fn warm_catalog_tracks_same_id_replacement_and_grant_revocation() {
    let (_temp, repo, task, users) =
        crate::assignment::tests::annotation_repo(2, &["worker", "admin"]).await;
    let original = repo.load_workflow_dataset().await.unwrap();
    let other = repo.clone().load_workflow_dataset().await.unwrap();
    assert!(Arc::ptr_eq(&original, &other));
    let mut index = repo.load_images_index().await.unwrap();
    let image = index.images_by_hash.values_mut().next().unwrap();
    let id = image.image_id.clone();
    image.file_name = "updated.png".into();
    repo.save_images_index(&index).await.unwrap();
    assert_eq!(
        repo.load_image_record(&id).await.unwrap().file_name,
        "updated.png"
    );
    let replaced = repo.load_workflow_dataset().await.unwrap();
    assert_ne!(original.images[&id], replaced.images[&id]);
    assert_eq!(
        repo.load_image_record(&id).await.unwrap(),
        replaced.images[&id]
    );
    assert_eq!(replaced.images[&id].file_name, "updated.png");

    check_against_scan(&repo, &users[0]).await;
    let mut config = repo.load_dataset_config().await.unwrap();
    config
        .role_assignments
        .retain(|grant| grant.user_id != users[0]);
    repo.save_dataset(&config).await.unwrap();
    let selection = WorkflowSelection {
        task_id: task,
        kind: AssignmentKind::Annotation,
        variant: WorkflowVariant::Overview,
    };
    assert!(matches!(
        repo.role_queues(&users[0], AssignmentKind::Annotation)
            .await,
        Err(StorageError::Domain(
            labello_domain::DomainError::MissingRole { .. }
        ))
    ));
    assert!(matches!(
        repo.claim_workflow_item(&users[0], &selection, &[]).await,
        Err(StorageError::Domain(
            labello_domain::DomainError::MissingRole { .. }
        ))
    ));
    assert_eq!(
        *repo.load_workflow_dataset().await.unwrap(),
        repo.load_dataset().await.unwrap()
    );
}

#[tokio::test]
async fn picker_does_not_rank_or_hide_later_opportunities() {
    let (_temp, repo, _, users) = crate::assignment::tests::annotation_repo(4, &["worker"]).await;
    let passes = repo
        .workflow_availability(&users[0], AssignmentKind::Annotation)
        .await
        .unwrap();
    let ranked = || {
        repo.polling_images.lock()[&ImageId::from("img_0")]
            .schedule
            .lock()
            .as_ref()
            .unwrap()
            .ranked
    };
    assert!(!ranked());
    let queues = repo
        .role_queues(&users[0], AssignmentKind::Annotation)
        .await
        .unwrap();
    assert!(ranked());
    assert_eq!(passes, queues.passes);
    assert_eq!(queues.opportunities[0].1.available_images, 4);
}

#[tokio::test]
async fn picker_between_claim_scan_and_queue_choices_preserves_suggestions() {
    let (_temp, repo, _, users) = crate::assignment::tests::annotation_repo(1, &["worker"]).await;
    let metadata = repo.load_workflow_dataset().await.unwrap();
    let state = repo
        .workflow_polling_state(&ImageId::from("img_0"), metadata.bounding_box_visibility)
        .await
        .unwrap();
    // A claim scan has ranked the image, without yet building pass rows.
    let mut schedule = Schedule::new(&metadata, Some(&users[0]), labello_domain::now(), false);
    schedule.observe(&repo, &state).await.unwrap().unwrap();
    let queues = check_against_scan(&repo, &users[0]).await;
    assert_eq!(queues.opportunities.len(), 1);
}

#[tokio::test]
async fn daily_refresh_rereads_only_changed_histories_and_primes_the_grid() {
    use labello_contract::inspection::InspectionQuery;
    let (_temp, repo, task, users) =
        crate::assignment::tests::annotation_repo(4, &["worker"]).await;
    let window = labello_domain::UtcActivityWindow::containing(labello_domain::now());
    seed(&repo, &task, &users[0], "img_0", "a").await;
    repo.daily_activity(&users[0], window).await.unwrap();
    seed(&repo, &task, &users[0], "img_1", "b").await;
    repo.reset_event_load_count();
    repo.daily_activity(&users[0], window).await.unwrap();
    assert_eq!(repo.event_load_count(), 1);
    let config = repo.load_dataset_config().await.unwrap();
    let query = InspectionQuery {
        navigator: true,
        layout: true,
        actor: Some(users[0].to_string()),
        ..Default::default()
    };
    let grid = repo
        .ordered_inspection(&config, query.clone(), false)
        .await
        .unwrap();
    assert_eq!(grid.items.len(), 2);
    assert_eq!(repo.event_load_count(), 1);
    seed(&repo, &task, &users[0], "img_2", "c").await;
    repo.reset_event_load_count();
    repo.daily_activity(&users[0], window).await.unwrap();
    let updated = repo
        .ordered_inspection(&config, query, false)
        .await
        .unwrap();
    assert_eq!(updated.items.len(), 3);
    assert_ne!(grid.generation, updated.generation);
    assert_eq!(repo.event_load_count(), 1);
}

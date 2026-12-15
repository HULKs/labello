use super::*;
use labello_domain::{WorkflowSelection, WorkflowVariant};

async fn open_review_with_overlapping_boxes(
    ids: &[&str],
    overlap_guide: bool,
) -> (Fixture, Assignment) {
    let f = submitted_review_fixture(true).await;
    let repo = &f.repository;
    let mut metadata = repo.load_dataset_config().await.unwrap();
    let mut other = metadata.task(&f.guide_task_id).unwrap().clone();
    other.task_id = "other".into();
    other.name = "Other boxes".into();
    metadata.tasks.push(other.clone());
    repo.save_dataset(&metadata).await.unwrap();
    let review = repo
        .assign_next_image(&f.reviewers[0], &f.task_id, AssignmentKind::Review)
        .await
        .unwrap()
        .unwrap();
    let state = repo.load_image_state(&f.image_id).await.unwrap();
    let geometry = if overlap_guide {
        state
            .current_annotation(&f.targets[0].guide_annotation_id)
            .unwrap()
            .geometry
            .clone()
    } else {
        AnnotationGeometry::BoundingBox(BoundingBox {
            x: 0.8,
            y: 0.8,
            width: 0.1,
            height: 0.1,
        })
    };
    for &id in ids {
        repo.append_payload(
            &f.image_id,
            &Actor {
                user_id: f.annotator.clone(),
                role: DatasetRole::Annotator,
            },
            EventPayload::AnnotationVersionCreated {
                annotation: AnnotationVersion::native(
                    id.into(),
                    other.task_id.clone(),
                    other.class_ids[0].clone(),
                    AnnotationType::BoundingBox,
                    geometry.clone(),
                    f.annotator.clone(),
                    labello_domain::now(),
                ),
                previous_version: None,
                reason: None,
            },
        )
        .await
        .unwrap();
    }
    let changed = repo.load_image_state(&f.image_id).await.unwrap();
    let captured = &changed.review_assignment_contexts[&review.assignment_id];
    assert_ne!(
        captured.target_fingerprint,
        changed.review_target_fingerprint(&captured.task)
    );
    assert_eq!(
        captured.targets,
        changed.review_targets(&captured.task).unwrap()
    );
    assert_eq!(changed.review_round(&f.task_id), Some(&captured.round));
    (f, review)
}

#[tokio::test]
async fn cutover_keeps_pending_review_after_unrelated_box_overlap() {
    let (f, review) = open_review_with_overlapping_boxes(&["other_a", "other_b"], false).await;
    let repo = &f.repository;
    let before = repo.load_image_state(&f.image_id).await.unwrap();
    let config = repo.load_dataset_config().await.unwrap();
    let prefix = std::fs::read(repo.events_path(&f.image_id)).unwrap();
    let events = repo.load_events(&f.image_id).await.unwrap();
    assert!(before.plan_cutover(&config.tasks, &[]).is_err());
    let mut changed = before.clone();
    changed
        .annotations
        .get_mut(&f.targets[0].guide_annotation_id)
        .unwrap()
        .last_mut()
        .unwrap()
        .version += 1;
    assert!(changed.plan_cutover(&config.tasks, &events).is_err());
    let mut changed = config.tasks.clone();
    changed
        .iter_mut()
        .find(|t| t.task_id == f.task_id)
        .unwrap()
        .name
        .push_str(" renamed");
    assert!(before.plan_cutover(&changed, &events).is_err());
    let upgraded = conversion::upgrade(&f).await;
    upgraded.upgrade_v4().await.unwrap();
    let state = upgraded.load_image_state(&f.image_id).await.unwrap();
    assert!(
        std::fs::read(upgraded.events_path(&f.image_id))
            .unwrap()
            .starts_with(&prefix)
    );
    assert_eq!(state.current_sequence, before.current_sequence + 1);
    assert_eq!(state.annotations, before.annotations);
    assert_eq!(state.reviews, before.reviews);
    assert_eq!(state.review_rounds, before.review_rounds);
    assert_eq!(
        state.effective_review_outcome(config.task(&f.task_id).unwrap()),
        before.effective_review_outcome(config.task(&f.task_id).unwrap())
    );
    let pass = state.pending_cutover_review(&f.task_id).unwrap();
    assert_eq!(pass.assignment, review.assignment_id);
    assert_eq!(
        pass.targets,
        before.review_assignment_contexts[&review.assignment_id]
            .targets
            .iter()
            .cloned()
            .collect()
    );
    assert!(pass.replaces.is_empty());
    let item = upgraded
        .claim_workflow_item(
            &f.reviewers[1],
            &WorkflowSelection {
                task_id: f.task_id.clone(),
                kind: AssignmentKind::Review,
                variant: WorkflowVariant::Objects,
            },
            &[],
        )
        .await
        .unwrap()
        .unwrap();
    upgraded
        .display_workflow_item(&f.reviewers[1], context(&item))
        .await
        .unwrap();
}

#[tokio::test]
async fn cutover_rejects_changed_guide_visibility_even_with_the_same_targets() {
    for id in ["aa_first", "zz_last"] {
        let (f, _) = open_review_with_overlapping_boxes(&[id], true).await;
        let repo = &f.repository;
        let state = repo.load_image_state(&f.image_id).await.unwrap();
        let config = repo.load_dataset_config().await.unwrap();
        let events = repo.load_events(&f.image_id).await.unwrap();
        assert!(state.plan_cutover(&config.tasks, &events).is_err());
    }
}

#[tokio::test]
async fn cutover_keeps_decided_targets_after_unrelated_box_overlap() {
    use labello_domain::{ReviewRecord, TaskOutcome};
    let (f, review) = open_review_with_overlapping_boxes(&["other_a", "other_b"], false).await;
    let repo = &f.repository;
    let original = repo.load_image_state(&f.image_id).await.unwrap();
    let actor = Actor {
        user_id: f.reviewers[1].clone(),
        role: DatasetRole::Reviewer,
    };
    // A peer completed the pass while the old assignment remained in history.
    for target in &original.review_assignment_contexts[&review.assignment_id].targets {
        repo.append_payload(
            &f.image_id,
            &actor,
            EventPayload::ReviewRecorded {
                review: ReviewRecord {
                    review_id: ReviewId::generate(),
                    target: target.clone(),
                    reviewer_user_id: actor.user_id.clone(),
                    decision: ReviewDecision::Approved,
                    timestamp: labello_domain::now(),
                    comment: None,
                },
            },
        )
        .await
        .unwrap();
    }
    let mut task_state = original.task_states[&f.task_id].clone();
    task_state.status = TaskStatus::Completed;
    task_state.outcome = Some(TaskOutcome::Approved);
    task_state.completed_by = Some(actor.user_id.clone());
    task_state.updated_at = labello_domain::now();
    task_state.completed_at = Some(task_state.updated_at);
    repo.append_payload(
        &f.image_id,
        &actor,
        EventPayload::TaskStateChanged { task_state },
    )
    .await
    .unwrap();
    let before = repo.load_image_state(&f.image_id).await.unwrap();
    let upgraded = conversion::upgrade(&f).await;
    let after = upgraded.load_image_state(&f.image_id).await.unwrap();
    assert_eq!(after.reviews, before.reviews);
    assert_eq!(after.task_states, before.task_states);
    assert!(
        after.cutover_work.as_ref().unwrap().reviews[&f.task_id]
            .targets
            .is_empty()
    );
    assert!(!after.review_work_eligible(&f.task_id));
}

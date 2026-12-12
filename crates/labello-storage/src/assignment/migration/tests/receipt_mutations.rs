use super::*;
use labello_domain::{
    CorrectionId, MigrationReviewCorrection, ReviewCorrectionChange as Change,
    ReviewCorrectionSubmission, WorkflowSelection, WorkflowVariant,
};

fn copy_dataset(source: &std::path::Path) -> tempfile::TempDir {
    let dest = tempfile::tempdir().unwrap();
    for entry in walkdir::WalkDir::new(source) {
        let entry = entry.unwrap();
        let target = dest.path().join(entry.path().strip_prefix(source).unwrap());
        if entry.file_type().is_dir() {
            std::fs::create_dir_all(target).unwrap();
        } else {
            std::fs::copy(entry.path(), target).unwrap();
        }
    }
    dest
}

fn variants(changes: &[Change], before: &ImageState, task: &TaskId) -> Vec<Vec<Change>> {
    let mut variants = vec![changes.to_vec()];
    for (i, change) in changes.iter().enumerate() {
        let mut drop = changes.to_vec();
        drop.remove(i);
        variants.push(drop);
        let mut duplicate = changes.to_vec();
        duplicate.push(change.clone());
        variants.push(duplicate);
        let targets = &before.migration_target_sets[task].targets;
        let (id, version) = match change {
            Change::MigrationObject {
                object_group_id,
                expected_disposition_version,
                ..
            } => {
                let target = before.migration_target(task, object_group_id).unwrap();
                for v in [
                    expected_disposition_version - 1,
                    expected_disposition_version + 1,
                ] {
                    let mut bumped = changes.to_vec();
                    let Change::MigrationObject {
                        expected_disposition_version,
                        ..
                    } = &mut bumped[i]
                    else {
                        unreachable!()
                    };
                    *expected_disposition_version = v;
                    variants.push(bumped);
                }
                if let Some(other) = targets
                    .iter()
                    .find(|t| t.object_group_id != *object_group_id)
                {
                    let mut sibling = changes.to_vec();
                    let Change::MigrationObject {
                        object_group_id, ..
                    } = &mut sibling[i]
                    else {
                        unreachable!()
                    };
                    *object_group_id = other.object_group_id.clone();
                    variants.push(sibling);
                }
                let id = &target.reserved_skeleton_annotation_id;
                (id, before.current_annotation(id).map_or(1, |a| a.version))
            }
            Change::Add { annotation_id, .. } => {
                let mut sibling = changes.to_vec();
                let Change::Add {
                    annotation_id: other_id,
                    ..
                } = &mut sibling[i]
                else {
                    unreachable!()
                };
                *other_id = targets[0].guide_annotation_id.clone();
                variants.push(sibling);
                (annotation_id, 1)
            }
            Change::Edit {
                annotation_id,
                expected_version,
                ..
            }
            | Change::Remove {
                annotation_id,
                expected_version,
            } => {
                for version in [expected_version - 1, expected_version + 1] {
                    let mut bumped = changes.to_vec();
                    match &mut bumped[i] {
                        Change::Edit {
                            expected_version, ..
                        }
                        | Change::Remove {
                            expected_version, ..
                        } => *expected_version = version,
                        _ => unreachable!(),
                    }
                    variants.push(bumped);
                }
                let mut sibling = changes.to_vec();
                match &mut sibling[i] {
                    Change::Edit { annotation_id, .. } | Change::Remove { annotation_id, .. } => {
                        *annotation_id = targets[0].reserved_skeleton_annotation_id.clone();
                    }
                    _ => unreachable!(),
                }
                variants.push(sibling);
                (annotation_id, *expected_version)
            }
        };
        for replacement in [
            Change::Edit {
                annotation_id: id.clone(),
                expected_version: version,
                geometry: AnnotationGeometry::Skeleton(skeleton(0.9)),
            },
            Change::Remove {
                annotation_id: id.clone(),
                expected_version: version,
            },
            Change::MigrationObject {
                object_group_id: targets[0].object_group_id.clone(),
                expected_disposition_version: before.migration_dispositions[task]
                    [&targets[0].object_group_id]
                    .disposition_version,
                replacement: MigrationReviewCorrection::Exclude {
                    reason: MigrationExclusionReason::InvalidSourceBox,
                    note: None,
                },
            },
        ] {
            let mut swapped = changes.to_vec();
            swapped[i] = replacement;
            variants.push(swapped);
        }
    }
    variants
}

// A different valid command (e.g. dropping one of two changes) produces a
// different prefix. Compare acceptance for the effects actually under review.
fn same_effects(a: &ImageState, b: &ImageState, task: &TaskId) -> bool {
    fn effects(state: &ImageState, task: &TaskId) -> serde_json::Value {
        let annotations: BTreeMap<_, _> = state
            .annotations
            .iter()
            .map(|(id, versions)| {
                let a = versions.last().unwrap();
                (id, (&a.geometry, a.version, a.deleted))
            })
            .collect();
        let groups: BTreeMap<_, _> = state.migration_dispositions[task]
            .iter()
            .map(|(id, d)| {
                let exclusion = match &d.status {
                    MigrationDispositionStatus::Excluded { exclusion } => {
                        Some((&exclusion.reason, &exclusion.note))
                    }
                    _ => None,
                };
                (id, (d.disposition_version, exclusion))
            })
            .collect();
        serde_json::json!([annotations, groups])
    }
    effects(a, task) == effects(b, task)
}

pub(super) async fn check(
    repo: &DatasetRepository,
    user: &UserId,
    assignment: &Assignment,
    submission: ReviewCorrectionSubmission,
) {
    let baseline = copy_dataset(repo.root());
    let before = repo.load_image_state(&assignment.image_id).await.unwrap();
    let result = repo
        .submit_review_corrections(user, context(assignment), submission.clone())
        .await
        .unwrap();
    let events = repo.load_events(&assignment.image_id).await.unwrap();
    // Historical item-queue writers did not include a task definition. Their
    // original receipts must still produce exactly the same completed state.
    let mut historical = events.clone();
    for event in &mut historical {
        event.correction_task = None;
    }
    assert_eq!(
        rebuild_state(assignment.image_id.clone(), &historical).unwrap(),
        result
    );
    let (receipt, effects) = events.split_last().unwrap();
    let prefix = rebuild_state(assignment.image_id.clone(), effects).unwrap();
    // A cached intermediate prefix must retain enough information to check the receipt.
    let prefix: ImageState = serde_json::from_slice(&serde_json::to_vec(&prefix).unwrap()).unwrap();
    // A valid receipt cannot absorb an unrelated annotation mutation from another task.
    let mut foreign = receipt.clone();
    let mut extra = before
        .active_annotations()
        .find(|a| a.task_id != assignment.task_id)
        .unwrap()
        .clone();
    extra.annotation_id = "outside-review".into();
    extra.version = 1;
    extra.object_group_id = None;
    extra.author_user_id = user.clone();
    extra.revision_source = RevisionSource::ReviewerCorrection {
        correction_id: submission.correction_id.clone(),
    };
    extra.updated_at = receipt.timestamp;
    extra.created_at = receipt.timestamp;
    let index = effects.last().unwrap().event_id.batch_position().unwrap().1 + 1;
    foreign.event_id = receipt.event_id.batch_member(index);
    foreign.payload = EventPayload::AnnotationVersionCreated {
        annotation: extra,
        previous_version: None,
        reason: None,
    };
    foreign.event_type = foreign.payload.event_type();
    let mut changed = prefix.clone();
    changed.apply_event(&foreign).unwrap();
    let mut final_receipt = receipt.clone();
    final_receipt.event_sequence += 1;
    assert!(changed.apply_event(&final_receipt).is_err());
    let mut stale = submission.clone();
    stale.target_fingerprint = "0".repeat(64);
    let candidates = variants(&submission.changes, &before, &assignment.task_id)
        .into_iter()
        .map(|changes| ReviewCorrectionSubmission {
            changes,
            ..submission.clone()
        })
        .chain([stale]);
    for candidate in candidates {
        let isolated = copy_dataset(baseline.path());
        let live = DatasetRepository::new(isolated.path());
        let committed = live
            .submit_review_corrections(user, context(assignment), candidate.clone())
            .await;
        if submission.changes.len() == 2 && candidate.changes.len() == 1 {
            assert!(committed.is_ok(), "a subset is a valid separate command");
        }
        let live_matches =
            committed.is_ok_and(|state| same_effects(&state, &result, &assignment.task_id));
        let mut forged = receipt.clone();
        let EventPayload::ReviewCorrectionSubmitted {
            submission: recorded,
            ..
        } = &mut forged.payload
        else {
            panic!("missing receipt")
        };
        **recorded = candidate.clone();
        let replayed = prefix.clone().apply_event(&forged).is_ok();
        assert_eq!(
            replayed, live_matches,
            "command/replay mismatch for {candidate:?}"
        );
        assert_eq!(
            replayed,
            candidate == submission,
            "incorrect receipt accepted or original rejected"
        );
    }
}

#[tokio::test]
async fn mixed_overview_receipt_must_account_for_every_object_change() {
    for cutover in [false, true] {
        let f = submitted_review_objects(false, 2).await;
        let upgraded;
        let repo = if cutover {
            f.repository
                .assign_next_image(&f.reviewers[0], &f.task_id, AssignmentKind::Review)
                .await
                .unwrap()
                .unwrap();
            upgraded = conversion::upgrade(&f).await;
            upgraded.as_ref()
        } else {
            &f.repository
        };
        let mut selection = WorkflowSelection {
            task_id: f.task_id.clone(),
            kind: AssignmentKind::Review,
            variant: WorkflowVariant::Objects,
        };
        for _ in &f.targets {
            let user = &f.reviewers[0];
            let item = repo
                .claim_workflow_item(user, &selection, &[])
                .await
                .unwrap()
                .unwrap();
            let state = repo
                .display_workflow_item(user, context(&item))
                .await
                .unwrap();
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
        selection.variant = WorkflowVariant::Overview;
        let user = &f.reviewers[1];
        let item = repo
            .claim_workflow_item(user, &selection, &[])
            .await
            .unwrap()
            .unwrap();
        let state = repo
            .display_workflow_item(user, context(&item))
            .await
            .unwrap();
        let metadata = repo.load_dataset().await.unwrap();
        let task = metadata.task(&f.task_id).unwrap();
        let group = &f.targets[0].object_group_id;
        check(
            repo,
            user,
            &item,
            ReviewCorrectionSubmission {
                correction_id: CorrectionId::generate(),
                round: state.review_round(&f.task_id).unwrap().clone(),
                target_fingerprint: state.review_target_fingerprint(task),
                changes: vec![
                    Change::MigrationObject {
                        object_group_id: group.clone(),
                        expected_disposition_version: state.migration_dispositions[&f.task_id]
                            [group]
                            .disposition_version,
                        replacement: MigrationReviewCorrection::Exclude {
                            reason: MigrationExclusionReason::ObjectNotPresent,
                            note: None,
                        },
                    },
                    Change::Add {
                        annotation_id: "discovered".into(),
                        class_id: task.class_ids[0].clone(),
                        geometry: AnnotationGeometry::Skeleton(skeleton(0.7)),
                    },
                ],
                reason: None,
            },
        )
        .await;

        // The discovery now has its own Objects review. Start each receipt
        // from the same claim so both ordinary change kinds see version one.
        selection.variant = WorkflowVariant::Objects;
        let user = &f.reviewers[0];
        let item = repo
            .claim_workflow_item(user, &selection, &[])
            .await
            .unwrap()
            .unwrap();
        let state = repo
            .display_workflow_item(user, context(&item))
            .await
            .unwrap();
        let id = AnnotationId::from("discovered");
        assert_eq!(
            state.workflow_assignments[&item.assignment_id].review_target,
            Some(ReviewTarget::AnnotationVersion {
                annotation_id: id.clone(),
                version: 1
            })
        );
        for change in [
            Change::Edit {
                annotation_id: id.clone(),
                expected_version: 1,
                geometry: AnnotationGeometry::Skeleton(skeleton(0.8)),
            },
            Change::Remove {
                annotation_id: id,
                expected_version: 1,
            },
        ] {
            let copy = copy_dataset(repo.root());
            let branch = DatasetRepository::new(copy.path());
            check(
                &branch,
                user,
                &item,
                ReviewCorrectionSubmission {
                    correction_id: CorrectionId::generate(),
                    round: state.review_round(&f.task_id).unwrap().clone(),
                    target_fingerprint: state.review_target_fingerprint(task),
                    changes: vec![change],
                    reason: None,
                },
            )
            .await;
        }
    }
}

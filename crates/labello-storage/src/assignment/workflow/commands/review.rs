use super::*;
use labello_contract::review_work::{DispositionProposal, ExclusionCategory, ReviewChange};
use labello_domain::{MigrationExclusionReason, MigrationReviewCorrection};

pub(in crate::assignment::workflow) fn exclusion(
    reason: MigrationExclusionReason,
) -> ExclusionCategory {
    match reason {
        MigrationExclusionReason::NoValidSkeleton => ExclusionCategory::NoValidSkeleton,
        MigrationExclusionReason::InsufficientVisibleFeatures => {
            ExclusionCategory::InsufficientVisibleFeatures
        }
        MigrationExclusionReason::InvalidSourceBox => ExclusionCategory::InvalidSourceBox,
        MigrationExclusionReason::DuplicateSourceObject => ExclusionCategory::DuplicateSourceObject,
        MigrationExclusionReason::ObjectNotPresent => ExclusionCategory::ObjectNotPresent,
        MigrationExclusionReason::Other => ExclusionCategory::Other,
    }
}

pub(super) fn has_explicit_absence(change: &ReviewChange) -> bool {
    let geometry = match change {
        ReviewChange::Annotation {
            change: EditorChange::Add { geometry, .. } | EditorChange::Edit { geometry, .. },
        }
        | ReviewChange::Disposition {
            replacement: DispositionProposal::Skeleton { geometry },
            ..
        } => geometry,
        _ => return false,
    };
    matches!(geometry, EditorGeometry::Pose { slots, .. } if slots.iter().any(|s| matches!(s, EditorSlot::Absent)))
}

impl Editor<'_> {
    fn review_edits(
        &self,
        state: &ImageState,
        changes: &[ReviewChange],
        reason: Option<String>,
    ) -> StorageResult<WorkflowEdits> {
        let annotations: Vec<_> = changes
            .iter()
            .filter_map(|c| match c {
                ReviewChange::Annotation { change } => Some(change.clone()),
                ReviewChange::Disposition { .. } => None,
            })
            .collect();
        let mut annotations = self.changes(state, &annotations)?.changes.into_iter();
        let mut edits = WorkflowEdits {
            changes: Vec::with_capacity(changes.len()),
            reason,
        };
        for change in changes {
            match change {
                ReviewChange::Annotation { .. } => edits
                    .changes
                    .push(annotations.next().expect("validated annotation change")),
                ReviewChange::Disposition {
                    object_group_id,
                    expected_version,
                    replacement,
                } => {
                    let replacement = match replacement {
                        DispositionProposal::Skeleton { geometry } => {
                            let AnnotationGeometry::Skeleton(skeleton) = self.geometry(geometry)?
                            else {
                                return Err(invalid("expected skeleton correction"));
                            };
                            MigrationReviewCorrection::Skeleton { skeleton }
                        }
                        DispositionProposal::Exclude { reason, note } => {
                            MigrationReviewCorrection::Exclude {
                                reason: match reason {
                                    ExclusionCategory::NoValidSkeleton => {
                                        MigrationExclusionReason::NoValidSkeleton
                                    }
                                    ExclusionCategory::InsufficientVisibleFeatures => {
                                        MigrationExclusionReason::InsufficientVisibleFeatures
                                    }
                                    ExclusionCategory::InvalidSourceBox => {
                                        MigrationExclusionReason::InvalidSourceBox
                                    }
                                    ExclusionCategory::DuplicateSourceObject => {
                                        MigrationExclusionReason::DuplicateSourceObject
                                    }
                                    ExclusionCategory::ObjectNotPresent => {
                                        MigrationExclusionReason::ObjectNotPresent
                                    }
                                    ExclusionCategory::Other => MigrationExclusionReason::Other,
                                },
                                note: note.clone(),
                            }
                        }
                    };
                    edits.changes.push(Change::MigrationObject {
                        object_group_id: object_group_id.as_str().into(),
                        expected_disposition_version: *expected_version,
                        replacement,
                    });
                }
            }
        }
        state.validate_workflow_edits(&self.task.task_id, &self.context.item, &edits)?;
        edits
            .changes
            .retain(|c| !state.unchanged_review_change(&self.task.task_id, c));
        Ok(edits)
    }
}

impl DatasetRepository {
    pub(super) async fn review_receipt(
        &self,
        image: &ImageId,
        task: &TaskDefinition,
        selection: &WorkflowSelection,
        id: labello_domain::EventId,
    ) -> StorageResult<CommandResult> {
        let events = self.load_events(image).await?;
        let cut = events
            .iter()
            .position(|e| e.event_id == id)
            .ok_or_else(|| invalid("missing review receipt"))?;
        let next = if selection.variant == WorkflowVariant::Overview
            && matches!(&events[cut].payload, EventPayload::Workflow { .. })
        {
            None
        } else {
            let state = labello_domain::rebuild_state(image.clone(), &events[..=cut])?;
            Some(if state.workflow_pending_reviews(task)?.is_empty() {
                labello_contract::WorkPass::Overview
            } else {
                labello_contract::WorkPass::Objects
            })
        };
        Ok(CommandResult::Reviewed(id, next))
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn apply_review_intent(
        &self,
        user: &UserId,
        target: AssignmentContext<'_>,
        metadata: &DatasetMetadata,
        state: &ImageState,
        editor: &Editor<'_>,
        independent_available: bool,
        intent: &AnnotationIntent,
        receipt: &labello_domain::EventId,
    ) -> StorageResult<Option<AnnotationBlockReason>> {
        let captured = editor.context;
        let task = editor.task;
        let review_target = captured
            .review_target
            .as_ref()
            .ok_or_else(|| invalid("missing review target"))?;
        if !state.review_targets(task)?.contains(review_target)
            || !state.workflow_assignment_independent_reviewer(captured, user)
                && (!captured.review_exception || independent_available)
        {
            return Err(StorageError::AssignmentConflict(
                "review eligibility changed".into(),
            ));
        }
        let now = labello_domain::now();
        let edits = match intent {
            AnnotationIntent::ApproveUnchanged => {
                if state
                    .pending_workflow_edits(target.task_id, &captured.item, &target.kind)
                    .is_some_and(|d| {
                        d.edits
                            .changes
                            .iter()
                            .any(|c| !state.unchanged_review_change(target.task_id, c))
                    })
                {
                    return Err(invalid("reset or submit pending changes"));
                }
                let review = ReviewRecord {
                    review_id: labello_domain::ReviewId::generate(),
                    target: review_target.clone(),
                    reviewer_user_id: user.clone(),
                    decision: ReviewDecision::Approved,
                    timestamp: now,
                    comment: None,
                };
                self.confirm_review_unlocked(
                    user,
                    target,
                    task,
                    state,
                    review,
                    independent_available,
                    Some(receipt),
                )
                .await?;
                return Ok(None);
            }
            AnnotationIntent::SubmitCorrection { changes, comment } => {
                let edits = editor.review_edits(state, changes, comment.clone())?;
                if edits.changes.is_empty() {
                    return Ok(Some(AnnotationBlockReason::NoSubstantiveChanges));
                }
                let submission = labello_domain::ReviewCorrectionSubmission {
                    correction_id: CorrectionId::generate(),
                    round: state
                        .review_round(target.task_id)
                        .cloned()
                        .ok_or_else(|| invalid("missing review round"))?,
                    target_fingerprint: state.review_target_fingerprint(task),
                    changes: edits.changes,
                    reason: edits.reason,
                };
                let image = &metadata.images[target.image_id];
                self.correct_workflow_unlocked(
                    user,
                    target,
                    metadata,
                    image,
                    task,
                    state,
                    submission,
                    independent_available,
                    Some(receipt),
                )
                .await?;
                return Ok(None);
            }
            AnnotationIntent::SaveReviewDraft { changes, comment } => {
                editor.review_edits(state, changes, comment.clone())?
            }
            AnnotationIntent::ResetItem => WorkflowEdits::default(),
            _ => return Err(invalid("expected review intent")),
        };
        let expected_sequence = state
            .workflow_edit_draft(target.task_id, &captured.item, &target.kind)
            .map_or(0, |d| d.sequence);
        let mut assignment = state
            .assignments
            .iter()
            .find(|a| a.assignment_id == *target.assignment_id)
            .expect("validated assignment")
            .clone();
        renew_assignment(&mut assignment, now);
        self.commit_payloads_unlocked(
            target.image_id,
            &Actor {
                user_id: user.clone(),
                role: DatasetRole::Reviewer,
            },
            vec![
                workflow_payload(WorkflowEvent::EditsSaved {
                    task_id: target.task_id.clone(),
                    assignment_id: target.assignment_id.clone(),
                    edits,
                    expected_sequence,
                }),
                EventPayload::AssignmentUpdated { assignment },
            ],
            None,
            Some(receipt),
        )
        .await?;
        Ok(None)
    }
}

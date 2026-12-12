use super::*;
use labello_contract::{DecimalU64, inspection::*};
use labello_domain::{
    LegacyAdjudicationDecision, MigrationDispositionStatus, MigrationExclusionReason,
    ReviewDecision, ReviewRecord, ReviewTarget, WorkflowEvent, workflow_reason_text,
};

pub(super) fn action(event: &EventLogEntry) -> String {
    if let EventPayload::Workflow { event } = &event.payload {
        match event.as_ref() {
            WorkflowEvent::Prepared { .. } => "prepared",
            WorkflowEvent::AssignmentOpened { .. } => "assignment_opened",
            WorkflowEvent::ItemSeen { .. } => "item_seen",
            WorkflowEvent::ItemConfirmed { .. } => "item_confirmed",
            WorkflowEvent::DraftSaved { .. } => "draft_saved",
            WorkflowEvent::EditsSaved { .. } => "edits_saved",
        }
        .into()
    } else {
        event.event_type.to_string()
    }
}

fn timeline_review(review: &ReviewRecord) -> TimelineReview {
    let target = match &review.target {
        ReviewTarget::AnnotationVersion {
            annotation_id,
            version,
        } => TimelineTarget::AnnotationVersion {
            annotation_id: annotation_id.to_string(),
            version: *version,
        },
        ReviewTarget::MigrationDisposition {
            task_id,
            object_group_id,
            disposition_version,
        } => TimelineTarget::MigrationDisposition {
            task_id: task_id.to_string(),
            object_group_id: object_group_id.to_string(),
            disposition_version: *disposition_version,
        },
        ReviewTarget::MigrationConfirmation {
            task_id,
            confirmation_hash,
        } => TimelineTarget::MigrationConfirmation {
            task_id: task_id.to_string(),
            confirmation_hash: confirmation_hash.as_str().into(),
        },
        ReviewTarget::Task { task_id } => TimelineTarget::Task {
            task_id: task_id.to_string(),
        },
        ReviewTarget::Image { image_id } => TimelineTarget::Image {
            image_id: image_id.to_string(),
        },
    };
    TimelineReview {
        target,
        decision: match review.decision {
            ReviewDecision::Approved => "approved",
            ReviewDecision::Rejected => "rejected",
        }
        .into(),
        comment: workflow_reason_text(review.comment.as_deref()),
    }
}

fn summarize(state: &ImageState, event: &EventLogEntry) -> TimelineRow {
    let mut reviews = Vec::new();
    let mut reason = None;
    let mut decision = None;
    let mut exclusion_category = None;
    // Keep this match exhaustive: every persisted kind needs a member-visibility decision.
    match &event.payload {
        EventPayload::Workflow { event } => match event.as_ref() {
            WorkflowEvent::ItemConfirmed { confirmation } => {
                reviews.extend(confirmation.review.iter().map(timeline_review))
            }
            WorkflowEvent::Prepared { .. }
            | WorkflowEvent::AssignmentOpened { .. }
            | WorkflowEvent::ItemSeen { .. }
            | WorkflowEvent::DraftSaved { .. }
            | WorkflowEvent::EditsSaved { .. } => {}
        },
        EventPayload::ReviewRevisionCommitted { replacement, .. } => {
            reviews.extend(replacement.reviews.iter().map(timeline_review))
        }
        EventPayload::ReviewRecorded { review } => reviews.push(timeline_review(review)),
        EventPayload::MissingObjectEvidenceRecorded { submission, .. } => {
            reviews.push(timeline_review(&submission.review))
        }
        EventPayload::ReviewerCorrectionRecorded {
            correction, review, ..
        } => {
            reason = workflow_reason_text(correction.reason.as_deref());
            reviews.push(timeline_review(review));
        }
        EventPayload::ReviewCorrectionSubmitted {
            submission, review, ..
        } => {
            reason = workflow_reason_text(submission.reason.as_deref());
            reviews.push(timeline_review(review));
        }
        EventPayload::WorkReturnedToReview { request, .. } => reason = Some(request.reason.clone()),
        EventPayload::ImportedTaskReopened { reason: text, .. }
        | EventPayload::ImportCoverageIncluded { reason: text, .. } => {
            reason = workflow_reason_text(Some(text))
        }
        EventPayload::AnnotationVersionCreated { reason: text, .. }
        | EventPayload::AnnotationDeleted { reason: text, .. } => {
            reason = workflow_reason_text(text.as_deref())
        }
        EventPayload::MigrationDispositionChanged { disposition, .. }
        | EventPayload::MigrationDispositionReopened { disposition, .. } => {
            if let MigrationDispositionStatus::Excluded { exclusion } = &disposition.status {
                exclusion_category = Some(
                    match exclusion.reason {
                        MigrationExclusionReason::NoValidSkeleton => "no_valid_skeleton",
                        MigrationExclusionReason::InsufficientVisibleFeatures => {
                            "insufficient_visible_features"
                        }
                        MigrationExclusionReason::InvalidSourceBox => "invalid_source_box",
                        MigrationExclusionReason::DuplicateSourceObject => {
                            "duplicate_source_object"
                        }
                        MigrationExclusionReason::ObjectNotPresent => "object_not_present",
                        MigrationExclusionReason::Other => "other",
                    }
                    .into(),
                );
                reason = workflow_reason_text(exclusion.note.as_deref());
            }
        }
        EventPayload::LegacyAdjudicationRecorded { adjudication } => {
            reason = Some(adjudication.resolution.clone());
            decision = Some(
                match adjudication.decision {
                    LegacyAdjudicationDecision::AcceptAnnotation => "accept_annotation",
                    LegacyAdjudicationDecision::RejectAnnotation => "reject_annotation",
                    LegacyAdjudicationDecision::MergeAnnotations => "merge_annotations",
                    LegacyAdjudicationDecision::NeedsCorrection => "needs_correction",
                }
                .into(),
            );
        }
        EventPayload::WorkItemsMigrated { .. }
        | EventPayload::ConversionStarted { .. }
        | EventPayload::MigrationCompanionLinked { .. }
        | EventPayload::TaskStateChanged { .. }
        | EventPayload::ReviewAssignmentOpened { .. }
        | EventPayload::ReviewAssignmentFinished { .. }
        | EventPayload::AssignmentUpdated { .. }
        | EventPayload::ImportInitialized { .. }
        | EventPayload::MigrationDependencyMarked { .. }
        | EventPayload::MigrationDependencyCleared { .. }
        | EventPayload::MigrationPassStarted { .. }
        | EventPayload::MigrationPassItemRecorded { .. }
        | EventPayload::MigrationFullImageConfirmed { .. } => {}
    }
    if let Some(first) = reviews.first() {
        if reviews
            .iter()
            .all(|review| review.decision == first.decision)
        {
            decision = Some(first.decision.clone());
        }
        if reason.is_none() && reviews.len() == 1 {
            reason.clone_from(&first.comment);
        }
    }
    let workflows = match &event.payload {
        EventPayload::WorkReturnedToReview { request, .. } => {
            request.task_ids.iter().map(ToString::to_string).collect()
        }
        EventPayload::ImportInitialized {
            task_initializations,
            ..
        } => task_initializations
            .iter()
            .map(|t| t.task_id.to_string())
            .collect(),
        _ => event
            .task_id()
            .or_else(|| match &event.payload {
                EventPayload::ReviewRecorded { review } => state.review_target_task(&review.target),
                EventPayload::MigrationPassItemRecorded { pass_id, .. } => state
                    .migration_passes
                    .get(pass_id)
                    .map(|pass| &pass.task_id),
                EventPayload::AnnotationDeleted { annotation_id, .. } => state
                    .annotations
                    .get(annotation_id)?
                    .last()
                    .map(|a| &a.task_id),
                _ => None,
            })
            .into_iter()
            .map(ToString::to_string)
            .collect(),
    };
    TimelineRow {
        sequence: DecimalU64(event.event_sequence),
        actor: event.actor_user_id.to_string(),
        action: action(event),
        timestamp: event.timestamp.to_rfc3339(),
        workflows,
        reason,
        decision,
        exclusion_category,
        reviews,
    }
}

pub(super) fn limit(value: Option<u16>) -> StorageResult<usize> {
    match value.unwrap_or(50) {
        n @ 1..=100 => Ok(usize::from(n)),
        _ => Err(StorageError::InvalidAssignment(
            "page limit must be 1 through 100".into(),
        )),
    }
}

impl DatasetRepository {
    pub async fn inspection_state(&self, id: &ImageId) -> StorageResult<ImageState> {
        self.load_image_record(id).await?;
        let lock = self.image_lock(id);
        let _guard = lock.lock().await;
        self.load_image_state_with_events(id)
            .await
            .map(|(state, _)| state)
    }

    pub async fn inspection_timeline(
        &self,
        id: &ImageId,
        query: TimelineQuery,
    ) -> StorageResult<TimelinePage> {
        let limit = limit(query.limit)?;
        self.load_image_record(id).await?;
        let lock = self.image_lock(id);
        let _guard = lock.lock().await;
        let (state, events) = self.load_image_state_with_events(id).await?;
        let head = events.last().map_or(0, |e| e.event_sequence);
        let pin = query.pinned_sequence.map_or(head, |s| s.0);
        if pin > head
            || query
                .before
                .is_some_and(|s| query.pinned_sequence.is_none() || s.0 > pin || s.0 == 0)
        {
            return Err(StorageError::InvalidAssignment(
                "invalid timeline boundary".into(),
            ));
        }
        let mut rows = events.iter().rev().filter(|e| {
            e.event_sequence <= pin && query.before.is_none_or(|s| e.event_sequence < s.0)
        });
        let items: Vec<_> = rows
            .by_ref()
            .take(limit)
            .map(|e| summarize(&state, e))
            .collect();
        let next_before = rows
            .next()
            .and_then(|_| items.last())
            .map(|row| row.sequence);
        Ok(TimelinePage {
            pinned_sequence: DecimalU64(pin),
            next_before,
            items,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use labello_domain::{DatasetRole, MigrationDisposition, MigrationExclusion, workflow_reasons};

    #[test]
    fn inspection_timeline_exclusion_category_and_optional_note_match_reasons() {
        for note in [None, Some("Object was outside the frame")] {
            let state = ImageState::new("image".into());
            let event = EventLogEntry::new(
                1,
                "image".into(),
                "author".into(),
                DatasetRole::Annotator,
                labello_domain::now(),
                EventPayload::MigrationDispositionChanged {
                    task_id: "migration".into(),
                    object_group_id: "group".into(),
                    disposition: MigrationDisposition {
                        disposition_version: 1,
                        status: MigrationDispositionStatus::Excluded {
                            exclusion: MigrationExclusion {
                                reason: MigrationExclusionReason::ObjectNotPresent,
                                event_id: "exclusion".into(),
                                actor_user_id: "author".into(),
                                timestamp: labello_domain::now(),
                                note: note.map(String::from),
                            },
                        },
                    },
                },
            );
            let row = summarize(&state, &event);
            let reasons = workflow_reasons(&state, &[event]);
            assert_eq!(
                row.exclusion_category.as_deref(),
                Some("object_not_present")
            );
            assert_eq!(row.reason.as_deref(), note);
            assert_eq!(row.reason, reasons[0].text);
            assert_eq!(
                serde_json::to_value(row.exclusion_category).unwrap(),
                serde_json::to_value(reasons[0].category).unwrap()
            );
        }
    }
}

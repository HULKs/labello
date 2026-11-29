use super::*;
use labello_contract::{DecimalU64, inspection::*};
use labello_domain::{ReviewDecision, WorkflowEvent};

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

fn summarize(state: &ImageState, event: &EventLogEntry) -> TimelineRow {
    let review = match &event.payload {
        EventPayload::ReviewRecorded { review }
        | EventPayload::ReviewerCorrectionRecorded { review, .. }
        | EventPayload::ReviewCorrectionSubmitted { review, .. } => Some(review),
        EventPayload::Workflow { event } => match event.as_ref() {
            WorkflowEvent::ItemConfirmed { confirmation } => confirmation.review.as_ref(),
            _ => None,
        },
        _ => None,
    };
    let reason = match &event.payload {
        EventPayload::WorkReturnedToReview { request, .. } => Some(&request.reason),
        EventPayload::ImportedTaskReopened { reason, .. }
        | EventPayload::ImportCoverageIncluded { reason, .. } => Some(reason),
        EventPayload::AnnotationVersionCreated { reason, .. }
        | EventPayload::AnnotationDeleted { reason, .. } => reason.as_ref(),
        EventPayload::ReviewerCorrectionRecorded { correction, .. } => correction.reason.as_ref(),
        EventPayload::ReviewCorrectionSubmitted {
            submission, review, ..
        } => submission.reason.as_ref().or(review.comment.as_ref()),
        EventPayload::LegacyAdjudicationRecorded { adjudication } => Some(&adjudication.resolution),
        _ => review.and_then(|review| review.comment.as_ref()),
    }
    .cloned();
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
        decision: review.map(|review| {
            match review.decision {
                ReviewDecision::Approved => "approved",
                ReviewDecision::Rejected => "rejected",
            }
            .into()
        }),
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

use super::*;

use labello_domain::ImageState;

use crate::{fsjson::write_json_atomic, repository::stats_relevant_event};

impl DatasetRepository {
    pub async fn append_payload(
        &self,
        image_id: &ImageId,
        actor: &Actor,
        payload: EventPayload,
    ) -> StorageResult<EventLogEntry> {
        let lock = self.image_lock(image_id);
        let _guard = lock.lock().await;
        self.append_payloads_unlocked(image_id, actor, vec![payload])
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| StorageError::Unauthorized("no payload was appended".to_string()))
    }

    pub(crate) async fn append_payloads_unlocked(
        &self,
        image_id: &ImageId,
        actor: &Actor,
        payloads: Vec<EventPayload>,
    ) -> StorageResult<Vec<EventLogEntry>> {
        let (events, _) = self
            .append_payloads_with_state_unlocked(image_id, actor, payloads)
            .await?;
        Ok(events)
    }

    pub(crate) async fn append_payloads_with_state_unlocked(
        &self,
        image_id: &ImageId,
        actor: &Actor,
        payloads: Vec<EventPayload>,
    ) -> StorageResult<(Vec<EventLogEntry>, ImageState)> {
        self.append_payloads_checking_previous_unlocked(image_id, actor, payloads, None)
            .await
    }

    pub(super) async fn append_payloads_checking_previous_unlocked(
        &self,
        image_id: &ImageId,
        actor: &Actor,
        payloads: Vec<EventPayload>,
        previous: Option<&Assignment>,
    ) -> StorageResult<(Vec<EventLogEntry>, ImageState)> {
        self.commit_payloads_unlocked(image_id, actor, payloads, previous, None)
            .await
    }

    pub(super) async fn commit_payloads_unlocked(
        &self,
        image_id: &ImageId,
        actor: &Actor,
        mut payloads: Vec<EventPayload>,
        previous: Option<&Assignment>,
        receipt_id: Option<&labello_domain::EventId>,
    ) -> StorageResult<(Vec<EventLogEntry>, ImageState)> {
        // 1. Load the replay-validated cache base from the authoritative event log.
        let mut next_state = self.load_image_state(image_id).await?;
        let previous_state = next_state.clone();
        let v4_config = if self.artifact_version() == 4 {
            Some(self.load_dataset_config().await?)
        } else {
            None
        };
        let previous_completion = self.completion_observation(&next_state);
        let timestamp = labello_domain::now();
        let authoring_assignment = payloads.iter().find_map(|payload| match payload {
            EventPayload::Workflow { event } => match event.as_ref() {
                labello_domain::WorkflowEvent::ItemConfirmed { confirmation } => {
                    Some(confirmation.assignment_id.clone())
                }
                _ => None,
            },
            EventPayload::ReviewCorrectionSubmitted { assignment, .. } => {
                Some(assignment.assignment_id.clone())
            }
            _ => None,
        });
        let item_confirmation = payloads.iter().any(|payload| matches!(payload,
            EventPayload::Workflow { event } if matches!(event.as_ref(), labello_domain::WorkflowEvent::ItemConfirmed { .. })));
        // A navigation can cancel a competing prefetch before opening the visit.
        // Confirmation can follow annotation mutations, and skip can follow a draft.
        let receipt_index = payloads
            .iter()
            .position(|p| match p {
                EventPayload::Workflow { event } => matches!(
                    event.as_ref(),
                    labello_domain::WorkflowEvent::ItemConfirmed { .. }
                        | labello_domain::WorkflowEvent::AssignmentOpened { .. }
                ),
                EventPayload::AssignmentUpdated { assignment } => {
                    receipt_id.is_some_and(|id| id.as_str().ends_with("_skip"))
                        && assignment.status == AssignmentStatus::Cancelled
                }
                _ => false,
            })
            .unwrap_or(0);
        // 2. Let assignment/migration policy finish the complete event batch.
        crate::assignment::append_guide_invalidation_payloads(
            &next_state,
            &mut payloads,
            timestamp,
        );
        // 3. Validate the entire planned batch against a cloned next state.
        let mut events = Vec::with_capacity(payloads.len());
        for mut payload in payloads {
            if item_confirmation
                && let EventPayload::MigrationFullImageConfirmed { confirmation } = &mut payload
            {
                confirmation.timestamp = timestamp;
            }
            if item_confirmation && let EventPayload::ReviewRecorded { review } = &mut payload {
                review.timestamp = timestamp;
            }
            if let EventPayload::MissingObjectEvidenceRecorded { evidence, .. } = &mut payload {
                evidence.timestamp = timestamp;
            }
            if let EventPayload::Workflow { event } = &mut payload
                && let labello_domain::WorkflowEvent::ItemConfirmed { confirmation } =
                    event.as_mut()
                && let Some(review) = &mut confirmation.review
            {
                review.timestamp = timestamp;
            }
            let mut event = EventLogEntry::new(
                next_state.current_sequence + 1,
                image_id.clone(),
                actor.user_id.clone(),
                actor.role.clone(),
                timestamp,
                payload,
            );
            if let EventPayload::ConversionStarted { selection } = &event.payload {
                event.event_id = selection.event_id.clone();
                event.timestamp = selection.captured_at;
            }
            if let Some(id) = receipt_id
                && events.len() == receipt_index
            {
                event.event_id = id.clone();
            }
            event.bounding_box_visibility = next_state.bounding_box_visibility;
            if let Some(config) = &v4_config {
                event.prepare_v4_for_assignment(
                    &next_state,
                    config,
                    authoring_assignment.as_ref(),
                )?;
            }
            next_state.apply_event(&event)?;
            events.push(event);
        }
        super::revision::finalize_review_transaction(
            &previous_state,
            &mut next_state,
            &mut events,
        )?;
        self.prepare_scoring_focus(&events).await?;
        let history_commit = self
            .review_history_commit(&previous_state, &next_state, previous)
            .await?;
        // Discard the retry hints before publishing a terminal transition. If
        // publication fails, prefetch can still reuse the unseen lease.
        for previous in &previous_state.assignments {
            if previous.status == AssignmentStatus::Active
                && super::workflow::workspace::scoped(&previous.assignment_id)
                && !next_state.assignments.iter().any(|a| {
                    a.assignment_id == previous.assignment_id
                        && a.status == AssignmentStatus::Active
                        && !assignment_is_expired(a, timestamp)
                })
            {
                self.clear_lease_requests(image_id, &previous.assignment_id)
                    .await?;
            }
        }
        // 4. Atomically publish events.jsonl, the authoritative state transition.
        let completion_publication = self.completion_publication();
        self.append_events_atomic(image_id, &events).await?;
        // 5. Observe the authoritative transition synchronously. There must be no
        // cancellation point between durable event publication and this update.
        history_commit.observe();
        self.observe_completion_transition(image_id, previous_completion, &next_state);
        completion_publication.observed();
        #[cfg(test)]
        self.completion_post_observation_test_hook().await?;
        // 6. Publish state.json only after the event log; it remains rebuildable.
        write_json_atomic(&self.state_path(image_id), &next_state).await?;
        // 7. Invalidate other derived process-local caches after durable publication.
        if events.iter().any(stats_relevant_event) {
            self.stats_cache.invalidate();
        }
        self.assignment_availability_cache.invalidate();
        Ok((events, next_state))
    }
}

impl DatasetRepository {
    pub(crate) async fn append_resequenced_events(
        &self,
        image_id: &ImageId,
        state: &mut ImageState,
        events: &[EventLogEntry],
        authoring_assignment: Option<&labello_domain::AssignmentId>,
    ) -> StorageResult<usize> {
        let mut next_state = state.clone();
        let v4_config = if self.artifact_version() == 4 {
            Some(self.load_dataset_config().await?)
        } else {
            None
        };
        let previous_completion = self.completion_observation(&next_state);
        let mut resequenced = Vec::with_capacity(events.len());
        for original in events {
            let mut event = original.clone();
            event.event_sequence = next_state.current_sequence + 1;
            event.image_id = image_id.clone();
            event.bounding_box_visibility = next_state.bounding_box_visibility;
            if let Some(config) = &v4_config {
                event.prepare_v4_for_assignment(&next_state, config, authoring_assignment)?;
            }
            next_state.apply_event(&event)?;
            resequenced.push(event);
        }
        crate::assignment::finalize_review_transaction(state, &mut next_state, &mut resequenced)?;
        self.prepare_scoring_focus(&resequenced).await?;
        let history_commit = self.review_history_commit(state, &next_state, None).await?;
        let completion_publication = self.completion_publication();
        self.append_events_atomic(image_id, &resequenced).await?;
        history_commit.observe();
        self.observe_completion_transition(image_id, previous_completion, &next_state);
        completion_publication.observed();
        *state = next_state;
        #[cfg(test)]
        self.completion_post_observation_test_hook().await?;
        crate::fsjson::write_json_atomic(&self.state_path(image_id), state).await?;
        if resequenced
            .iter()
            .any(crate::repository::stats_relevant_event)
        {
            self.stats_cache.invalidate();
        }
        self.assignment_availability_cache.invalidate();
        Ok(events.len())
    }
}

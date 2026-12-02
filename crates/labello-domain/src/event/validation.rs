use super::*;

impl EventLogEntry {
    pub fn new(
        event_sequence: u64,
        image_id: ImageId,
        actor_user_id: UserId,
        actor_role: DatasetRole,
        timestamp: Timestamp,
        payload: EventPayload,
    ) -> Self {
        let event_type = payload.event_type();
        Self {
            schema_version: SCHEMA_VERSION,
            event_sequence,
            event_id: EventId::generate(),
            image_id,
            event_type,
            actor_user_id,
            actor_role,
            timestamp,
            payload,
            correction_task: None,
            pose: None,
            bounding_box_visibility: None,
        }
    }

    pub fn validate_write_version(&self) -> crate::DomainResult<()> {
        crate::validate_event_schema_version(self.schema_version)?;
        self.validate_correction_task()?;
        if self.schema_version == crate::POSE_SCHEMA_VERSION
            || self.pose.is_some()
            || matches!(
                &self.payload,
                EventPayload::ConversionStarted { .. } | EventPayload::WorkItemsMigrated { .. }
            )
        {
            crate::validate_pose_write(self.schema_version)?;
        }
        Ok(())
    }

    fn validate_correction_task(&self) -> crate::DomainResult<()> {
        if self.correction_task.is_some()
            && (self.schema_version < 3
                || self.actor_role != DatasetRole::Reviewer
                || !matches!(self.event_id.batch_position(), Some((_, 0))))
        {
            return Err(crate::DomainError::InvalidReviewerCorrection(
                "correction task must open a reviewer batch".into(),
            ));
        }
        Ok(())
    }

    pub fn validate_shape(&self) -> crate::DomainResult<()> {
        crate::validate_event_schema_version(self.schema_version)?;
        self.validate_correction_task()?;
        if matches!(
            self.event_type,
            EventType::ConversionStarted | EventType::WorkItemsMigrated
        ) && self.schema_version != crate::POSE_SCHEMA_VERSION
        {
            return Err(crate::DomainError::InvalidSchemaArtifact(
                "conversion selection requires v4".into(),
            ));
        }
        if self.pose.is_some() && self.schema_version != crate::POSE_SCHEMA_VERSION {
            return Err(crate::DomainError::InvalidSchemaArtifact(
                "pose facts require v4".into(),
            ));
        }
        if let Some(policy) = self.bounding_box_visibility {
            policy.validate()?;
            if self.schema_version < 3 {
                return Err(crate::DomainError::InvalidSchemaArtifact(
                    "bounding-box visibility requires schema version 3".into(),
                ));
            }
        }
        if self.schema_version == crate::LEGACY_SCHEMA_VERSION
            && !matches!(
                self.event_type,
                EventType::AnnotationVersionCreated
                    | EventType::AnnotationDeleted
                    | EventType::TaskStateChanged
                    | EventType::ReviewRecorded
                    | EventType::ReviewerCorrectionRecorded
                    | EventType::LegacyAdjudicationRecorded
                    | EventType::AssignmentUpdated
            )
        {
            return Err(crate::DomainError::EventPayloadMismatch(
                self.event_type.to_string(),
            ));
        }
        let actual = self.payload.event_type();
        if actual == self.event_type {
            Ok(())
        } else {
            Err(crate::DomainError::EventPayloadMismatch(
                self.event_type.to_string(),
            ))
        }
    }

    pub fn task_id(&self) -> Option<&TaskId> {
        match &self.payload {
            EventPayload::Workflow { event } => Some(event.task_id()),
            EventPayload::ConversionStarted { selection } => Some(&selection.set.target_task_id),
            EventPayload::WorkReturnedToReview { .. } | EventPayload::WorkItemsMigrated { .. } => {
                None
            }
            EventPayload::MigrationCompanionLinked { companion } => {
                Some(&companion.migration_task_id)
            }
            EventPayload::AnnotationVersionCreated { annotation, .. } => Some(&annotation.task_id),
            EventPayload::TaskStateChanged { task_state } => Some(&task_state.task_id),
            EventPayload::AssignmentUpdated { assignment } => Some(&assignment.task_id),
            EventPayload::ReviewAssignmentOpened { assignment, .. }
            | EventPayload::ReviewCorrectionSubmitted { assignment, .. }
            | EventPayload::ReviewRevisionCommitted { assignment, .. } => Some(&assignment.task_id),
            EventPayload::ReviewAssignmentFinished { task_id, .. } => Some(task_id),
            EventPayload::MissingObjectEvidenceRecorded { evidence, .. } => Some(&evidence.task_id),
            EventPayload::LegacyAdjudicationRecorded { adjudication } => {
                Some(&adjudication.task_id)
            }
            EventPayload::ReviewerCorrectionRecorded { correction, .. } => {
                Some(&correction.task_id)
            }
            EventPayload::ImportInitialized {
                task_initializations,
                ..
            } => task_initializations.first().map(|task| &task.task_id),
            EventPayload::ImportedTaskReopened { task_state, .. }
            | EventPayload::ImportCoverageIncluded { task_state, .. } => Some(&task_state.task_id),
            EventPayload::MigrationDispositionChanged { task_id, .. }
            | EventPayload::MigrationDispositionReopened { task_id, .. }
            | EventPayload::MigrationDependencyMarked { task_id, .. }
            | EventPayload::MigrationDependencyCleared { task_id, .. } => Some(task_id),
            EventPayload::MigrationPassStarted { pass } => Some(&pass.task_id),
            EventPayload::MigrationFullImageConfirmed { confirmation } => {
                Some(&confirmation.task_id)
            }
            EventPayload::AnnotationDeleted { .. }
            | EventPayload::ReviewRecorded { .. }
            | EventPayload::MigrationPassItemRecorded { .. } => None,
        }
    }
}

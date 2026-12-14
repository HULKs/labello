use std::collections::{BTreeMap, BTreeSet};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::{
    AnnotationId, AnnotationOrigin, AnnotationType, AnnotationVersion, Assignment, AssignmentKind,
    AssignmentStatus, DomainError, DomainResult, EventLogEntry, EventPayload, HumanRevisionKind,
    ImageId, ImportCoverage, ImportId, LegacyAdjudicationRecord, MigrationConfirmation,
    MigrationDependencyKind, MigrationDependencyMarker, MigrationDisposition,
    MigrationDispositionStatus, MigrationHashContext, MigrationHashStateTarget, MigrationPass,
    MigrationPassId, MigrationTargetSetInitialization, ObjectGroupId, ReviewDecision, ReviewRecord,
    ReviewTarget, ReviewerCorrectionRecord, RevisionSource, SCHEMA_VERSION, TaskId, TaskOutcome,
    TaskState, TaskStatus, migration_confirmation_hash, migration_state_hash_with_discovered,
    migration_target_set_hash,
};

pub const REVIEW_PROJECTION_VERSION: u32 = 5;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(remote = "Self", rename_all = "camelCase")]
pub struct ImageState {
    pub schema_version: u32,
    pub image_id: ImageId,
    pub current_sequence: u64,
    /// Policy captured by events; live repository reads overlay current dataset settings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bounding_box_visibility: Option<crate::BoundingBoxVisibility>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(skip)]
    pub pose_history: Option<crate::PoseHistory>,
    /// Derived-cache generation; authoritative event schema remains version 3.
    #[serde(default)]
    pub review_projection_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(skip)]
    pub correction_batch: Option<crate::CorrectionBatch>,
    pub annotations: BTreeMap<AnnotationId, Vec<AnnotationVersion>>,
    pub reviews: Vec<ReviewRecord>,
    #[serde(default)]
    pub review_rounds: BTreeMap<TaskId, crate::ReviewRound>,
    #[serde(default)]
    pub review_record_rounds: BTreeMap<crate::ReviewId, crate::EventId>,
    #[serde(default)]
    pub superseded_review_ids: BTreeSet<crate::ReviewId>,
    #[serde(default)]
    pub review_assignment_contexts: BTreeMap<crate::AssignmentId, crate::ReviewAssignmentContext>,
    #[serde(default)]
    pub review_correction_submissions:
        BTreeMap<crate::AssignmentId, crate::ReviewCorrectionSubmission>,
    #[serde(default)]
    pub review_revision_commits: BTreeMap<crate::AssignmentId, crate::ReviewRevisionCommit>,
    #[serde(default)]
    pub review_finished_sequences: BTreeMap<crate::AssignmentId, u64>,
    #[serde(default)]
    pub missing_object_evidence: BTreeMap<crate::ReviewId, crate::MissingObjectEvidence>,
    #[serde(default)]
    pub missing_object_submissions: BTreeMap<crate::AssignmentId, crate::MissingObjectRejection>,
    pub reviewer_corrections: Vec<ReviewerCorrectionRecord>,
    pub adjudications: Vec<LegacyAdjudicationRecord>,
    pub task_states: BTreeMap<TaskId, TaskState>,
    pub assignments: Vec<Assignment>,
    #[serde(default)]
    pub workflow_preparations: BTreeMap<TaskId, crate::WorkflowPreparation>,
    #[serde(default)]
    pub workflow_assignments: BTreeMap<crate::AssignmentId, crate::WorkflowAssignmentContext>,
    #[serde(default)]
    pub workflow_seen: BTreeMap<crate::AssignmentId, crate::WorkflowSeen>,
    #[serde(default)]
    pub workflow_confirmations: BTreeMap<crate::AssignmentId, crate::WorkflowConfirmation>,
    #[serde(default)]
    pub workflow_confirmation_sequences: BTreeMap<crate::AssignmentId, u64>,
    #[serde(default)]
    pub workflow_review_barriers: BTreeMap<TaskId, u64>,
    /// Annotation versions edited in Overview after their Objects pass finished.
    #[serde(default)]
    pub workflow_overview_versions: BTreeMap<AnnotationId, u32>,
    #[serde(default)]
    pub workflow_review_sequences: BTreeMap<crate::ReviewId, u64>,
    #[serde(default)]
    pub workflow_drafts: BTreeMap<crate::AssignmentId, crate::WorkflowDraft>,
    #[serde(default)]
    pub workflow_edit_drafts: BTreeMap<crate::AssignmentId, crate::WorkflowEditDraft>,
    #[serde(default)]
    pub workflow_contributors: BTreeSet<crate::UserId>,
    /// Reviewers whose only contribution is a draft on this exact Overview assignment.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[schemars(skip)]
    pub(crate) overview_draft_contributors: BTreeMap<crate::UserId, crate::AssignmentId>,
    #[serde(default)]
    pub migration_authors: BTreeMap<TaskId, BTreeMap<ObjectGroupId, crate::UserId>>,
    #[serde(default)]
    pub import_ids: BTreeSet<ImportId>,
    #[serde(default)]
    pub import_coverage: BTreeMap<TaskId, ImportCoverage>,
    #[serde(default)]
    pub included_import_tasks: BTreeSet<TaskId>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[schemars(skip)]
    pub conversions: BTreeMap<TaskId, crate::ConversionSelection>,
    #[serde(default)]
    pub migration_target_sets: BTreeMap<TaskId, MigrationTargetSetInitialization>,
    #[serde(default)]
    pub migration_dispositions: BTreeMap<TaskId, BTreeMap<ObjectGroupId, MigrationDisposition>>,
    #[serde(default)]
    pub migration_dependencies:
        BTreeMap<TaskId, BTreeMap<ObjectGroupId, MigrationDependencyMarker>>,
    #[serde(default)]
    pub migration_passes: BTreeMap<MigrationPassId, MigrationPass>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(skip)]
    pub cutover_work: Option<crate::CutoverWork>,
    #[serde(default)]
    pub migration_confirmations: BTreeMap<TaskId, MigrationConfirmation>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub migration_companions: BTreeMap<AnnotationId, crate::MigrationCompanion>,
}

/// The read endpoint exposes replayed state even during a staged migration.
#[derive(Serialize)]
pub struct ImageStateResponse(#[serde(with = "ImageState")] pub ImageState);

impl Serialize for ImageState {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        if self.schema_version == crate::POSE_SCHEMA_VERSION
            || self.pose_history.is_some()
            || self.cutover_work.is_some()
            || !self.conversions.is_empty()
        {
            crate::pose::validate_pose_write(self.schema_version)
                .map_err(serde::ser::Error::custom)?;
        }
        Self::serialize(self, serializer)
    }
}

impl<'de> Deserialize<'de> for ImageState {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let state = Self::deserialize(deserializer)?;
        if (!state.conversions.is_empty() || state.cutover_work.is_some())
            && state.schema_version != crate::POSE_SCHEMA_VERSION
        {
            return Err(serde::de::Error::custom("conversion selections require v4"));
        }
        Ok(state)
    }
}

impl ImageState {
    /// Read an earlier cache representation without cloning the entire image at
    /// every event boundary. Never discard newer replay evidence from live state.
    pub fn with_review_projection<T>(&mut self, version: u32, read: impl FnOnce(&Self) -> T) -> T {
        let authors = (version < 5).then(|| std::mem::take(&mut self.overview_draft_contributors));
        let result = self.with_review_version(version, read);
        if let Some(authors) = authors {
            self.overview_draft_contributors = authors;
        }
        result
    }

    /// One earlier v4 upgrade writer retained draft attribution while hashing
    /// generation 3. Its bytes differ only at prefixes with an attributed draft.
    pub fn legacy_draft_projection_hash(&mut self) -> serde_json::Result<Option<blake3::Hash>> {
        if self.overview_draft_contributors.is_empty() {
            return Ok(None);
        }
        let bytes = self.with_review_version(3, serde_json::to_vec)?;
        Ok(Some(blake3::hash(&bytes)))
    }

    fn with_review_version<T>(&mut self, version: u32, read: impl FnOnce(&Self) -> T) -> T {
        let current = std::mem::replace(&mut self.review_projection_version, version);
        let batch = (version < 4).then(|| self.correction_batch.take());
        let result = read(self);
        if let Some(batch) = batch {
            self.correction_batch = batch;
        }
        self.review_projection_version = current;
        result
    }

    pub fn new(image_id: ImageId) -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            image_id,
            current_sequence: 0,
            bounding_box_visibility: None,
            pose_history: None,
            review_projection_version: REVIEW_PROJECTION_VERSION,
            correction_batch: None,
            annotations: BTreeMap::new(),
            reviews: Vec::new(),
            review_rounds: BTreeMap::new(),
            review_record_rounds: BTreeMap::new(),
            superseded_review_ids: BTreeSet::new(),
            review_assignment_contexts: BTreeMap::new(),
            review_correction_submissions: BTreeMap::new(),
            review_revision_commits: BTreeMap::new(),
            review_finished_sequences: BTreeMap::new(),
            missing_object_evidence: BTreeMap::new(),
            missing_object_submissions: BTreeMap::new(),
            reviewer_corrections: Vec::new(),
            adjudications: Vec::new(),
            task_states: BTreeMap::new(),
            assignments: Vec::new(),
            workflow_preparations: BTreeMap::new(),
            workflow_assignments: BTreeMap::new(),
            workflow_seen: BTreeMap::new(),
            workflow_confirmations: BTreeMap::new(),
            workflow_confirmation_sequences: BTreeMap::new(),
            workflow_review_barriers: BTreeMap::new(),
            workflow_overview_versions: BTreeMap::new(),
            workflow_review_sequences: BTreeMap::new(),
            workflow_drafts: BTreeMap::new(),
            workflow_edit_drafts: BTreeMap::new(),
            workflow_contributors: BTreeSet::new(),
            overview_draft_contributors: BTreeMap::new(),
            migration_authors: BTreeMap::new(),
            import_ids: BTreeSet::new(),
            import_coverage: BTreeMap::new(),
            included_import_tasks: BTreeSet::new(),
            conversions: BTreeMap::new(),
            migration_target_sets: BTreeMap::new(),
            migration_dispositions: BTreeMap::new(),
            migration_dependencies: BTreeMap::new(),
            migration_passes: BTreeMap::new(),
            cutover_work: None,
            migration_confirmations: BTreeMap::new(),
            migration_companions: BTreeMap::new(),
        }
    }
}

mod annotation_replay;
mod export;
mod export_bounds;
mod migration_replay;
mod query;
mod replay;
mod review_replay;
mod workflow_replay;

pub fn rebuild_state(image_id: ImageId, events: &[EventLogEntry]) -> DomainResult<ImageState> {
    let mut state = ImageState::new(image_id);
    for event in events {
        state.apply_event(event)?;
    }
    Ok(state)
}

#[cfg(test)]
mod tests {
    use crate::{
        AnnotationGeometry, AnnotationOrigin, AnnotationType, BoundingBox, DatasetRole,
        HumanRevisionKind, RevisionSource, UserId, now,
    };

    use super::*;

    #[test]
    fn replays_annotation_versions_at_event_boundaries() {
        let image_id = ImageId::from("img_test");
        let user_id = UserId::from("user_1");
        let annotation_id = AnnotationId::from("ann_1");
        let first = AnnotationVersion {
            annotation_id: annotation_id.clone(),
            version: 1,
            object_group_id: None,
            origin: AnnotationOrigin::native(),
            task_id: TaskId::from("bounding_box:person"),
            class_id: crate::ClassId::from("person"),
            annotation_type: AnnotationType::BoundingBox,
            revision_source: RevisionSource::Human {
                action: HumanRevisionKind::Authored,
            },
            geometry: AnnotationGeometry::BoundingBox(BoundingBox {
                x: 0.1,
                y: 0.1,
                width: 0.2,
                height: 0.2,
            }),
            author_user_id: user_id.clone(),
            created_at: now(),
            updated_at: now(),
            deleted: false,
        };
        let mut second = first.clone();
        second.version = 2;
        second.geometry = AnnotationGeometry::BoundingBox(BoundingBox {
            x: 0.2,
            y: 0.1,
            width: 0.2,
            height: 0.2,
        });
        let events = vec![
            EventLogEntry::new(
                1,
                image_id.clone(),
                user_id.clone(),
                DatasetRole::Annotator,
                now(),
                EventPayload::AnnotationVersionCreated {
                    annotation: first,
                    previous_version: None,
                    reason: None,
                },
            ),
            EventLogEntry::new(
                2,
                image_id.clone(),
                user_id,
                DatasetRole::Annotator,
                now(),
                EventPayload::AnnotationVersionCreated {
                    annotation: second,
                    previous_version: Some(1),
                    reason: Some("move".to_string()),
                },
            ),
        ];
        let state_after_first = rebuild_state(image_id.clone(), &events[..1]).unwrap();
        assert_eq!(
            state_after_first
                .current_annotation(&annotation_id)
                .unwrap()
                .version,
            1
        );
        let mut state_after_second = rebuild_state(image_id, &events).unwrap();
        assert_eq!(
            state_after_second
                .current_annotation(&annotation_id)
                .unwrap()
                .version,
            2
        );

        let stale_delete = EventLogEntry::new(
            3,
            state_after_second.image_id.clone(),
            UserId::from("user_1"),
            DatasetRole::Annotator,
            now(),
            EventPayload::AnnotationDeleted {
                annotation_id,
                version: 1,
                reason: None,
            },
        );
        assert!(state_after_second.apply_event(&stale_delete).is_err());
    }

    #[test]
    fn replays_reviewer_correction_as_one_terminal_rejection() {
        let image_id = ImageId::from("img_correction");
        let task_id = TaskId::from("bounding_box:person");
        let annotation_id = AnnotationId::from("ann_1");
        let annotator = UserId::from("annotator");
        let reviewer = UserId::from("reviewer");
        let correction_id = crate::CorrectionId::from("cor_1");
        let assignment_id = crate::AssignmentId::from("asg_1");
        let timestamp = now();
        let first = AnnotationVersion {
            annotation_id: annotation_id.clone(),
            version: 1,
            object_group_id: None,
            origin: AnnotationOrigin::native(),
            task_id: task_id.clone(),
            class_id: crate::ClassId::from("person"),
            annotation_type: AnnotationType::BoundingBox,
            revision_source: RevisionSource::Human {
                action: HumanRevisionKind::Authored,
            },
            geometry: AnnotationGeometry::BoundingBox(BoundingBox {
                x: 0.1,
                y: 0.1,
                width: 0.2,
                height: 0.2,
            }),
            author_user_id: annotator.clone(),
            created_at: timestamp,
            updated_at: timestamp,
            deleted: false,
        };
        let corrected = AnnotationVersion {
            version: 2,
            revision_source: RevisionSource::ReviewerCorrection {
                correction_id: correction_id.clone(),
            },
            geometry: AnnotationGeometry::BoundingBox(BoundingBox {
                x: 0.2,
                y: 0.2,
                width: 0.3,
                height: 0.3,
            }),
            author_user_id: reviewer.clone(),
            updated_at: timestamp,
            ..first.clone()
        };
        let assignment = Assignment {
            assignment_id: assignment_id.clone(),
            image_id: image_id.clone(),
            task_id: task_id.clone(),
            assigned_to: reviewer.clone(),
            kind: AssignmentKind::Review,
            status: AssignmentStatus::Completed,
            expires_at: Some(timestamp + std::time::Duration::from_secs(60)),
            created_at: timestamp,
            updated_at: timestamp,
        };
        let correction = ReviewerCorrectionRecord {
            correction_id: correction_id.clone(),
            assignment_id,
            annotation_id: annotation_id.clone(),
            previous_version: 1,
            corrected_version: 2,
            task_id: task_id.clone(),
            reviewer_user_id: reviewer.clone(),
            timestamp,
            reason: Some("box was too small".to_string()),
        };
        let events = vec![
            EventLogEntry::new(
                1,
                image_id.clone(),
                annotator,
                DatasetRole::Annotator,
                timestamp,
                EventPayload::AnnotationVersionCreated {
                    annotation: first,
                    previous_version: None,
                    reason: None,
                },
            ),
            EventLogEntry::new(
                2,
                image_id.clone(),
                reviewer.clone(),
                DatasetRole::Reviewer,
                timestamp,
                EventPayload::ReviewerCorrectionRecorded {
                    correction,
                    annotation: Box::new(corrected),
                    review: ReviewRecord {
                        review_id: crate::ReviewId::from("rev_1"),
                        target: ReviewTarget::AnnotationVersion {
                            annotation_id: annotation_id.clone(),
                            version: 1,
                        },
                        reviewer_user_id: reviewer.clone(),
                        decision: ReviewDecision::Rejected,
                        timestamp,
                        comment: Some("box was too small".to_string()),
                    },
                    task_state: TaskState {
                        task_id: task_id.clone(),
                        status: TaskStatus::Completed,
                        outcome: Some(TaskOutcome::ReviewerCorrected),
                        assigned_to: None,
                        completed_by: Some(reviewer),
                        completed_at: Some(timestamp),
                        updated_at: timestamp,
                    },
                    assignments: vec![assignment],
                },
            ),
        ];

        let state = rebuild_state(image_id, &events).unwrap();

        assert_eq!(state.current_annotation(&annotation_id).unwrap().version, 2);
        assert_eq!(state.reviews[0].decision, ReviewDecision::Rejected);
        assert_eq!(state.reviewer_corrections.len(), 1);
        assert_eq!(
            state.task_states[&task_id].outcome,
            Some(TaskOutcome::ReviewerCorrected)
        );
        assert_eq!(state.assignments[0].status, AssignmentStatus::Completed);
    }
}

//! Target versions at the start of a reviewer correction. During replay the
//! first mutation of each target supplies its input, before applying that event.
use crate::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct CorrectionInputs {
    annotations: BTreeMap<AnnotationId, Option<AnnotationInput>>,
    groups: BTreeMap<ObjectGroupId, GroupInput>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    companion_changes: BTreeMap<AnnotationId, AnnotationId>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct AnnotationInput {
    task_id: TaskId,
    version: u32,
    deleted: bool,
    geometry: AnnotationGeometry,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct GroupInput {
    disposition: MigrationDisposition,
    skeleton: Option<SkeletonGeometry>,
    blocked: bool,
    guide_available: bool,
}

impl CorrectionInputs {
    pub(super) fn had_skeleton(&self, group: &ObjectGroupId) -> bool {
        self.groups
            .get(group)
            .is_some_and(|input| input.skeleton.is_some())
    }

    fn record_group(&mut self, state: &ImageState, task: &TaskId, group: &ObjectGroupId) {
        if self.groups.contains_key(group) {
            return;
        }
        let Ok(target) = state.migration_target(task, group) else {
            return;
        };
        let Some(disposition) = state
            .migration_dispositions
            .get(task)
            .and_then(|d| d.get(group))
        else {
            return;
        };
        self.groups.insert(
            group.clone(),
            GroupInput {
                disposition: disposition.clone(),
                skeleton: state
                    .current_annotation(&target.reserved_skeleton_annotation_id)
                    .and_then(|a| match (&disposition.status, &a.geometry) {
                        (
                            MigrationDispositionStatus::Annotated {
                                skeleton_version, ..
                            },
                            AnnotationGeometry::Skeleton(skeleton),
                        ) if !a.deleted && a.version == *skeleton_version => Some(skeleton.clone()),
                        _ => None,
                    }),
                blocked: state
                    .migration_dependencies
                    .get(task)
                    .is_some_and(|d| d.contains_key(group)),
                guide_available: state
                    .current_annotation(&target.guide_annotation_id)
                    .is_some_and(|a| !a.deleted),
            },
        );
    }

    fn record_annotation(
        &mut self,
        state: &ImageState,
        task: &TaskId,
        id: &AnnotationId,
        group: Option<&ObjectGroupId>,
    ) {
        let reserved_group = state.migration_target_sets.get(task).and_then(|set| {
            group.or_else(|| {
                set.targets
                    .iter()
                    .find(|target| target.reserved_skeleton_annotation_id == *id)
                    .map(|target| &target.object_group_id)
            })
        });
        if let Some(group) = reserved_group {
            self.record_group(state, task, group);
        } else {
            self.annotations.entry(id.clone()).or_insert_with(|| {
                state.current_annotation(id).map(|a| AnnotationInput {
                    task_id: a.task_id.clone(),
                    version: a.version,
                    deleted: a.deleted,
                    geometry: a.geometry.clone(),
                })
            });
        }
    }

    fn validate(
        &self,
        task: &TaskId,
        scope: Option<&ReviewTarget>,
        expected_fingerprint: Option<&str>,
        submission: &ReviewCorrectionSubmission,
    ) -> DomainResult<()> {
        let invalid = || {
            DomainError::InvalidReviewerCorrection(
                "correction does not match the reviewed targets and their input versions".into(),
            )
        };
        let changes = &submission.changes;
        if expected_fingerprint.is_some_and(|expected| expected != submission.target_fingerprint) {
            return Err(DomainError::InvalidReviewerCorrection(
                "correction target fingerprint is stale".into(),
            ));
        }
        if changes.len() != self.annotations.len() + self.groups.len()
            || !ReviewCorrectionChange::targets_are_unique(changes)
        {
            return Err(invalid());
        }
        let object = scope.filter(|target| {
            matches!(
                target,
                ReviewTarget::AnnotationVersion { .. } | ReviewTarget::MigrationDisposition { .. }
            )
        });
        for change in changes {
            let valid = match change {
                ReviewCorrectionChange::Add {
                    annotation_id,
                    class_id,
                    ..
                } => {
                    class_id.validate_path_segment().map_err(|_| invalid())?;
                    annotation_id
                        .validate_path_segment()
                        .map_err(|_| invalid())?;
                    object.is_none() && self.annotations.get(annotation_id) == Some(&None)
                }
                ReviewCorrectionChange::Edit {
                    annotation_id,
                    expected_version,
                    ..
                }
                | ReviewCorrectionChange::Remove {
                    annotation_id,
                    expected_version,
                } => {
                    annotation_id
                        .validate_path_segment()
                        .map_err(|_| invalid())?;
                    let Some(Some(old)) = self.annotations.get(annotation_id) else {
                        return Err(invalid());
                    };
                    let target = ReviewTarget::AnnotationVersion {
                        annotation_id: annotation_id.clone(),
                        version: old.version,
                    };
                    !old.deleted
                        && &old.task_id == task
                        && old.version == *expected_version
                        && object.is_none_or(|o| o == &target)
                        && !matches!(change, ReviewCorrectionChange::Edit { geometry, .. } if geometry == &old.geometry)
                }
                ReviewCorrectionChange::MigrationObject {
                    object_group_id,
                    expected_disposition_version,
                    replacement,
                } => {
                    object_group_id
                        .validate_path_segment()
                        .map_err(|_| invalid())?;
                    let old = self.groups.get(object_group_id).ok_or_else(invalid)?;
                    let target = match &old.disposition.status {
                        MigrationDispositionStatus::Annotated {
                            skeleton_annotation_id,
                            skeleton_version,
                        } => ReviewTarget::AnnotationVersion {
                            annotation_id: skeleton_annotation_id.clone(),
                            version: *skeleton_version,
                        },
                        _ => ReviewTarget::MigrationDisposition {
                            task_id: task.clone(),
                            object_group_id: object_group_id.clone(),
                            disposition_version: old.disposition.disposition_version,
                        },
                    };
                    let changed = match replacement {
                        MigrationReviewCorrection::Exclude { reason, .. } => {
                            !matches!(&old.disposition.status, MigrationDispositionStatus::Excluded { exclusion } if exclusion.reason == *reason)
                        }
                        MigrationReviewCorrection::Skeleton { skeleton } => {
                            old.guide_available && old.skeleton.as_ref() != Some(skeleton)
                        }
                    };
                    !old.blocked
                        && old.disposition.disposition_version == *expected_disposition_version
                        && object.is_none_or(|o| o == &target)
                        && changed
                }
            };
            if !valid {
                return Err(invalid());
            }
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CorrectionBatch {
    receipt: EventId,
    next_index: usize,
    actor: UserId,
    timestamp: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target_fingerprint: Option<String>,
    tasks: BTreeMap<TaskId, CorrectionInputs>,
}

impl ImageState {
    pub fn validate_correction_inputs(
        &self,
        definition: &TaskDefinition,
        scope: Option<&ReviewTarget>,
        submission: &ReviewCorrectionSubmission,
    ) -> DomainResult<()> {
        let task = &definition.task_id;
        let mut inputs = CorrectionInputs::default();
        for change in &submission.changes {
            match change {
                ReviewCorrectionChange::Add { annotation_id, .. }
                | ReviewCorrectionChange::Edit { annotation_id, .. }
                | ReviewCorrectionChange::Remove { annotation_id, .. } => inputs.record_annotation(
                    self,
                    task,
                    annotation_id,
                    self.current_annotation(annotation_id)
                        .and_then(|a| a.object_group_id.as_ref()),
                ),
                ReviewCorrectionChange::MigrationObject {
                    object_group_id, ..
                } => {
                    if definition.manual_box_guide_migration.is_none() {
                        return Err(DomainError::InvalidReviewerCorrection(
                            "task is not a guided migration".into(),
                        ));
                    }
                    inputs.record_group(self, task, object_group_id);
                }
            }
        }
        inputs.validate(
            task,
            scope,
            Some(&self.review_target_fingerprint(definition)),
            submission,
        )
    }

    pub(crate) fn validate_correction_batch(
        &self,
        task: &TaskId,
        scope: Option<&ReviewTarget>,
        submission: &ReviewCorrectionSubmission,
        event: &EventLogEntry,
    ) -> DomainResult<()> {
        let batch = self
            .correction_batch
            .as_ref()
            .filter(|batch| {
                batch.receipt == event.event_id
                    && batch.actor == event.actor_user_id
                    && batch.timestamp == event.timestamp
            })
            .ok_or_else(|| {
                DomainError::InvalidReviewerCorrection(
                    "correction has no matching event batch".into(),
                )
            })?;
        for (changed_task, changes) in &batch.tasks {
            if changed_task == task {
                continue;
            }
            let valid = !changes.annotations.is_empty()
                && changes.groups.is_empty()
                && changes.annotations.iter().all(|(id, before)| {
                    let Some(source) = changes.companion_changes.get(id) else {
                        return false;
                    };
                    let Some(link) = self.migration_companions.get(source) else {
                        return false;
                    };
                    let Some(box_version) = self.current_annotation(id) else {
                        return false;
                    };
                    &link.migration_task_id == task
                        && &link.guide_task_id == changed_task
                        && &link.box_annotation_id == id
                        && submission.changes.iter().any(|change| match change {
                            ReviewCorrectionChange::Edit { annotation_id, .. }
                            | ReviewCorrectionChange::Add { annotation_id, .. } => {
                                annotation_id == source
                                    && !box_version.deleted
                                    && before
                                        .as_ref()
                                        .map_or(Some(1), |old| old.version.checked_add(1))
                                        == Some(box_version.version)
                                    && self.migration_companion_is_derived(source)
                            }
                            ReviewCorrectionChange::Remove { annotation_id, .. } => {
                                annotation_id == source
                                    && box_version.deleted
                                    && before.as_ref().is_some_and(|old| {
                                        !old.deleted && old.version == box_version.version
                                    })
                            }
                            _ => false,
                        })
                });
            if !valid {
                return Err(DomainError::InvalidReviewerCorrection(
                    "correction changed another task".into(),
                ));
            }
        }
        let inputs = batch.tasks.get(task).ok_or_else(|| {
            DomainError::InvalidReviewerCorrection("correction has no matching task changes".into())
        })?;
        inputs.validate(task, scope, batch.target_fingerprint.as_deref(), submission)?;
        if !submission.matches_applied_changes(
            self,
            task,
            &event.actor_user_id,
            event.timestamp,
            inputs,
        ) {
            return Err(DomainError::InvalidReviewerCorrection(
                "correction does not match the written changes".into(),
            ));
        }
        Ok(())
    }

    pub(crate) fn correction_input(
        &self,
        event: &EventLogEntry,
    ) -> Option<(TaskId, CorrectionInputs)> {
        if event.actor_role != DatasetRole::Reviewer {
            return None;
        }
        let mut inputs = CorrectionInputs::default();
        let task = match &event.payload {
            EventPayload::AnnotationVersionCreated { annotation: a, .. } => {
                if let RevisionSource::MigrationSkeleton { annotation_id, .. } = &a.revision_source
                    && (self.current_annotation(&a.annotation_id).is_none()
                        || self.migration_companion_is_derived(annotation_id))
                {
                    inputs
                        .companion_changes
                        .insert(a.annotation_id.clone(), annotation_id.clone());
                }
                inputs.record_annotation(
                    self,
                    &a.task_id,
                    &a.annotation_id,
                    a.object_group_id.as_ref(),
                );
                &a.task_id
            }
            EventPayload::AnnotationDeleted { annotation_id, .. } => {
                let a = self.current_annotation(annotation_id)?;
                if let RevisionSource::MigrationSkeleton {
                    annotation_id: source,
                    ..
                } = &a.revision_source
                    && self.migration_companion_is_derived(source)
                {
                    inputs
                        .companion_changes
                        .insert(annotation_id.clone(), source.clone());
                }
                inputs.record_annotation(
                    self,
                    &a.task_id,
                    annotation_id,
                    a.object_group_id.as_ref(),
                );
                &a.task_id
            }
            EventPayload::MigrationDispositionChanged {
                task_id,
                object_group_id,
                ..
            } => {
                inputs.record_group(self, task_id, object_group_id);
                task_id
            }
            _ => return None,
        };
        Some((task.clone(), inputs))
    }

    pub(crate) fn advance_correction_batch(
        &mut self,
        event: &EventLogEntry,
        observed: Option<(TaskId, CorrectionInputs)>,
        target_fingerprint: Option<String>,
    ) {
        let previous = self.correction_batch.take();
        if event.actor_role != DatasetRole::Reviewer {
            return;
        }
        let Some((receipt, index)) = event.event_id.batch_position() else {
            return;
        };
        let mut batch = match previous {
            Some(batch)
                if batch.receipt.as_str() == receipt
                    && batch.next_index == index
                    && batch.actor == event.actor_user_id
                    && batch.timestamp == event.timestamp =>
            {
                batch
            }
            _ if index == 0 => CorrectionBatch {
                receipt: EventId::from(receipt),
                next_index: 0,
                target_fingerprint,
                actor: event.actor_user_id.clone(),
                timestamp: event.timestamp,
                tasks: BTreeMap::new(),
            },
            _ => return,
        };
        if let Some((task, inputs)) = observed {
            let first = batch.tasks.entry(task).or_default();
            first.companion_changes.extend(inputs.companion_changes);
            for (id, before) in inputs.annotations {
                first.annotations.entry(id).or_insert(before);
            }
            for (id, before) in inputs.groups {
                first.groups.entry(id).or_insert(before);
            }
        }
        batch.next_index = index + 1;
        self.correction_batch = Some(batch);
    }
}

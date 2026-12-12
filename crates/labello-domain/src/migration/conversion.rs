use crate::*;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConversionSelection {
    pub job_id: String,
    pub event_id: EventId,
    pub captured_at: Timestamp,
    pub policy_revision: u16,
    pub adopted: bool,
    pub source_config: String,
    pub destination_config: String,
    pub set: MigrationTargetSetInitialization,
    pub versions: BTreeMap<AnnotationId, FrozenGuide>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrozenGuide {
    pub version: u32,
    pub fingerprint: String,
    pub deleted: bool,
}

impl FrozenGuide {
    pub fn capture(annotation: &AnnotationVersion) -> Self {
        // Deletion marks an existing version in place. Bind its immutable fields separately.
        let mut content = annotation.clone();
        content.deleted = false;
        let bytes = serde_json::to_vec(&content).expect("serializable annotation version");
        Self {
            version: annotation.version,
            deleted: annotation.deleted,
            fingerprint: blake3::hash(&bytes).to_hex().to_string(),
        }
    }
}

impl ImageState {
    pub(crate) fn apply_conversion(
        &mut self,
        selection: &ConversionSelection,
        event: &EventLogEntry,
    ) -> DomainResult<()> {
        let invalid =
            || DomainError::InvalidMigration("invalid frozen conversion selection".into());
        let set = &selection.set;
        let adopted = self.migration_target_sets.get(&set.target_task_id);
        if uuid::Uuid::parse_str(&selection.job_id).is_err()
            || [&selection.source_config, &selection.destination_config]
                .iter()
                .any(|hash| blake3::Hash::from_hex(hash).is_err())
            || set.dataset_id.validate_path_segment().is_err()
            || set.target_task_id.validate_path_segment().is_err()
            || set.guide_task_id.validate_path_segment().is_err()
            || event.actor_role != DatasetRole::DataAdmin
            || selection.event_id != event.event_id
            || selection.captured_at != event.timestamp
            || selection.policy_revision != 1
            || set.guide_task_id == set.target_task_id
            || self.conversions.contains_key(&set.target_task_id)
            || selection.adopted != adopted.is_some()
            || adopted.is_some_and(|existing| existing != set)
            || selection.versions.len() != set.targets.len()
            || set.targets.len() > MAX_MIGRATION_TARGETS_PER_EVENT
            || migration_target_set_hash(
                &MigrationHashContext {
                    dataset_id: &set.dataset_id,
                    image_id: &self.image_id,
                    guide_task_id: &set.guide_task_id,
                    target_task_id: &set.target_task_id,
                },
                &set.targets,
            )? != set.target_set_hash
        {
            return Err(invalid());
        }
        let mut outputs = BTreeSet::new();
        let mut guides = BTreeSet::new();
        let mut dispositions = BTreeMap::new();
        let mut changed = Vec::new();
        for target in &set.targets {
            let guide = self
                .current_annotation(&target.guide_annotation_id)
                .ok_or_else(invalid)?;
            let frozen = selection
                .versions
                .get(&target.guide_annotation_id)
                .ok_or_else(invalid)?;
            if target
                .reserved_skeleton_annotation_id
                .validate_path_segment()
                .is_err()
                || target.object_group_id.validate_path_segment().is_err()
                || guide.task_id != set.guide_task_id
                || guide.annotation_type != AnnotationType::BoundingBox
                || !guides.insert(&target.guide_annotation_id)
                || !outputs.insert(&target.reserved_skeleton_annotation_id)
                || dispositions
                    .insert(
                        target.object_group_id.clone(),
                        MigrationDisposition::pending(),
                    )
                    .is_some()
                || (adopted.is_none()
                    && self
                        .annotations
                        .contains_key(&target.reserved_skeleton_annotation_id))
                || !self.annotations[&target.guide_annotation_id]
                    .iter()
                    .any(|v| {
                        v.version == frozen.version
                            && (adopted.is_some() || !frozen.deleted)
                            && FrozenGuide::capture(v).fingerprint == frozen.fingerprint
                    })
            {
                return Err(invalid());
            }
            if guide.version != frozen.version || guide.deleted != frozen.deleted {
                changed.push((target.object_group_id.clone(), guide.deleted));
            }
        }
        if adopted.is_none() {
            self.migration_dispositions
                .insert(set.target_task_id.clone(), dispositions);
            self.migration_target_sets
                .insert(set.target_task_id.clone(), set.clone());
        }
        for (group, deleted) in changed {
            let markers = self
                .migration_dependencies
                .entry(set.target_task_id.clone())
                .or_default();
            let marker_version = markers.get(&group).map_or(1, |m| m.marker_version + 1);
            markers.insert(
                group.clone(),
                MigrationDependencyMarker {
                    marker_version,
                    kind: if deleted {
                        MigrationDependencyKind::GuideUnavailable
                    } else {
                        MigrationDependencyKind::CorrectionRequired
                    },
                    required_disposition_version: self.migration_dispositions[&set.target_task_id]
                        [&group]
                        .disposition_version,
                    event_id: event.event_id.clone(),
                    timestamp: event.timestamp,
                },
            );
            self.migration_confirmations.remove(&set.target_task_id);
        }
        if selection.adopted {
            self.transfer_legacy_visits(set, event);
        }
        self.conversions
            .insert(set.target_task_id.clone(), selection.clone());
        Ok(())
    }

    fn transfer_legacy_visits(
        &mut self,
        set: &MigrationTargetSetInitialization,
        event: &EventLogEntry,
    ) {
        let leases: Vec<_> = self
            .assignments
            .iter()
            .filter(|a| {
                a.task_id == set.target_task_id
                    && a.kind == AssignmentKind::Annotation
                    && a.status == AssignmentStatus::Active
                    && !self.workflow_assignments.contains_key(&a.assignment_id)
            })
            .map(|a| a.assignment_id.clone())
            .collect();
        for lease in leases {
            let visits = self.unvisited_migration_targets(set, &lease);
            self.adopt_migration_visits(&set.target_task_id, &lease, &visits, event);
        }
    }

    pub(crate) fn unvisited_migration_targets(
        &self,
        set: &MigrationTargetSetInitialization,
        lease: &AssignmentId,
    ) -> BTreeMap<ObjectGroupId, u32> {
        let Some(pass) = self
            .migration_passes
            .values()
            .filter(|p| p.task_id == set.target_task_id && p.assignment_id == *lease)
            .max_by_key(|p| p.started_at)
        else {
            return BTreeMap::new();
        };
        set.targets
            .iter()
            .filter_map(|target| {
                let disposition =
                    &self.migration_dispositions[&set.target_task_id][&target.object_group_id];
                let guide = self
                    .current_annotation(&target.guide_annotation_id)
                    .expect("validated guide");
                let visited = pass.items.iter().any(|item| {
                    item.matches_target_state(
                        &target.object_group_id,
                        guide.version,
                        guide.deleted,
                        disposition.disposition_version,
                    )
                });
                (!visited).then(|| {
                    (
                        target.object_group_id.clone(),
                        disposition.disposition_version,
                    )
                })
            })
            .collect()
    }

    pub(crate) fn adopt_migration_visits(
        &mut self,
        task: &TaskId,
        assignment: &AssignmentId,
        visits: &BTreeMap<ObjectGroupId, u32>,
        event: &EventLogEntry,
    ) {
        let lease = self
            .assignments
            .iter_mut()
            .find(|a| &a.assignment_id == assignment)
            .expect("validated lease");
        lease.status = AssignmentStatus::Cancelled;
        lease.updated_at = event.timestamp.max(lease.updated_at);
        for (group, version) in visits {
            self.migration_dependencies
                .entry(task.clone())
                .or_default()
                .entry(group.clone())
                .or_insert_with(|| MigrationDependencyMarker {
                    marker_version: 1,
                    kind: MigrationDependencyKind::ManualSelection,
                    required_disposition_version: *version,
                    event_id: event.event_id.clone(),
                    timestamp: event.timestamp,
                });
            self.migration_confirmations.remove(task);
        }
    }
}

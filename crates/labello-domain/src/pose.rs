//! Staged v4 pose wire types. Slot IDs occupy the name field in pinned geometry.
use std::collections::{BTreeMap, BTreeSet};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::*;

pub const POSE_SCHEMA_VERSION: u32 = 4;

pub fn pose_writes_enabled(version: u32) -> bool {
    version == POSE_SCHEMA_VERSION
}
/// The repository admits these wire values only on activated datasets.
pub(crate) fn validate_pose_write(version: u32) -> DomainResult<()> {
    if version == POSE_SCHEMA_VERSION {
        Ok(())
    } else {
        Err(invalid("pose writes require the v4 dataset upgrade"))
    }
}

pub fn validate_event_schema_version(version: u32) -> DomainResult<()> {
    if version == POSE_SCHEMA_VERSION {
        Ok(())
    } else {
        validate_supported_schema_version(version)
    }
}

fn invalid(message: &str) -> DomainError {
    DomainError::InvalidSchemaArtifact(message.into())
}

/// The digest covers order, IDs, required flags, edges and permitted states.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TemplatePin {
    pub template_id: TemplateId,
    pub revision: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TemplateRevision {
    pub template_id: TemplateId,
    pub layout: SkeletonSpec,
}

impl TemplateRevision {
    pub fn pin(&self) -> DomainResult<TemplatePin> {
        self.template_id
            .validate_path_segment()
            .map_err(|_| invalid("invalid template ID"))?;
        if !self.layout.has_valid_topology() {
            return Err(invalid("invalid template topology"));
        }
        let encoded = serde_json::to_vec(&self.layout).expect("serializable skeleton layout");
        Ok(TemplatePin {
            template_id: self.template_id.clone(),
            revision: blake3::hash(&encoded).to_hex().to_string(),
        })
    }

    pub fn task_with_layout<'a>(
        task: &'a TaskDefinition,
        revision: Option<&Self>,
    ) -> std::borrow::Cow<'a, TaskDefinition> {
        let mut effective = std::borrow::Cow::Borrowed(task);
        if let Some(r) = revision
            && task.skeleton.as_ref() != Some(&r.layout)
        {
            effective.to_mut().skeleton = Some(r.layout.clone());
        }
        effective
    }

    /// A historical assignment fingerprint binds the entire candidate definition.
    /// Legacy names are the identities only within this proven baseline.
    pub fn legacy(task: &TaskDefinition, context: &WorkflowAssignmentContext) -> Option<Self> {
        if task.annotation_type != AnnotationType::Skeleton
            || workflow_task_fingerprint(task) != context.task_fingerprint
        {
            return None;
        }
        Self::from_task(task)
    }

    pub fn from_task(task: &TaskDefinition) -> Option<Self> {
        let revision = Self {
            template_id: TemplateId::new(format!(
                "legacy-{}",
                blake3::hash(task.task_id.as_str().as_bytes()).to_hex()
            )),
            layout: task.skeleton.clone()?,
        };
        revision.pin().ok()?;
        Some(revision)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SlotPresentation {
    pub label: String,
    pub description: Option<String>,
    pub color: Option<String>,
}

/// Each old slot has exactly one entry. Drop retires it. New slots with no
/// predecessor must be listed explicitly.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SlotMapping {
    pub from: TemplatePin,
    pub to: TemplatePin,
    pub previous: BTreeMap<String, SlotDestination>,
    pub added: BTreeSet<String>,
}

impl SlotMapping {
    pub fn validate(&self, old: &TemplateRevision, new: &TemplateRevision) -> DomainResult<()> {
        let ids = |layout: &SkeletonSpec| {
            layout
                .keypoints
                .iter()
                .map(|p| p.name.clone())
                .collect::<BTreeSet<_>>()
        };
        let before = ids(&old.layout);
        let after = ids(&new.layout);
        let targets: BTreeSet<_> = self
            .previous
            .values()
            .filter_map(SlotDestination::target)
            .cloned()
            .collect();
        if self.from != old.pin()?
            || self.to != new.pin()?
            || self.from == self.to
            || old.template_id != new.template_id
            || self.previous.keys().cloned().collect::<BTreeSet<_>>() != before
            || targets.len()
                != self
                    .previous
                    .values()
                    .filter_map(SlotDestination::target)
                    .count()
            || !targets.is_disjoint(&self.added)
            || targets.union(&self.added).cloned().collect::<BTreeSet<_>>() != after
            || before
                .intersection(&after)
                .any(|id| self.previous[id].target() != Some(id))
        {
            return Err(invalid(
                "slot mapping does not account for the two revisions",
            ));
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(
    tag = "state",
    content = "point",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum PoseSlot {
    Positioned(NormalizedPoint),
    Occluded(NormalizedPoint),
    Absent,
    Unanswered,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PoseDraft {
    pub pin: TemplatePin,
    /// One value for every slot in the pinned order.
    pub slots: Vec<PoseSlot>,
}

impl PoseDraft {
    pub fn geometry(&self, revision: &TemplateRevision) -> DomainResult<SkeletonGeometry> {
        if revision.pin()? != self.pin || self.slots.len() != revision.layout.keypoints.len() {
            return Err(invalid("draft does not match its pinned layout"));
        }
        let mut keypoints = Vec::new();
        for (value, spec) in self.slots.iter().zip(&revision.layout.keypoints) {
            let (state, point) = match value {
                PoseSlot::Positioned(p) => (KeypointState::Visible, Some(*p)),
                PoseSlot::Occluded(p) if revision.layout.allow_hidden => {
                    (KeypointState::Hidden, Some(*p))
                }
                PoseSlot::Absent if revision.layout.allow_absent => (KeypointState::Absent, None),
                PoseSlot::Unanswered => continue,
                _ => return Err(invalid("slot state is forbidden by its pinned layout")),
            };
            let keypoint = KeypointAnnotation {
                name: spec.name.clone(),
                state,
                point,
            };
            keypoint.validate()?;
            keypoints.push(keypoint);
        }
        Ok(SkeletonGeometry { keypoints })
    }
}

mod replay;
mod writer;
pub use replay::*;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TemplateHistory {
    pub revisions: Vec<TemplateRevision>,
    pub mappings: Vec<SlotMapping>,
    pub presentation: BTreeMap<String, SlotPresentation>,
}

impl TemplateHistory {
    pub fn validate_update(&self, previous: &Self) -> DomainResult<()> {
        if !self.revisions.starts_with(&previous.revisions)
            || !self.mappings.starts_with(&previous.mappings)
        {
            return Err(invalid(
                "a used template revision or mapping was overwritten",
            ));
        }
        self.validate()
    }

    pub fn validate(&self) -> DomainResult<()> {
        let Some(current) = self.revisions.last() else {
            return Err(invalid("template has no revision"));
        };
        current.pin()?;
        if self.mappings.len() != self.revisions.len() - 1
            || self
                .presentation
                .keys()
                .any(|id| !current.layout.keypoints.iter().any(|p| &p.name == id))
        {
            return Err(invalid("invalid template history or presentation"));
        }
        let mut retired = BTreeSet::new();
        for (pair, mapping) in self.revisions.windows(2).zip(&self.mappings) {
            mapping.validate(&pair[0], &pair[1])?;
            if pair[1]
                .layout
                .keypoints
                .iter()
                .any(|slot| retired.contains(&slot.name))
            {
                return Err(invalid("retired template slot reused"));
            }
            for (id, destination) in &mapping.previous {
                if destination.target() != Some(id) {
                    retired.insert(id.clone());
                }
            }
        }
        Ok(())
    }
}

/// TOML has no null value. A dropped slot therefore needs its own tag.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(
    tag = "kind",
    content = "slot",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum SlotDestination {
    Keep(String),
    Drop,
}

impl SlotDestination {
    fn target(&self) -> Option<&String> {
        match self {
            Self::Keep(id) => Some(id),
            Self::Drop => None,
        }
    }
}

impl PoseDraft {
    /// Only call with the assignment that owned the legacy draft. A mismatch or
    /// duplicate leaves the source geometry on its historical read-only path.
    pub fn from_legacy(
        task: &TaskDefinition,
        context: &WorkflowAssignmentContext,
        geometry: &SkeletonGeometry,
    ) -> Option<Self> {
        let revision = TemplateRevision::legacy(task, context)?;
        geometry.validate().ok()?;
        let mut slots = vec![PoseSlot::Unanswered; revision.layout.keypoints.len()];
        let mut seen = BTreeSet::new();
        for point in &geometry.keypoints {
            let index = revision
                .layout
                .keypoints
                .iter()
                .position(|p| p.name == point.name)?;
            if !seen.insert(index) {
                return None;
            }
            slots[index] = match point.state {
                KeypointState::Visible => PoseSlot::Positioned(point.point?),
                KeypointState::Hidden => PoseSlot::Occluded(point.point?),
                KeypointState::Absent => PoseSlot::Unanswered,
            };
        }
        let draft = Self {
            pin: revision.pin().ok()?,
            slots,
        };
        draft.geometry(&revision).ok()?;
        Some(draft)
    }
}
type DraftInput<'a> = (Option<(&'a AnnotationId, u32)>, &'a SkeletonGeometry);

impl ReviewCorrectionChange {
    pub fn pose_target<'a>(
        &'a self,
        state: &'a ImageState,
        task: &TaskId,
    ) -> Option<(&'a AnnotationId, u32)> {
        match self {
            Self::Edit {
                annotation_id,
                expected_version,
                ..
            } => Some((annotation_id, *expected_version)),
            Self::MigrationObject {
                object_group_id, ..
            } => state
                .migration_target(task, object_group_id)
                .ok()
                .and_then(|t| state.current_annotation(&t.reserved_skeleton_annotation_id))
                .map(|a| (&a.annotation_id, a.version)),
            _ => None,
        }
    }
}

impl WorkflowEvent {
    /// Resolve each geometry against its actual target before the accompanying event is applied.
    fn pose_draft_inputs<'a>(
        &'a self,
        state: &'a ImageState,
    ) -> Option<(&'a AssignmentId, Vec<DraftInput<'a>>)> {
        match self {
            Self::DraftSaved {
                assignment_id,
                task_id,
                geometry,
                ..
            } => {
                let item = &state.workflow_assignments.get(assignment_id)?.item;
                let target = state.active_annotations().find(|a| {
                    a.task_id == *task_id && state.workflow_object_matches_annotation(item, a)
                });
                Some((
                    assignment_id,
                    geometry
                        .as_skeleton()
                        .map(|g| (target.map(|a| (&a.annotation_id, a.version)), g))
                        .into_iter()
                        .collect(),
                ))
            }
            Self::EditsSaved {
                assignment_id,
                task_id,
                edits,
                ..
            } => Some((
                assignment_id,
                edits
                    .changes
                    .iter()
                    .filter_map(|change| {
                        let skeleton = match change {
                            ReviewCorrectionChange::Edit { geometry, .. }
                            | ReviewCorrectionChange::Add { geometry, .. } => {
                                geometry.as_skeleton()?
                            }
                            ReviewCorrectionChange::MigrationObject {
                                replacement: MigrationReviewCorrection::Skeleton { skeleton },
                                ..
                            } => skeleton,
                            _ => return None,
                        };
                        Some((change.pose_target(state, task_id), skeleton))
                    })
                    .collect(),
            )),
            _ => None,
        }
    }
}

impl EventLogEntry {
    pub fn bind_pose_command_drafts(&mut self, state: &ImageState) -> DomainResult<()> {
        let EventPayload::Workflow { event } = &self.payload else {
            return Ok(());
        };
        let Some((id, inputs)) = event.pose_draft_inputs(state) else {
            return Ok(());
        };
        if !inputs.is_empty() {
            let history = state
                .pose_history
                .as_ref()
                .ok_or_else(|| invalid("pose draft needs a pinned assignment"))?;
            let default = history
                .assignments
                .get(id)
                .ok_or_else(|| invalid("pose draft needs a pinned assignment"))?;
            let drafts = inputs
                .into_iter()
                .map(|(target, geometry)| {
                    PoseDraft::from_pinned(history.target_revision(default, target)?, geometry)
                })
                .collect::<DomainResult<_>>()?;
            self.pose = Some(PoseFacts::Drafts { drafts });
        }
        Ok(())
    }
}

#[cfg(test)]
mod writer_tests {
    use super::*;
    #[test]
    fn activated_writer_replays_skipped_four_state_drafts_for_the_next_worker() {
        let mut state = ImageState::new("img_1".into());
        let lines = include_str!("../tests/fixtures/mixed-events.jsonl")
            .lines()
            .chain(include_str!("../tests/fixtures/pose-v4.jsonl").lines());
        for line in lines {
            let mut event: EventLogEntry = serde_json::from_str(line).unwrap();
            if matches!(event.pose, Some(PoseFacts::Drafts { .. })) {
                let expected = event.pose.take();
                event.bind_pose_command_drafts(&state).unwrap();
                assert_eq!(event.pose, expected);
            }
            let bytes = serde_json::to_vec(&event).unwrap();
            state
                .apply_event(&serde_json::from_slice(&bytes).unwrap())
                .unwrap();
        }
        assert!(matches!(
            &state.resumed_pose_drafts(&"b".into()).unwrap().unwrap()[0].slots[..],
            [
                PoseSlot::Positioned(_),
                PoseSlot::Occluded(_),
                PoseSlot::Absent,
                PoseSlot::Unanswered
            ]
        ));
    }
}

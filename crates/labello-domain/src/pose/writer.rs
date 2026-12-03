//! Attach facts to an event prepared by an admitted repository before simulation.
use super::*;

impl EventLogEntry {
    pub fn prepare_v4(
        &mut self,
        state: &ImageState,
        metadata: &DatasetMetadata,
    ) -> DomainResult<()> {
        self.prepare_v4_for_assignment(state, metadata, None)
    }

    pub fn prepare_v4_for_assignment(
        &mut self,
        state: &ImageState,
        metadata: &DatasetMetadata,
        authoring_assignment: Option<&AssignmentId>,
    ) -> DomainResult<()> {
        if metadata.schema_version != POSE_SCHEMA_VERSION {
            return Err(invalid("v4 dataset required"));
        }
        self.schema_version = POSE_SCHEMA_VERSION;
        if self.pose.is_some() {
            return Ok(());
        }
        let revision_for = |task: &TaskId| {
            metadata
                .pose_templates
                .get(task)
                .and_then(|h| h.revisions.last())
                .cloned()
                .ok_or_else(|| invalid("pose task requires an explicit template mapping"))
        };
        let pin_for = |id: &AssignmentId| {
            state
                .pose_history
                .as_ref()
                .and_then(|h| h.assignments.get(id))
                .cloned()
                .ok_or_else(|| invalid("pose assignment requires a revision pin"))
        };
        let assignment_fact = |assignment: &Assignment| -> DomainResult<Option<PoseFacts>> {
            if assignment.status == AssignmentStatus::Active
                && metadata
                    .task(&assignment.task_id)
                    .is_some_and(|t| t.annotation_type == AnnotationType::Skeleton)
                && !state
                    .pose_history
                    .as_ref()
                    .is_some_and(|h| h.assignments.contains_key(&assignment.assignment_id))
            {
                let revision = revision_for(&assignment.task_id)?;
                if state
                    .assignments
                    .iter()
                    .any(|old| old.assignment_id == assignment.assignment_id)
                {
                    let proven = state
                        .workflow_assignments
                        .get(&assignment.assignment_id)
                        .and_then(|context| {
                            TemplateRevision::legacy(metadata.task(&assignment.task_id)?, context)
                        });
                    if proven.as_ref() != Some(&revision) {
                        return Err(invalid(
                            "historical assignment needs explicit template mapping",
                        ));
                    }
                }
                return Ok(Some(PoseFacts::Assignment { revision }));
            }
            Ok(None)
        };
        let annotation_fact = |annotation: &AnnotationVersion,
                               correction: Option<&AssignmentId>|
         -> DomainResult<Option<PoseFacts>> {
            if annotation.geometry.as_skeleton().is_none() {
                return Ok(None);
            }
            if correction.is_none()
                && self.actor_role == DatasetRole::DataAdmin
                && matches!(annotation.revision_source, RevisionSource::Human { .. })
            {
                let previous = state
                    .pose_history
                    .as_ref()
                    .and_then(|history| history.annotations.get(&annotation.annotation_id))
                    .and_then(|versions| versions.last_key_value())
                    .map(|(_, revision)| revision.clone());
                let revision = match previous {
                    Some(revision) => revision,
                    None => revision_for(&annotation.task_id)?,
                };
                return Ok(Some(PoseFacts::Annotations {
                    assignment_id: None,
                    revisions: [(annotation.annotation_id.clone(), revision)].into(),
                }));
            }
            let kind = if matches!(
                annotation.revision_source,
                RevisionSource::ReviewerCorrection { .. }
            ) {
                AssignmentKind::Review
            } else {
                AssignmentKind::Annotation
            };
            let mut candidates = state.assignments.iter().filter(|a| {
                a.task_id == annotation.task_id
                    && a.kind == kind
                    && a.assigned_to == self.actor_user_id
                    && a.has_live_lease_at(self.timestamp)
                    && authoring_assignment.is_none_or(|id| id == &a.assignment_id)
                    && correction.is_none_or(|id| id == &a.assignment_id)
            });
            let owner = candidates
                .next()
                .ok_or_else(|| invalid("pose write needs a live authoring assignment"))?;
            if candidates.next().is_some() {
                return Err(invalid("ambiguous pose authoring assignment"));
            }
            Ok(Some(PoseFacts::Annotations {
                assignment_id: Some(owner.assignment_id.clone()),
                revisions: [(
                    annotation.annotation_id.clone(),
                    pin_for(&owner.assignment_id)?,
                )]
                .into(),
            }))
        };
        self.pose = match &self.payload {
            EventPayload::AssignmentUpdated { assignment }
            | EventPayload::ReviewAssignmentOpened { assignment, .. } => {
                assignment_fact(assignment)?
            }
            EventPayload::AnnotationVersionCreated { annotation, .. } => {
                annotation_fact(annotation, None)?
            }
            EventPayload::ReviewerCorrectionRecorded {
                annotation,
                correction,
                ..
            } => annotation_fact(annotation, Some(&correction.assignment_id))?,
            EventPayload::Workflow { event } => match event.as_ref() {
                WorkflowEvent::AssignmentOpened { assignment, .. } => assignment_fact(assignment)?,
                WorkflowEvent::DraftSaved {
                    geometry,
                    assignment_id,
                    ..
                } => geometry
                    .as_skeleton()
                    .map(|pose| draft_facts(&pin_for(assignment_id)?, &[pose]))
                    .transpose()?,
                WorkflowEvent::EditsSaved {
                    edits,
                    assignment_id,
                    ..
                } => {
                    let poses: Vec<_> = edits
                        .changes
                        .iter()
                        .filter_map(|change| match change {
                            ReviewCorrectionChange::Edit { geometry, .. }
                            | ReviewCorrectionChange::Add { geometry, .. } => {
                                geometry.as_skeleton()
                            }
                            ReviewCorrectionChange::MigrationObject {
                                replacement: MigrationReviewCorrection::Skeleton { skeleton },
                                ..
                            } => Some(skeleton),
                            _ => None,
                        })
                        .collect();
                    if poses.is_empty() {
                        None
                    } else {
                        Some(draft_facts(&pin_for(assignment_id)?, &poses)?)
                    }
                }
                _ => None,
            },
            _ => None,
        };
        Ok(())
    }
}

fn draft_facts(
    revision: &TemplateRevision,
    poses: &[&SkeletonGeometry],
) -> DomainResult<PoseFacts> {
    let drafts = poses
        .iter()
        .map(|geometry| PoseDraft::from_pinned(revision, geometry))
        .collect::<DomainResult<_>>()?;
    Ok(PoseFacts::Drafts { drafts })
}

impl PoseDraft {
    pub(super) fn from_pinned(
        revision: &TemplateRevision,
        geometry: &SkeletonGeometry,
    ) -> DomainResult<Self> {
        let mut slots = vec![PoseSlot::Unanswered; revision.layout.keypoints.len()];
        for point in &geometry.keypoints {
            let index = revision
                .layout
                .keypoints
                .iter()
                .position(|p| p.name == point.name)
                .ok_or_else(|| invalid("unknown pinned draft slot"))?;
            if slots[index] != PoseSlot::Unanswered {
                return Err(invalid("duplicate pinned draft slot"));
            }
            slots[index] = match (&point.state, point.point) {
                (KeypointState::Visible, Some(p)) => PoseSlot::Positioned(p),
                (KeypointState::Hidden, Some(p)) => PoseSlot::Occluded(p),
                (KeypointState::Absent, None) => PoseSlot::Absent,
                _ => return Err(invalid("invalid draft point")),
            };
        }
        let draft = Self {
            pin: revision.pin()?,
            slots,
        };
        draft.geometry(revision)?;
        Ok(draft)
    }
}

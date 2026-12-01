use super::*;

/// Each fact is bound to the owner(s) of the accompanying event payload.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum PoseFacts {
    Assignment {
        revision: TemplateRevision,
    },
    Annotations {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        assignment_id: Option<AssignmentId>,
        revisions: BTreeMap<AnnotationId, TemplateRevision>,
    },
    Drafts {
        drafts: Vec<PoseDraft>,
    },
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PoseHistory {
    pub assignments: BTreeMap<AssignmentId, TemplateRevision>,
    pub annotations: BTreeMap<AnnotationId, BTreeMap<u32, TemplateRevision>>,
    /// Indexed by WorkflowDraft or WorkflowEditDraft sequence (independent of actor).
    pub drafts: BTreeMap<u64, Vec<PoseDraft>>,
}

impl PoseHistory {
    pub(crate) fn apply(
        &mut self,
        event: &EventLogEntry,
        assignments: &[Assignment],
    ) -> DomainResult<()> {
        let facts = event.pose.as_ref();
        match &event.payload {
            EventPayload::Workflow { event: workflow } => match workflow.as_ref() {
                WorkflowEvent::AssignmentOpened {
                    assignment,
                    context,
                } => {
                    if let Some(PoseFacts::Assignment { revision }) = facts {
                        if context
                            .source_assignment_id
                            .as_ref()
                            .and_then(|id| self.assignments.get(id))
                            .is_some_and(|source| source != revision)
                        {
                            return Err(invalid("history assignment changed its template pin"));
                        }
                        revision.pin()?;
                        self.assignments
                            .insert(assignment.assignment_id.clone(), revision.clone());
                        return Ok(());
                    }
                }
                WorkflowEvent::DraftSaved {
                    assignment_id,
                    geometry,
                    ..
                } => {
                    return self.record_drafts(
                        event,
                        assignment_id,
                        geometry.as_skeleton().into_iter(),
                    );
                }
                WorkflowEvent::EditsSaved {
                    assignment_id,
                    edits,
                    ..
                } => {
                    let poses = edits.changes.iter().filter_map(|change| match change {
                        ReviewCorrectionChange::Edit { geometry, .. }
                        | ReviewCorrectionChange::Add { geometry, .. } => geometry.as_skeleton(),
                        ReviewCorrectionChange::MigrationObject {
                            replacement: MigrationReviewCorrection::Skeleton { skeleton },
                            ..
                        } => Some(skeleton),
                        _ => None,
                    });
                    return self.record_drafts(event, assignment_id, poses);
                }
                _ => {}
            },
            EventPayload::AssignmentUpdated { assignment }
            | EventPayload::ReviewAssignmentOpened { assignment, .. } => {
                if let Some(PoseFacts::Assignment { revision }) = facts {
                    if assignment.status != AssignmentStatus::Active
                        || self.assignments.contains_key(&assignment.assignment_id)
                    {
                        return Err(invalid(
                            "assignment template pin already set or assignment inactive",
                        ));
                    }
                    revision.pin()?;
                    self.assignments
                        .insert(assignment.assignment_id.clone(), revision.clone());
                    return Ok(());
                }
            }
            EventPayload::AnnotationVersionCreated { annotation, .. } => {
                let kind = match annotation.revision_source {
                    RevisionSource::ReviewerCorrection { .. } => AssignmentKind::Review,
                    _ => AssignmentKind::Annotation,
                };
                if event.actor_role == DatasetRole::DataAdmin
                    && event.actor_user_id == annotation.author_user_id
                    && matches!(annotation.revision_source, RevisionSource::Human { .. })
                    && let Some(PoseFacts::Annotations {
                        assignment_id: None,
                        revisions,
                    }) = facts
                {
                    if let Some((_, previous)) = self
                        .annotations
                        .get(&annotation.annotation_id)
                        .and_then(|versions| versions.last_key_value())
                        && revisions.get(&annotation.annotation_id) != Some(previous)
                    {
                        return Err(invalid("repair changed the annotation template pin"));
                    }
                } else {
                    self.validate_authoring_revision(event, assignments, annotation, kind)?;
                }
                return self.record_annotations(facts, std::slice::from_ref(annotation));
            }
            EventPayload::ReviewerCorrectionRecorded {
                annotation,
                correction,
                ..
            } => {
                if let Some(PoseFacts::Annotations { assignment_id, .. }) = facts
                    && assignment_id.as_ref() != Some(&correction.assignment_id)
                {
                    return Err(invalid("incorrect pose correction assignment"));
                }
                self.validate_authoring_revision(
                    event,
                    assignments,
                    annotation,
                    AssignmentKind::Review,
                )?;
                return self.record_annotations(facts, std::slice::from_ref(annotation.as_ref()));
            }
            EventPayload::ImportInitialized { annotations, .. } => {
                if matches!(
                    facts,
                    Some(PoseFacts::Annotations {
                        assignment_id: Some(_),
                        ..
                    })
                ) {
                    return Err(invalid("import cannot have an authoring assignment"));
                }
                return self.record_annotations(facts, annotations);
            }
            _ => {}
        }
        if facts.is_some() {
            return Err(invalid("pose facts do not belong to this event"));
        }
        Ok(())
    }

    fn validate_authoring_revision(
        &self,
        event: &EventLogEntry,
        assignments: &[Assignment],
        annotation: &AnnotationVersion,
        kind: AssignmentKind,
    ) -> DomainResult<()> {
        if annotation.geometry.as_skeleton().is_none() {
            return Ok(());
        }
        let Some(PoseFacts::Annotations {
            assignment_id: Some(id),
            revisions,
        }) = &event.pose
        else {
            return Err(invalid("pose annotation needs its authoring assignment"));
        };
        if !assignments.iter().any(|assignment| {
            &assignment.assignment_id == id
                && assignment.task_id == annotation.task_id
                && assignment.assigned_to == event.actor_user_id
                && assignment.assigned_to == annotation.author_user_id
                && assignment.kind == kind
                && assignment.has_live_lease_at(event.timestamp)
        }) {
            return Err(invalid("invalid pose authoring assignment"));
        }
        let required = self
            .assignments
            .get(id)
            .ok_or_else(|| invalid("unpinned pose authoring assignment"))?;
        if revisions.get(&annotation.annotation_id) != Some(required) {
            return Err(invalid("annotation differs from authoring assignment pin"));
        }
        Ok(())
    }

    fn record_annotations(
        &mut self,
        facts: Option<&PoseFacts>,
        annotations: &[AnnotationVersion],
    ) -> DomainResult<()> {
        let poses = annotations
            .iter()
            .filter(|a| matches!(a.geometry, AnnotationGeometry::Skeleton(_)));
        let Some(PoseFacts::Annotations { revisions, .. }) = facts else {
            return if facts.is_none() && poses.count() == 0 {
                Ok(())
            } else {
                Err(invalid("missing annotation template revisions"))
            };
        };
        if revisions.is_empty() || revisions.len() != poses.clone().count() {
            return Err(invalid("wrong number of annotation pins"));
        }
        for annotation in poses {
            let revision = revisions
                .get(&annotation.annotation_id)
                .ok_or_else(|| invalid("missing annotation pin"))?;
            revision.pin()?;
            let geometry = annotation
                .geometry
                .as_skeleton()
                .expect("filtered skeleton");
            revision.layout.validate_final_skeleton(geometry)?;
            self.annotations
                .entry(annotation.annotation_id.clone())
                .or_default()
                .insert(annotation.version, revision.clone());
        }
        Ok(())
    }

    fn record_drafts<'a>(
        &mut self,
        event: &EventLogEntry,
        id: &AssignmentId,
        mut poses: impl Iterator<Item = &'a SkeletonGeometry>,
    ) -> DomainResult<()> {
        let Some(PoseFacts::Drafts { drafts }) = &event.pose else {
            return if event.pose.is_none() && poses.next().is_none() {
                Ok(())
            } else {
                Err(invalid("missing pinned pose drafts"))
            };
        };
        let revision = self
            .assignments
            .get(id)
            .ok_or_else(|| invalid("pose draft needs a pinned assignment"))?;
        for draft in drafts {
            let geometry = poses
                .next()
                .ok_or_else(|| invalid("missing edit geometry"))?;
            if PoseDraft::from_pinned(revision, geometry)? != *draft {
                return Err(invalid("draft slot values disagree with edit geometry"));
            }
        }
        if drafts.is_empty() || poses.next().is_some() {
            return Err(invalid("wrong number of pose drafts"));
        }
        self.drafts.insert(event.event_sequence, drafts.clone());
        Ok(())
    }
}

impl ImageState {
    /// Resolve the current server draft for this lease. The editable draft must
    /// still match the revision selected at claim time.
    pub fn resumed_pose_drafts(
        &self,
        assignment_id: &AssignmentId,
    ) -> DomainResult<Option<&[PoseDraft]>> {
        let Some(history) = self.pose_history.as_ref() else {
            return Ok(None);
        };
        let assignment = self
            .assignments
            .iter()
            .find(|a| &a.assignment_id == assignment_id)
            .ok_or_else(|| invalid("unknown assignment"))?;
        let context = self
            .workflow_assignments
            .get(assignment_id)
            .ok_or_else(|| invalid("unknown workflow assignment"))?;
        let sequence = if assignment.kind == AssignmentKind::Annotation
            && context.item != WorkflowItem::Overview
        {
            if let WorkflowItem::Object { object } = &context.item
                && self.workflow_annotation_confirmed(&assignment.task_id, object)
            {
                return Ok(None);
            }
            self.workflow_object_draft(&assignment.task_id, &context.item)
                .map(|draft| draft.sequence)
        } else {
            self.pending_workflow_edits(&assignment.task_id, &context.item, &assignment.kind)
                .map(|draft| draft.sequence)
        };
        let Some(drafts) = sequence.and_then(|seq| history.drafts.get(&seq)) else {
            return Ok(None);
        };
        let pin = history
            .assignments
            .get(assignment_id)
            .ok_or_else(|| invalid("unpinned assignment cannot resume pose draft"))?
            .pin()?;
        if drafts.iter().any(|d| d.pin != pin) {
            return Err(invalid("pose draft requires an explicit template mapping"));
        }
        Ok(Some(drafts))
    }
}

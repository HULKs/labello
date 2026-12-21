use super::*;
use labello_contract::annotation_work::*;
use labello_contract::review_work::*;
use labello_domain::{
    KeypointState, MigrationTarget, ReviewCorrectionChange as Change, TemplateRevision,
};

// Stored poses allow floating-point tolerance at the image boundary. The
// editor's normalized coordinates use the closed unit interval.
fn positioned(point: labello_domain::NormalizedPoint) -> EditorSlot {
    EditorSlot::Positioned {
        x: point.x.clamp(0.0, 1.0),
        y: point.y.clamp(0.0, 1.0),
    }
}

fn occluded(point: labello_domain::NormalizedPoint) -> EditorSlot {
    EditorSlot::Occluded {
        x: point.x.clamp(0.0, 1.0),
        y: point.y.clamp(0.0, 1.0),
    }
}

pub(super) fn history_index(
    history: &[labello_domain::WorkflowHistoryEntry],
    state: &ImageState,
    id: &AssignmentId,
) -> Option<usize> {
    let root = state.workflow_assignments[id]
        .source_assignment_id
        .as_ref()
        .unwrap_or(id);
    history
        .iter()
        .position(|entry| entry.assignment_id == *root && entry.image_id == state.image_id)
}

pub(super) fn migration_overview_ready(
    state: &ImageState,
    task: &TaskId,
    context: &WorkflowAssignmentContext,
) -> bool {
    context.item == WorkflowItem::Overview
        && state.workflow_pending_objects(task).is_empty()
        && matches!(
            state.migration_cursor(task, None),
            Ok(labello_domain::MigrationCursor::FullImage)
        )
        && (state.assignment_eligible(task)
            || (context.source_assignment_id.is_some()
                && state
                    .migration_confirmations
                    .get(task)
                    .is_some_and(|confirmation| {
                        state
                            .current_migration_state_hash(task)
                            .is_ok_and(|hash| hash == confirmation.state_hash)
                    })))
}

/// The displayed Overview lease owns the migration cursor until its selected
/// guide is resolved. An Objects lease always addresses its captured group.
pub(super) fn displayed_guide_group(
    state: &ImageState,
    task: &TaskId,
    item: &WorkflowItem,
) -> StorageResult<Option<labello_domain::ObjectGroupId>> {
    Ok(match item {
        WorkflowItem::Object {
            object: WorkflowObject::Migration { object_group_id },
        } => Some(object_group_id.clone()),
        WorkflowItem::Overview if state.conversions.contains_key(task) => {
            match state.migration_cursor(task, None)? {
                labello_domain::MigrationCursor::Object {
                    object_group_id, ..
                } => Some(object_group_id),
                labello_domain::MigrationCursor::FullImage => None,
            }
        }
        _ => None,
    })
}

fn editor_template(r: &TemplateRevision) -> StorageResult<EditorTemplate> {
    Ok(EditorTemplate {
        revision: r.pin()?.revision,
        allow_hidden: r.layout.allow_hidden,
        allow_absent: r.layout.allow_absent,
        required: r
            .layout
            .keypoints
            .iter()
            .filter(|k| k.required)
            .map(|k| k.name.clone())
            .collect(),
        edges: r
            .layout
            .edges
            .iter()
            .map(|e| [e.from.clone(), e.to.clone()])
            .collect(),
        keypoints: r.layout.keypoints.iter().map(|k| k.name.clone()).collect(),
    })
}

fn project_geometry(
    g: &AnnotationGeometry,
    partial: bool,
    template: Option<&EditorTemplate>,
) -> StorageResult<EditorGeometry> {
    Ok(match g {
        AnnotationGeometry::BoundingBox(b) => EditorGeometry::Box {
            x: b.x,
            y: b.y,
            width: b.width,
            height: b.height,
        },
        AnnotationGeometry::Skeleton(s) => {
            let t = template.ok_or_else(|| {
                StorageError::AssignmentConflict("pose template unavailable".into())
            })?;
            let slots = t
                .keypoints
                .iter()
                .map(|name| {
                    match s
                        .keypoints
                        .iter()
                        .find(|p| &p.name == name)
                        .map(|k| (&k.state, k.point))
                    {
                        Some((KeypointState::Visible, Some(p))) => positioned(p),
                        Some((KeypointState::Hidden, Some(p))) => occluded(p),
                        Some((KeypointState::Absent, _)) if !partial => EditorSlot::Absent,
                        _ => EditorSlot::Unanswered,
                    }
                })
                .collect();
            EditorGeometry::Pose {
                template_revision: t.revision.clone(),
                slots,
            }
        }
    })
}

impl DatasetRepository {
    pub(super) async fn project_workspace(
        &self,
        metadata: &DatasetMetadata,
        state: &ImageState,
        item: &mut ClaimedItem,
        independent_available: bool,
    ) -> StorageResult<()> {
        item.revision =
            self.workspace_revision(metadata, state, &item.assignment, item.generation)?;
        item.editor = self
            .editor_projection(
                metadata,
                state,
                &item.assignment,
                item.writable,
                &item.revision,
                independent_available,
            )
            .await?;
        Ok(())
    }

    pub(super) fn workspace_revision(
        &self,
        metadata: &DatasetMetadata,
        state: &ImageState,
        a: &Assignment,
        generation: u64,
    ) -> StorageResult<String> {
        let history = self.review_history_cache.workflow_history(
            &a.assigned_to,
            &WorkflowSelection {
                task_id: a.task_id.clone(),
                kind: a.kind.clone(),
                variant: state.workflow_assignments[&a.assignment_id].item.variant(),
            },
            metadata.workflow_queue.history_depth,
        )?;
        let bytes =
            serde_json::to_vec(&(box_revision(state, &a.assignment_id), generation, history))
                .expect("serializable work revision");
        Ok(blake3::hash(&bytes).to_hex().to_string())
    }

    async fn editor_projection(
        &self,
        metadata: &DatasetMetadata,
        state: &ImageState,
        a: &Assignment,
        writable: bool,
        target_token: &str,
        independent_available: bool,
    ) -> StorageResult<Option<AnnotationEditor>> {
        if !matches!(a.kind, AssignmentKind::Annotation | AssignmentKind::Review) {
            return Ok(None);
        }
        let task = metadata.task(&a.task_id).expect("validated task");
        let captured = &state.workflow_assignments[&a.assignment_id];
        let item = &captured.item;
        let revision = state
            .pose_history
            .as_ref()
            .and_then(|h| h.assignments.get(&a.assignment_id))
            .cloned()
            .or_else(|| TemplateRevision::legacy(task, captured));
        let template = revision.as_ref().map(editor_template).transpose()?;
        let geometry =
            |g: &AnnotationGeometry, partial| project_geometry(g, partial, template.as_ref());
        let history = metadata.pose_templates.get(&a.task_id);
        let mut historical_templates = std::collections::BTreeMap::new();
        let mut project_pose = |g: &AnnotationGeometry,
                                partial: bool,
                                target: Option<(&AnnotationId, u32)>,
                                draft: Option<&labello_domain::PoseDraft>|
         -> StorageResult<EditorGeometry> {
            if g.as_skeleton().is_none() {
                return geometry(g, partial);
            }
            let unavailable =
                || StorageError::AssignmentConflict("captured pose template unavailable".into());
            let default = revision.as_ref().ok_or_else(unavailable)?;
            let captured = if let Some(d) = draft {
                if default.pin()? == d.pin {
                    default
                } else {
                    history
                        .and_then(|h| {
                            h.revisions
                                .iter()
                                .find(|r| r.pin().as_ref().ok() == Some(&d.pin))
                        })
                        .ok_or_else(unavailable)?
                }
            } else if let Some((id, version)) = target {
                match state
                    .pose_history
                    .as_ref()
                    .and_then(|h| h.annotations.get(id))
                    .and_then(|v| v.get(&version))
                {
                    Some(r) => r,
                    None if history.is_some_and(|h| h.revisions.len() > 1) => {
                        return Err(unavailable());
                    }
                    None => default,
                }
            } else {
                default
            };
            if captured.template_id != default.template_id {
                return Err(unavailable());
            }
            let layout = if captured == default {
                template.as_ref().ok_or_else(unavailable)?
            } else {
                historical_templates
                    .entry(captured.pin()?.revision)
                    .or_insert(editor_template(captured)?)
            };
            if let Some(d) = draft {
                return Ok(EditorGeometry::Pose {
                    template_revision: layout.revision.clone(),
                    slots: d
                        .slots
                        .iter()
                        .map(|s| match s {
                            labello_domain::PoseSlot::Positioned(p) => positioned(*p),
                            labello_domain::PoseSlot::Occluded(p) => occluded(*p),
                            labello_domain::PoseSlot::Absent => EditorSlot::Absent,
                            labello_domain::PoseSlot::Unanswered => EditorSlot::Unanswered,
                        })
                        .collect(),
                });
            }
            project_geometry(g, partial, Some(layout))
        };
        let exclusions = state.bounding_box_exclusions();
        let mut annotations = Vec::new();
        let imported_overview = a.kind == AssignmentKind::Annotation
            && *item == WorkflowItem::Overview
            && task.manual_box_guide_migration.is_some()
            && !state.conversions.contains_key(&a.task_id);
        let mut guide_pose_ids = Vec::new();
        let mut companion_guides = Vec::new();
        let mut suppressed = Vec::new();
        for v in state
            .active_annotations()
            .filter(|v| v.task_id == a.task_id && state.workflow_object_matches_annotation(item, v))
        {
            let annotation = EditorAnnotation {
                annotation_id: v.annotation_id.to_string(),
                version: v.version,
                class_id: v.class_id.to_string(),
                geometry: project_pose(
                    &v.geometry,
                    false,
                    Some((&v.annotation_id, v.version)),
                    None,
                )?,
            };
            if let Some(retained) = exclusions.get(&v.annotation_id) {
                suppressed.push(SuppressedAnnotation {
                    annotation,
                    retained_annotation_id: retained.to_string(),
                });
            } else {
                if imported_overview && v.object_group_id.is_some() {
                    guide_pose_ids.push(annotation.annotation_id.clone());
                }
                if let Some(guide) = companion_guide(state, v) {
                    companion_guides.push(guide);
                }
                annotations.push(annotation);
            }
        }
        let mut suggestions = Vec::new();
        if let Some(preparation) = state.workflow_preparations.get(&a.task_id) {
            for suggestion in &preparation.prelabels {
                let in_scope = match item {
                    WorkflowItem::Overview => false,
                    WorkflowItem::Object {
                        object: WorkflowObject::Prelabel { suggestion_id },
                    } => suggestion_id == &suggestion.suggestion_id,
                    _ => false,
                };
                if in_scope && annotations.is_empty() && suppressed.is_empty() {
                    suggestions.push(EditorSuggestion {
                        confidence: suggestion.confidence,
                        suggestion_id: suggestion.suggestion_id.clone(),
                        class_id: suggestion.class_id.to_string(),
                        geometry: geometry(&suggestion.geometry, false)?,
                    });
                }
            }
        }
        let mut blocked = Vec::new();
        if !writable {
            blocked.push(EditorBlock::OwnedByAnotherWorkspace);
        }
        if !state.workflow_seen.contains_key(&a.assignment_id) {
            blocked.push(EditorBlock::DisplayRequired);
        }
        let migration_item = task.manual_box_guide_migration.is_some()
            && !matches!(
                item,
                WorkflowItem::Object {
                    object: WorkflowObject::Annotation { .. } | WorkflowObject::Prelabel { .. }
                }
            );
        let overview_confirm =
            migration_item && migration_overview_ready(state, &a.task_id, captured);
        let selection = state.conversions.get(&a.task_id);
        let conversion_guide = |target: &MigrationTarget| -> StorageResult<ConversionGuide> {
            let object_group_id = &target.object_group_id;
            let source = state
                .current_annotation(&target.guide_annotation_id)
                .ok_or_else(|| StorageError::InvalidAssignment("Guide is missing".into()))?;
            // ImportInitialized binds each guide at version 1. Later conversion
            // jobs capture the source version explicitly, including on adoption.
            let missing_version =
                || StorageError::InvalidAssignment("Frozen guide version is missing".into());
            let frozen_version = match selection {
                Some(s) => {
                    s.versions
                        .get(&source.annotation_id)
                        .ok_or_else(missing_version)?
                        .version
                }
                None => 1,
            };
            let frozen = state.annotations[&source.annotation_id]
                .iter()
                .find(|version| version.version == frozen_version)
                .ok_or_else(missing_version)?;
            Ok(ConversionGuide {
                annotation: EditorAnnotation {
                    annotation_id: source.annotation_id.to_string(),
                    version: source.version,
                    class_id: source.class_id.to_string(),
                    geometry: geometry(&source.geometry, false)?,
                },
                frozen_geometry: geometry(&frozen.geometry, false)?,
                disposition: display_disposition(
                    object_group_id,
                    &state.migration_dispositions[&a.task_id][object_group_id],
                ),
                output_id: target.reserved_skeleton_annotation_id.to_string(),
                frozen_version,
                deleted: source.deleted,
                requires_reconciliation: state
                    .migration_dependencies
                    .get(&a.task_id)
                    .and_then(|m| m.get(object_group_id))
                    .is_some_and(|marker| {
                        marker.kind != labello_domain::MigrationDependencyKind::ManualSelection
                    }),
            })
        };
        let guide = if a.kind == AssignmentKind::Annotation || item != &WorkflowItem::Overview {
            displayed_guide_group(state, &a.task_id, item)?
                .map(|group| conversion_guide(state.migration_target(&a.task_id, &group)?))
                .transpose()?
        } else {
            None
        };
        let conversion = selection
            .map(|selection| -> StorageResult<ImageConversion> {
                let skipped = state.skipped_migration_groups(&a.task_id);
                let guides = selection
                    .set
                    .targets
                    .iter()
                    .filter(|target| !skipped.contains(&target.object_group_id))
                    .map(conversion_guide)
                    .collect::<StorageResult<_>>()?;
                let discoveries: Vec<_> = state
                    .migration_discovered_skeletons(&a.task_id)
                    .into_iter()
                    .map(|pose| {
                        let link = state.migration_companions.get(&pose.annotation_id);
                        let current = state.migration_companion_box(&pose.annotation_id);
                        let companion = if current.is_none() {
                            CompanionStatus::Missing
                        } else if state.migration_companion_is_derived(&pose.annotation_id) {
                            CompanionStatus::Derived
                        } else {
                            CompanionStatus::Independent
                        };
                        ConversionDiscovery {
                            annotation_id: pose.annotation_id.to_string(),
                            version: pose.version,
                            box_annotation_id: link.map(|c| c.box_annotation_id.to_string()),
                            box_version: link
                                .and_then(|c| state.current_annotation(&c.box_annotation_id))
                                .map(|a| a.version),
                            derived_from_version: link.map(|c| c.skeleton_version),
                            companion,
                        }
                    })
                    .collect();
                let overview_confirmed =
                    state
                        .migration_confirmations
                        .get(&a.task_id)
                        .is_some_and(|c| {
                            state
                                .current_migration_state_hash(&a.task_id)
                                .is_ok_and(|hash| hash == c.state_hash)
                        });
                let companion_reviews = version_receipts(
                    state,
                    &selection.set.guide_task_id,
                    discoveries
                        .iter()
                        .filter_map(|d| Some((d.box_annotation_id.as_deref()?, d.box_version?))),
                );
                Ok(ImageConversion {
                    companion_reviews,
                    guides,
                    discoveries,
                    overview_confirmed,
                })
            })
            .transpose()?;
        if a.kind == AssignmentKind::Annotation
            && migration_item
            && !overview_confirm
            && guide.is_none()
        {
            blocked.push(EditorBlock::MigrationCommandRequired);
        }
        let pinned = state.resumed_pose_drafts(&a.assignment_id)?;
        let mut pins = pinned.into_iter().flatten();
        let mut disposition_pins = std::collections::BTreeMap::new();
        let mut draft = if let Some(d) = state.pending_workflow_edits(&a.task_id, item, &a.kind) {
            let mut changes = Vec::new();
            for c in &d.edits.changes {
                changes.push(match c {
                    Change::Add {
                        annotation_id,
                        class_id,
                        geometry: g,
                    } => EditorChange::Add {
                        annotation_id: annotation_id.to_string(),
                        class_id: class_id.to_string(),
                        geometry: project_pose(
                            g,
                            true,
                            None,
                            g.as_skeleton().and_then(|_| pins.next()),
                        )?,
                    },
                    Change::Edit {
                        annotation_id,
                        expected_version,
                        geometry: g,
                    } => EditorChange::Edit {
                        annotation_id: annotation_id.to_string(),
                        expected_version: *expected_version,
                        geometry: project_pose(
                            g,
                            true,
                            Some((annotation_id, *expected_version)),
                            g.as_skeleton().and_then(|_| pins.next()),
                        )?,
                    },
                    Change::Remove {
                        annotation_id,
                        expected_version,
                    } => EditorChange::Remove {
                        annotation_id: annotation_id.to_string(),
                        expected_version: *expected_version,
                    },
                    Change::MigrationObject {
                        object_group_id,
                        replacement,
                        ..
                    } => {
                        if matches!(
                            replacement,
                            labello_domain::MigrationReviewCorrection::Skeleton { .. }
                        ) && let Some(pin) = pins.next()
                        {
                            disposition_pins.insert(object_group_id, pin);
                        }
                        continue;
                    }
                });
            }
            Some(AnnotationDraft::Overview { changes })
        } else if a.kind == AssignmentKind::Annotation
            && let WorkflowItem::Object { object } = item
            && !state.workflow_annotation_confirmed(&a.task_id, object)
            && let Some(d) = state.workflow_object_draft(&a.task_id, item)
        {
            Some(AnnotationDraft::Object {
                geometry: project_pose(
                    &d.geometry,
                    true,
                    state
                        .active_annotations()
                        .find(|v| {
                            v.task_id == a.task_id
                                && state.workflow_object_matches_annotation(item, v)
                        })
                        .map(|v| (&v.annotation_id, v.version)),
                    pins.next(),
                )?,
            })
        } else {
            None
        };
        let history = self.review_history_cache.workflow_history(
            &a.assigned_to,
            &WorkflowSelection {
                task_id: a.task_id.clone(),
                kind: a.kind.clone(),
                variant: item.variant(),
            },
            metadata.workflow_queue.history_depth,
        )?;
        let index = history_index(&history, state, &a.assignment_id);
        let history = HistoryCursor {
            previous: index.is_some_and(|i| i + 1 < history.len()),
            forward: index.is_some_and(|i| i > 0),
        };
        let mut capabilities = Vec::new();
        if a.kind == AssignmentKind::Annotation
            && writable
            && state.workflow_seen.contains_key(&a.assignment_id)
        {
            if guide.is_some() {
                capabilities.push(AnnotationAction::ResolveGuide);
            }
            if overview_confirm
                && state.assignment_eligible(&a.task_id)
                && let Some(view) = &conversion
            {
                capabilities.push(AnnotationAction::CreateDiscovery);
                if !view.discoveries.is_empty() {
                    capabilities.extend([
                        AnnotationAction::EditDiscovery,
                        AnnotationAction::RemoveDiscovery,
                    ]);
                }
                if !view.guides.is_empty() {
                    capabilities.push(AnnotationAction::RevisitGuide);
                }
                if view
                    .discoveries
                    .iter()
                    .any(|d| !matches!(d.companion, CompanionStatus::Derived))
                {
                    capabilities.push(AnnotationAction::ReconcileCompanion);
                }
            }
            capabilities.push(AnnotationAction::Leave);
            if history.previous {
                capabilities.push(AnnotationAction::Previous);
            }
            if history.forward {
                capabilities.push(AnnotationAction::Forward);
            }
            if !migration_item
                || matches!(item, WorkflowItem::Object { .. })
                || (overview_confirm && conversion.is_none())
            {
                capabilities.push(AnnotationAction::SaveDraft);
            }
            capabilities.push(AnnotationAction::Skip);
            if !suggestions.is_empty() {
                capabilities.extend([
                    AnnotationAction::ConfirmSuggestion,
                    AnnotationAction::ConfirmSuggestionDeletion,
                ]);
            } else if !migration_item || overview_confirm {
                capabilities.push(AnnotationAction::Confirm);
            }
        }
        let review = if a.kind == AssignmentKind::Review {
            let target = captured
                .review_target
                .as_ref()
                .ok_or_else(|| StorageError::InvalidAssignment("missing review target".into()))?;
            let pending = state.pending_workflow_edits(&a.task_id, item, &a.kind);
            let mut changes = Vec::new();
            let annotation_changes = match draft.take() {
                Some(AnnotationDraft::Overview { changes }) => changes,
                _ => vec![],
            };
            let mut annotations_iter = annotation_changes.into_iter();
            for change in pending.into_iter().flat_map(|d| &d.edits.changes) {
                let projected = match change {
                    Change::MigrationObject {
                        object_group_id,
                        expected_disposition_version,
                        replacement,
                    } => ReviewChange::Disposition {
                        object_group_id: object_group_id.to_string(),
                        expected_version: *expected_disposition_version,
                        replacement: match replacement {
                            labello_domain::MigrationReviewCorrection::Skeleton { skeleton } => {
                                DispositionProposal::Skeleton {
                                    geometry: project_pose(
                                        &AnnotationGeometry::Skeleton(skeleton.clone()),
                                        !labello_domain::pose_writes_enabled(
                                            metadata.schema_version,
                                        ),
                                        None,
                                        disposition_pins.get(object_group_id).copied(),
                                    )?,
                                }
                            }
                            labello_domain::MigrationReviewCorrection::Exclude { reason, note } => {
                                DispositionProposal::Exclude {
                                    reason: commands::review::exclusion(*reason),
                                    note: note.clone(),
                                }
                            }
                        },
                    },
                    _ => ReviewChange::Annotation {
                        change: annotations_iter
                            .next()
                            .expect("one editor change per annotation proposal"),
                    },
                };
                if !state.unchanged_review_change(&task.task_id, change) {
                    changes.push(projected);
                }
            }
            let review_blocked = !state.workflow_held_review_allowed(
                &a.assignment_id,
                &a.assigned_to,
                independent_available,
            );
            use ReviewAction::*;
            let operations = [
                ApproveUnchanged,
                SubmitCorrection,
                AddMissingObject,
                SaveReviewDraft,
                ResetItem,
                Previous,
                Forward,
                Skip,
                Leave,
            ]
            .into_iter()
            .map(|action| {
                let blocked = if !writable {
                    Some(ReviewBlock::OwnedByAnotherWorkspace)
                } else if !state.workflow_seen.contains_key(&a.assignment_id) {
                    Some(ReviewBlock::DisplayRequired)
                } else {
                    match action {
                        ApproveUnchanged | SubmitCorrection | AddMissingObject
                        | SaveReviewDraft | ResetItem
                            if review_blocked =>
                        {
                            Some(ReviewBlock::IndependentReviewerRequired)
                        }
                        AddMissingObject if *item != WorkflowItem::Overview => {
                            Some(ReviewBlock::OverviewRequired)
                        }
                        Previous if !history.previous => Some(ReviewBlock::HistoryBoundary),
                        Forward if !history.forward => Some(ReviewBlock::HistoryBoundary),
                        SubmitCorrection if changes.is_empty() => {
                            Some(ReviewBlock::NoSubstantiveChanges)
                        }
                        ApproveUnchanged if !changes.is_empty() => {
                            Some(ReviewBlock::PendingChanges)
                        }
                        _ => None,
                    }
                };
                ReviewOperation { action, blocked }
            })
            .collect();
            let dispositions = state
                .migration_dispositions
                .get(&a.task_id)
                .into_iter()
                .flatten()
                .filter(|(id, disposition)| match item {
                    WorkflowItem::Overview => true,
                    WorkflowItem::Object {
                        object: WorkflowObject::Migration { object_group_id },
                    } => object_group_id == *id,
                    WorkflowItem::Object { object: WorkflowObject::Annotation { annotation_id } } => matches!(&disposition.status, labello_domain::MigrationDispositionStatus::Annotated { skeleton_annotation_id, .. } if skeleton_annotation_id == annotation_id),
                    _ => false,
                })
                .map(|(id, disposition)| display_disposition(id, disposition))
                .collect();
            let events = self.load_events(&a.image_id).await?;
            let return_reasons = labello_domain::workflow_reasons(state, &events)
                .into_iter()
                .filter(|r| {
                    r.action == labello_domain::WorkflowReasonAction::WorkReturnedToReview
                        && r.task_id.as_ref() == Some(&a.task_id)
                })
                .map(|r| ReviewReturnReason {
                    action: ReturnAction::InspectionReturn,
                    actor_user_id: r.actor_user_id.to_string(),
                    timestamp: r.timestamp.to_rfc3339(),
                    reason: r.text.unwrap_or_default(),
                })
                .collect();
            Some(ReviewWorkspace {
                version_receipts: version_receipts(
                    state,
                    &a.task_id,
                    annotations
                        .iter()
                        .map(|a| (a.annotation_id.as_str(), a.version)),
                ),
                target_token: target_token.into(),
                self_review_exception: captured.review_exception,
                effective_decision: state
                    .effective_reviews_for_task(&a.task_id)
                    .filter(|r| &r.target == target)
                    .last()
                    .map(|r| match r.decision {
                        ReviewDecision::Approved => EffectiveDecision::Approved,
                        ReviewDecision::Rejected => EffectiveDecision::Rejected,
                    }),
                draft_sequence: labello_contract::DecimalU64(
                    state
                        .workflow_edit_draft(&a.task_id, item, &a.kind)
                        .map_or(0, |d| d.sequence),
                ),
                proposal: proposed_annotations(&annotations, &changes, state, task)?,
                changes,
                comment: pending.and_then(|d| d.edits.reason.clone()),
                operations,
                dispositions,
                return_reasons,
            })
        } else {
            None
        };
        Ok(Some(AnnotationEditor {
            guide_pose_ids,
            companion_guides,
            conversion,
            guide,
            review,
            kind_id: task.annotation_type.kind().id.into(),
            kind_revision: task.annotation_type.kind().revision,
            capabilities,
            annotations,
            suggestions,
            suppressed,
            draft,
            template,
            historical_templates: historical_templates.into_values().collect(),
            class_ids: task.class_ids.iter().map(ToString::to_string).collect(),
            preview: PreviewReference {
                dataset_id: metadata.dataset_id.to_string(),
                image_id: state.image_id.to_string(),
            },
            history,
            blocked,
        }))
    }
}

fn companion_guide(
    state: &ImageState,
    annotation: &labello_domain::AnnotationVersion,
) -> Option<CompanionGuide> {
    let labello_domain::RevisionSource::MigrationSkeleton {
        annotation_id,
        version,
    } = &annotation.revision_source
    else {
        return None;
    };
    let link = state.migration_companions.get(annotation_id)?;
    if link.box_annotation_id != annotation.annotation_id
        || link.skeleton_version != *version
        || !state.migration_companion_is_derived(annotation_id)
    {
        return None;
    }
    let source = state.annotations.get(annotation_id)?.iter().find(|a| {
        a.version == *version
            && !a.deleted
            && a.task_id == link.migration_task_id
            && a.class_id == link.class_id
    })?;
    let pose = source.geometry.as_skeleton()?;
    if !pose.keypoints.iter().any(|k| k.point.is_some()) {
        return None;
    }
    let keypoints = pose
        .keypoints
        .iter()
        .map(|k| {
            Some(GuideKeypoint {
                name: k.name.clone(),
                slot: match (&k.state, k.point) {
                    (KeypointState::Visible, Some(p)) => positioned(p),
                    (KeypointState::Hidden, Some(p)) => occluded(p),
                    (KeypointState::Absent, None) => EditorSlot::Absent,
                    _ => return None,
                },
            })
        })
        .collect::<Option<_>>()?;
    let edges = state
        .pose_history
        .as_ref()
        .and_then(|h| h.annotations.get(annotation_id))
        .and_then(|versions| versions.get(version))
        .map(|r| {
            r.layout
                .edges
                .iter()
                .map(|e| [e.from.clone(), e.to.clone()])
                .collect()
        })
        .unwrap_or_default();
    Some(CompanionGuide {
        box_annotation_id: annotation.annotation_id.to_string(),
        box_version: annotation.version,
        skeleton_annotation_id: annotation_id.to_string(),
        skeleton_version: *version,
        keypoints,
        edges,
    })
}

fn display_disposition(
    id: &labello_domain::ObjectGroupId,
    disposition: &labello_domain::MigrationDisposition,
) -> OriginalDisposition {
    OriginalDisposition {
        object_group_id: id.to_string(),
        version: disposition.disposition_version,
        status: match &disposition.status {
            labello_domain::MigrationDispositionStatus::Pending => DispositionState::Pending,
            labello_domain::MigrationDispositionStatus::Annotated {
                skeleton_annotation_id,
                skeleton_version,
            } => DispositionState::Annotated {
                annotation_id: skeleton_annotation_id.to_string(),
                version: *skeleton_version,
            },
            labello_domain::MigrationDispositionStatus::Excluded { exclusion } => {
                DispositionState::Excluded {
                    reason: commands::review::exclusion(exclusion.reason),
                    note: exclusion.note.clone(),
                }
            }
        },
    }
}

fn proposed_annotations(
    originals: &[EditorAnnotation],
    changes: &[ReviewChange],
    state: &ImageState,
    task: &TaskDefinition,
) -> StorageResult<Vec<ProposedAnnotation>> {
    let mut objects: std::collections::BTreeMap<_, _> = originals
        .iter()
        .map(|a| {
            (
                a.annotation_id.clone(),
                ProposedAnnotation {
                    annotation_id: a.annotation_id.clone(),
                    class_id: a.class_id.clone(),
                    geometry: a.geometry.clone(),
                },
            )
        })
        .collect();
    for change in changes {
        if let ReviewChange::Annotation { change } = change {
            match change {
                EditorChange::Add {
                    annotation_id,
                    class_id,
                    geometry,
                } => {
                    objects.insert(
                        annotation_id.clone(),
                        ProposedAnnotation {
                            annotation_id: annotation_id.clone(),
                            class_id: class_id.clone(),
                            geometry: geometry.clone(),
                        },
                    );
                }
                EditorChange::Edit {
                    annotation_id,
                    geometry,
                    ..
                } => {
                    if let Some(a) = objects.get_mut(annotation_id) {
                        a.geometry = geometry.clone();
                    }
                }
                EditorChange::Remove { annotation_id, .. } => {
                    objects.remove(annotation_id);
                }
            }
        } else if let ReviewChange::Disposition {
            object_group_id,
            replacement,
            ..
        } = change
        {
            let target = state
                .migration_target_sets
                .get(&task.task_id)
                .and_then(|set| {
                    set.targets
                        .iter()
                        .find(|target| target.object_group_id.as_str() == object_group_id)
                })
                .ok_or_else(|| {
                    StorageError::AssignmentConflict("migration target changed".into())
                })?;
            let id = target.reserved_skeleton_annotation_id.to_string();
            match replacement {
                DispositionProposal::Exclude { .. } => {
                    objects.remove(&id);
                }
                DispositionProposal::Skeleton { geometry } => {
                    let [class] = task.class_ids.as_slice() else {
                        return Err(StorageError::InvalidAssignment(
                            "migration requires a single class".into(),
                        ));
                    };
                    objects.insert(
                        id.clone(),
                        ProposedAnnotation {
                            annotation_id: id,
                            class_id: class.to_string(),
                            geometry: geometry.clone(),
                        },
                    );
                }
            }
        }
    }
    Ok(objects.into_values().collect())
}

fn version_receipts<'a>(
    state: &ImageState,
    task: &TaskId,
    versions: impl Iterator<Item = (&'a str, u32)>,
) -> Vec<VersionReviewReceipt> {
    let versions: std::collections::BTreeSet<_> = versions.collect();
    if versions.is_empty() {
        return Vec::new();
    }
    let barrier = state
        .workflow_review_barriers
        .get(task)
        .copied()
        .unwrap_or_default();
    let mut receipts = Vec::new();
    let mut covered = std::collections::BTreeSet::new();
    for confirmation in state
        .workflow_confirmations
        .values()
        .filter(|c| c.task_id == *task)
    {
        let Some(review) = &confirmation.review else {
            continue;
        };
        if state
            .workflow_confirmation_sequences
            .get(&confirmation.assignment_id)
            .copied()
            .unwrap_or_default()
            <= barrier
            || state.superseded_review_ids.contains(&review.review_id)
        {
            continue;
        }
        let pass = match state.workflow_assignments[&confirmation.assignment_id]
            .item
            .variant()
        {
            WorkflowVariant::Objects => ReceiptPass::Objects,
            WorkflowVariant::Overview => ReceiptPass::Overview,
        };
        covered.insert(&review.review_id);
        for target in &confirmation.reviewed_targets {
            if let ReviewTarget::AnnotationVersion {
                annotation_id,
                version,
            } = target
                && versions.contains(&(annotation_id.as_str(), *version))
            {
                receipts.push(version_receipt(annotation_id, *version, review, pass));
            }
        }
    }
    for review in state.effective_reviews_for_task(task) {
        if !covered.contains(&review.review_id)
            && let ReviewTarget::AnnotationVersion {
                annotation_id,
                version,
            } = &review.target
            && versions.contains(&(annotation_id.as_str(), *version))
            && state
                .workflow_review_sequences
                .get(&review.review_id)
                .copied()
                .unwrap_or_default()
                > barrier
        {
            receipts.push(version_receipt(
                annotation_id,
                *version,
                review,
                ReceiptPass::LegacyWholeImage,
            ));
        }
    }
    receipts
        .sort_by(|a, b| (&a.annotation_id, &a.timestamp).cmp(&(&b.annotation_id, &b.timestamp)));
    receipts
}

fn version_receipt(
    annotation_id: &labello_domain::AnnotationId,
    version: u32,
    review: &ReviewRecord,
    pass: ReceiptPass,
) -> VersionReviewReceipt {
    VersionReviewReceipt {
        annotation_id: annotation_id.to_string(),
        version,
        reviewer_user_id: review.reviewer_user_id.to_string(),
        timestamp: review.timestamp.to_rfc3339(),
        decision: match review.decision {
            ReviewDecision::Approved => EffectiveDecision::Approved,
            ReviewDecision::Rejected => EffectiveDecision::Rejected,
        },
        pass,
    }
}

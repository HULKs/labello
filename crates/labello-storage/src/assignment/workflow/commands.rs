mod advance;
pub(super) mod review;
use super::*;
use labello_contract::annotation_work::*;
use labello_domain::{
    AnnotationVersion, BoundingBox, NormalizedPoint, PoseDraft, PoseSlot,
    ReviewCorrectionChange as Change, TemplateRevision, WorkflowEdits,
};

pub enum CommandResult {
    Advanced(
        labello_domain::EventId,
        Option<labello_contract::WorkPass>,
        Box<ClaimedItem>,
    ),
    Confirmed(labello_domain::EventId, ItemClaim),
    Committed(labello_domain::EventId),
    DiscoveryChanged(labello_domain::EventId, labello_domain::AnnotationId),
    Reviewed(labello_domain::EventId, Option<labello_contract::WorkPass>),
    Navigated(labello_domain::EventId, ImageId, AssignmentId, u64),
    Blocked(AnnotationBlockReason),
    HistoryBoundary,
}

fn invalid(message: &str) -> StorageError {
    StorageError::InvalidAssignment(message.into())
}

struct Editor<'a> {
    task: &'a TaskDefinition,
    context: &'a WorkflowAssignmentContext,
    assignment: &'a AssignmentId,
    state: &'a ImageState,
}

impl Editor<'_> {
    fn geometry(&self, geometry: &EditorGeometry) -> StorageResult<AnnotationGeometry> {
        self.target_geometry(geometry, None)
    }

    fn target_geometry(
        &self,
        geometry: &EditorGeometry,
        target: Option<(&AnnotationId, u32)>,
    ) -> StorageResult<AnnotationGeometry> {
        let revision = self
            .state
            .pose_revision_for_target(self.assignment, target)
            .map_err(|_| {
                StorageError::AssignmentConflict("captured pose revision unavailable".into())
            })?;
        let result = match geometry {
            EditorGeometry::Box {
                x,
                y,
                width,
                height,
            } => AnnotationGeometry::BoundingBox(BoundingBox {
                x: *x,
                y: *y,
                width: *width,
                height: *height,
            }),
            EditorGeometry::Pose {
                template_revision,
                slots,
            } => {
                let revision = revision
                    .cloned()
                    .or_else(|| TemplateRevision::legacy(self.task, self.context))
                    .ok_or_else(|| invalid("pose template unavailable"))?;
                let pin = revision.pin()?;
                if pin.revision != *template_revision {
                    return Err(StorageError::AssignmentConflict(
                        "pose template changed".into(),
                    ));
                }
                let slots = slots
                    .iter()
                    .map(|s| match s {
                        EditorSlot::Positioned { x, y } => {
                            PoseSlot::Positioned(NormalizedPoint { x: *x, y: *y })
                        }
                        EditorSlot::Occluded { x, y } => {
                            PoseSlot::Occluded(NormalizedPoint { x: *x, y: *y })
                        }
                        EditorSlot::Absent => PoseSlot::Absent,
                        EditorSlot::Unanswered => PoseSlot::Unanswered,
                    })
                    .collect();
                AnnotationGeometry::Skeleton(PoseDraft { pin, slots }.geometry(&revision)?)
            }
        };
        labello_domain::validate_workflow_partial_geometry(
            &TemplateRevision::task_with_layout(self.task, revision),
            &result,
        )?;
        Ok(result)
    }

    fn changes(
        &self,
        state: &ImageState,
        changes: &[EditorChange],
    ) -> StorageResult<WorkflowEdits> {
        let excluded = state.bounding_box_exclusions();
        for change in changes {
            if let EditorChange::Edit { annotation_id, .. }
            | EditorChange::Remove { annotation_id, .. } = change
                && excluded.contains_key(&AnnotationId::new(annotation_id))
            {
                return Err(invalid("suppressed annotation is read-only"));
            }
        }
        let changes = changes
            .iter()
            .map(|change| {
                Ok(match change {
                    EditorChange::Add {
                        annotation_id,
                        class_id,
                        geometry,
                    } => {
                        if !self.task.class_ids.iter().any(|id| id.as_str() == class_id) {
                            return Err(invalid("class outside assignment task"));
                        }
                        Change::Add {
                            annotation_id: annotation_id.as_str().into(),
                            class_id: class_id.as_str().into(),
                            geometry: self.geometry(geometry)?,
                        }
                    }
                    EditorChange::Edit {
                        annotation_id,
                        expected_version,
                        geometry,
                    } => Change::Edit {
                        annotation_id: annotation_id.as_str().into(),
                        expected_version: *expected_version,
                        geometry: self.target_geometry(
                            geometry,
                            Some((
                                &AnnotationId::from(annotation_id.as_str()),
                                *expected_version,
                            )),
                        )?,
                    },
                    EditorChange::Remove {
                        annotation_id,
                        expected_version,
                    } => Change::Remove {
                        annotation_id: annotation_id.as_str().into(),
                        expected_version: *expected_version,
                    },
                })
            })
            .collect::<StorageResult<_>>()?;
        let edits = WorkflowEdits {
            changes,
            reason: None,
        };
        // Once a suggestion has been accepted, history edits address its saved
        // annotation by ID and version, just like a native Objects visit.
        let accepted = if matches!(
            self.context.item,
            WorkflowItem::Object {
                object: WorkflowObject::Prelabel { .. }
            }
        ) {
            state
                .active_annotations()
                .find(|a| {
                    a.task_id == self.task.task_id
                        && state.workflow_object_matches_annotation(&self.context.item, a)
                })
                .map(|a| WorkflowItem::Object {
                    object: WorkflowObject::Annotation {
                        annotation_id: a.annotation_id.clone(),
                    },
                })
        } else {
            None
        };
        state.validate_workflow_edits(
            &self.task.task_id,
            accepted.as_ref().unwrap_or(&self.context.item),
            &edits,
        )?;
        Ok(edits)
    }

    fn suggestion_decision(
        &self,
        state: &ImageState,
        dataset: &labello_domain::DatasetId,
        user: &UserId,
        proof_guard: Option<&crate::prelabel::AcceptanceGuard>,
        intent: &AnnotationIntent,
    ) -> StorageResult<Vec<EventPayload>> {
        let WorkflowItem::Object {
            object: WorkflowObject::Prelabel { suggestion_id },
        } = &self.context.item
        else {
            return Err(invalid("expected a leased suggestion"));
        };
        if state
            .active_annotations()
            .any(|a| state.workflow_object_matches_annotation(&self.context.item, a))
        {
            return Err(invalid("suggestion already has an annotation"));
        }
        let suggestion = state
            .workflow_preparations
            .get(&self.task.task_id)
            .and_then(|p| {
                p.prelabels
                    .iter()
                    .find(|s| &s.suggestion_id == suggestion_id)
            })
            .ok_or_else(|| invalid("leased suggestion missing"))?;
        if let AnnotationIntent::ConfirmSuggestion {
            annotation_id,
            geometry,
        } = intent
        {
            let proof = suggestion
                .evidence
                .as_deref()
                .ok_or_else(|| invalid("missing prediction evidence"))?;
            if !proof_guard.is_some_and(|g| g.verify_displayed(dataset, &state.image_id, proof))
                || proof.provenance.suggestion_id != *suggestion_id
                || proof.provenance.task_id != self.task.task_id
                || proof.provenance.class_id != suggestion.class_id
                || proof.predicted_geometry != suggestion.geometry
            {
                return Err(invalid("invalid prediction evidence"));
            }
            let id = AnnotationId::new(annotation_id);
            id.validate_path_segment()
                .map_err(|_| invalid("invalid annotation ID"))?;
            let geometry = geometry
                .as_ref()
                .map(|g| self.geometry(g))
                .transpose()?
                .unwrap_or_else(|| suggestion.geometry.clone());
            let mut annotation = AnnotationVersion::native(
                id,
                self.task.task_id.clone(),
                suggestion.class_id.clone(),
                self.task.annotation_type.clone(),
                geometry,
                user.clone(),
                labello_domain::now(),
            );
            annotation.accept_prediction(proof);
            Ok(vec![EventPayload::AnnotationVersionCreated {
                annotation,
                previous_version: None,
                reason: None,
            }])
        } else {
            Ok(vec![])
        }
    }

    fn draft(
        &self,
        state: &ImageState,
        assignment: &AssignmentId,
        draft: &AnnotationDraft,
    ) -> StorageResult<WorkflowEvent> {
        let task_id = self.task.task_id.clone();
        let assignment_id = assignment.clone();
        let item = &self.context.item;
        match draft {
            AnnotationDraft::Object { geometry } if item != &WorkflowItem::Overview => {
                Ok(WorkflowEvent::DraftSaved {
                    expected_sequence: state
                        .workflow_object_draft(&task_id, item)
                        .map_or(0, |d| d.sequence),
                    geometry: self.target_geometry(
                        geometry,
                        state
                            .active_annotations()
                            .find(|a| {
                                a.task_id == task_id
                                    && state.workflow_object_matches_annotation(item, a)
                            })
                            .map(|a| (&a.annotation_id, a.version)),
                    )?,
                    task_id,
                    assignment_id,
                })
            }
            AnnotationDraft::Overview { changes } if item == &WorkflowItem::Overview => {
                let mut edits = self.changes(state, changes)?;
                if self.task.manual_box_guide_migration.is_some()
                    && edits.changes.iter().any(|change| {
                        matches!(
                            change, Change::Remove { annotation_id, .. }
                                if state.current_annotation(annotation_id)
                                    .is_some_and(|a| a.object_group_id.is_some())
                        )
                    })
                {
                    return Err(invalid(
                        "removing a reserved pose requires an audited exclusion",
                    ));
                }
                edits
                    .changes
                    .retain(|change| !state.unchanged_review_change(&task_id, change));
                Ok(WorkflowEvent::EditsSaved {
                    expected_sequence: state
                        .workflow_edit_draft(&task_id, item, &AssignmentKind::Annotation)
                        .map_or(0, |d| d.sequence),
                    edits,
                    task_id,
                    assignment_id,
                })
            }
            _ => Err(invalid("draft does not match item pass")),
        }
    }
}

fn skeleton_has_absence(skeleton: &labello_domain::SkeletonGeometry) -> bool {
    skeleton
        .keypoints
        .iter()
        .any(|point| point.state == labello_domain::KeypointState::Absent)
}

fn geometry_has_absence(geometry: &AnnotationGeometry) -> bool {
    matches!(geometry, AnnotationGeometry::Skeleton(skeleton) if skeleton_has_absence(skeleton))
}

fn edits_have_absence(edits: &WorkflowEdits) -> bool {
    edits.changes.iter().any(|change| match change {
        Change::Add { geometry, .. } | Change::Edit { geometry, .. } => {
            geometry_has_absence(geometry)
        }
        Change::MigrationObject {
            replacement: labello_domain::MigrationReviewCorrection::Skeleton { skeleton },
            ..
        } => skeleton_has_absence(skeleton),
        _ => false,
    })
}

fn mutations(
    edits: WorkflowEdits,
    state: &ImageState,
    task: &TaskDefinition,
    user: &UserId,
) -> StorageResult<Vec<EventPayload>> {
    let now = labello_domain::now();
    edits
        .changes
        .into_iter()
        .map(|change| {
            Ok(match change {
                Change::Add {
                    annotation_id,
                    class_id,
                    geometry,
                } => EventPayload::AnnotationVersionCreated {
                    annotation: AnnotationVersion::native(
                        annotation_id,
                        task.task_id.clone(),
                        class_id,
                        task.annotation_type.clone(),
                        geometry,
                        user.clone(),
                        now,
                    ),
                    previous_version: None,
                    reason: None,
                },
                Change::Edit {
                    annotation_id,
                    expected_version,
                    geometry,
                } => {
                    let mut annotation = state
                        .current_annotation(&annotation_id)
                        .ok_or_else(|| invalid("annotation missing"))?
                        .clone();
                    annotation.version = expected_version
                        .checked_add(1)
                        .ok_or_else(|| invalid("version overflow"))?;
                    annotation.revision_source = labello_domain::RevisionSource::Human {
                        action: if annotation.geometry == geometry {
                            labello_domain::HumanRevisionKind::AcceptedUnchanged
                        } else {
                            labello_domain::HumanRevisionKind::Edited
                        },
                    };
                    annotation.geometry = geometry;
                    annotation.author_user_id = user.clone();
                    annotation.updated_at = now;
                    EventPayload::AnnotationVersionCreated {
                        annotation,
                        previous_version: Some(expected_version),
                        reason: None,
                    }
                }
                Change::Remove {
                    annotation_id,
                    expected_version,
                } => EventPayload::AnnotationDeleted {
                    annotation_id,
                    version: expected_version,
                    reason: None,
                },
                Change::MigrationObject { .. } => {
                    return Err(invalid("migration command required"));
                }
            })
        })
        .collect()
}

impl DatasetRepository {
    #[allow(clippy::too_many_arguments)]
    pub async fn annotation_command(
        &self,
        proof_guard: Option<&crate::prelabel::AcceptanceGuard>,
        user: &UserId,
        target: AssignmentContext<'_>,
        lease: &WorkspaceLease<'_>,
        revision: &str,
        operation: &str,
        intent: &AnnotationIntent,
    ) -> StorageResult<CommandResult> {
        // Keep the command future off callers' stacks in long replay journeys.
        Box::pin(self.annotation_command_with_next(
            proof_guard,
            user,
            target,
            lease,
            revision,
            operation,
            intent,
            None,
        ))
        .await
    }

    // Only the first successful decision may consume an unseen reservation.
    // Once the receipt is durable, a stale reservation must never fail the save.
    async fn display_reserved(
        &self,
        metadata: &DatasetMetadata,
        user: &UserId,
        selection: &WorkflowSelection,
        workspace: &Workspace,
        source: &ImageId,
        next: Option<&NextReservation>,
    ) -> Option<Box<ClaimedItem>> {
        let next = next?;
        if selection.variant == WorkflowVariant::Objects
            && metadata.workflow_queue.max_pending_overviews.is_some()
        {
            return None;
        }
        let image = ImageId::from(next.image_id.as_str());
        let assignment = AssignmentId::from(next.assignment_id.as_str());
        image.validate_path_segment().ok()?;
        assignment.validate_path_segment().ok()?;
        let target = AssignmentContext {
            image_id: &image,
            assignment_id: &assignment,
            task_id: &selection.task_id,
            kind: selection.kind.clone(),
        };
        let lease = WorkspaceLease {
            workspace,
            generation: next.generation.0,
        };
        self.require_open_selection(selection, workspace)
            .await
            .ok()?;
        if selection.variant == WorkflowVariant::Overview
            && let Some(item) = self
                .terminal_overview(metadata, user, selection, source, &target, &lease)
                .await
                .ok()?
        {
            let mut activity = self.queue_activity.lock();
            activity.displaced = activity.displaced.saturating_add(1);
            return Some(Box::new(item));
        }
        self.refresh_item_locked(
            metadata,
            user,
            target,
            true,
            false,
            Some(&lease),
            Some(selection.variant),
        )
        .await
        .ok()?
        .1
        .map(Box::new)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn annotation_command_with_next(
        &self,
        proof_guard: Option<&crate::prelabel::AcceptanceGuard>,
        user: &UserId,
        target: AssignmentContext<'_>,
        lease: &WorkspaceLease<'_>,
        revision: &str,
        operation: &str,
        intent: &AnnotationIntent,
        next_reservation: Option<&NextReservation>,
    ) -> StorageResult<CommandResult> {
        self.ensure_artifact_migration().await?;
        let _config = self.review_config_lock.read().await;
        let _admission = self.assignment_claim_lock.lock().await;
        let metadata = self.load_workflow_dataset().await?;
        let role = role_for_kind(&target.kind);
        require_role(
            &metadata.role_assignments,
            &metadata.dataset_id,
            user,
            role.clone(),
        )?;
        ensure_assignment_target_exists(&metadata, target.image_id, target.task_id)?;
        let review = target.kind == AssignmentKind::Review;
        let common = matches!(
            intent,
            AnnotationIntent::Previous
                | AnnotationIntent::Forward
                | AnnotationIntent::Leave { .. }
                | AnnotationIntent::Skip { draft: None }
        );
        let review_intent = matches!(
            intent,
            AnnotationIntent::ApproveUnchanged
                | AnnotationIntent::SubmitCorrection { .. }
                | AnnotationIntent::SaveReviewDraft { .. }
                | AnnotationIntent::ResetItem
        );
        if !common && review != review_intent
            || !matches!(
                target.kind,
                AssignmentKind::Review | AssignmentKind::Annotation
            )
        {
            return Err(invalid("intent differs from assignment kind"));
        }
        let independent_available = review
            && self
                .has_independent_workflow_review(&metadata, user)
                .await?;
        self.prepare_review_history().await?;
        let lock = self.image_lock(target.image_id);
        let _image = lock.lock().await;
        let state = self.load_image_state(target.image_id).await?;
        let a = state
            .assignments
            .iter()
            .find(|a| {
                a.assignment_id == *target.assignment_id
                    && a.task_id == *target.task_id
                    && a.kind == target.kind
                    && a.assigned_to == *user
            })
            .ok_or_else(|| StorageError::Unauthorized("assignment owner changed".into()))?;
        self.verify_binding(&target, lease).await?;
        let now = labello_domain::now();
        if a.status != AssignmentStatus::Active
            && a.updated_at + DEFAULT_ASSIGNMENT_LEASE_DURATION <= now
        {
            return Err(StorageError::AssignmentConflict(
                "command retry window expired".into(),
            ));
        }
        let identity = serde_json::to_vec(&(
            &metadata.dataset_id,
            user,
            target.image_id,
            target.task_id,
            target.assignment_id,
            operation,
        ))
        .expect("serializable command identity");
        let prefix = format!("cmd_{}_", blake3::hash(&identity).to_hex());
        let fingerprint =
            serde_json::to_vec(&(revision, lease.generation, &lease.workspace.0, intent))
                .expect("serializable annotation command");
        let suffix = if matches!(intent, AnnotationIntent::Skip { .. }) {
            "_skip"
        } else {
            ""
        };
        let event_id = labello_domain::EventId::new(format!(
            "{prefix}{}{suffix}",
            blake3::hash(&fingerprint).to_hex()
        ));
        let selection = WorkflowSelection {
            task_id: a.task_id.clone(),
            kind: a.kind.clone(),
            variant: state
                .workflow_assignments
                .get(&a.assignment_id)
                .ok_or_else(|| invalid("missing workflow item"))?
                .item
                .variant(),
        };
        let path = self.root().join(".labello/command-intents").join(&prefix);
        let navigation = match crate::fsjson::read_json::<NavigationIntent>(&path).await {
            Ok(intent)
                if intent.event_id == event_id
                    && intent.source_image == *target.image_id
                    && intent.source_assignment == *target.assignment_id
                    && metadata.images.contains_key(&intent.image_id) =>
            {
                Some(intent)
            }
            Ok(_) => {
                return Err(StorageError::AssignmentConflict(
                    "operation already used with other inputs".into(),
                ));
            }
            Err(StorageError::NotFound(_)) => None,
            Err(e) => return Err(e),
        };
        if let Some(saved) = &navigation
            && let Some(result) = self
                .navigation_receipt(saved, lease.workspace, user)
                .await?
        {
            return Ok(result);
        }
        if let Some(event) = self.load_events(target.image_id).await?.iter().find(|e| {
            // Migration transactions give companion events the primary ID plus
            // an ordinal suffix. Only the primary event identifies the command.
            e.event_id
                .as_str()
                .strip_prefix(&prefix)
                .is_some_and(|hash| hash.len() == 64 || hash.ends_with("_skip"))
        }) {
            if event.event_id == event_id && event.actor_user_id == *user {
                if matches!(
                    intent,
                    AnnotationIntent::CreateDiscovery { .. }
                        | AnnotationIntent::EditDiscovery { .. }
                        | AnnotationIntent::RemoveDiscovery { .. }
                ) {
                    let id = match &event.payload {
                        EventPayload::AnnotationVersionCreated { annotation, .. } => {
                            annotation.annotation_id.clone()
                        }
                        EventPayload::AnnotationDeleted { annotation_id, .. } => {
                            annotation_id.clone()
                        }
                        _ => return Err(invalid("invalid discovery receipt")),
                    };
                    return Ok(CommandResult::DiscoveryChanged(event_id, id));
                }
                if let AnnotationIntent::Leave { transferred } = intent {
                    drop(_image);
                    self.finish_command_leave(
                        &metadata,
                        user,
                        &selection,
                        lease.workspace,
                        transferred,
                    )
                    .await?;
                }
                if matches!(intent, AnnotationIntent::ResolveGuide { .. })
                    && selection.variant == WorkflowVariant::Overview
                {
                    return Ok(CommandResult::Committed(event_id));
                }
                if matches!(
                    intent,
                    AnnotationIntent::ResolveGuide { .. }
                        | AnnotationIntent::Confirm { .. }
                        | AnnotationIntent::ConfirmSuggestion { .. }
                        | AnnotationIntent::ConfirmSuggestionDeletion
                ) {
                    // The original advance may already have been displayed. A
                    // lost completion response must never allocate a second lease.
                    return Ok(CommandResult::Confirmed(event_id, ItemClaim::RetryLater));
                }
                if matches!(
                    intent,
                    AnnotationIntent::ApproveUnchanged | AnnotationIntent::SubmitCorrection { .. }
                ) {
                    return self
                        .review_receipt(
                            target.image_id,
                            metadata.task(target.task_id).expect("validated task"),
                            &selection,
                            event_id,
                        )
                        .await;
                }
                return Ok(CommandResult::Committed(event_id));
            }
            return Err(StorageError::AssignmentConflict(
                "operation already used with other inputs".into(),
            ));
        }
        let task = metadata.task(target.task_id).expect("validated task");
        let context = state
            .workflow_assignments
            .get(target.assignment_id)
            .ok_or_else(|| invalid("missing workflow item"))?;
        validate_definition(context, task)?;
        if !task.enabled
            || a.status != AssignmentStatus::Active
            || assignment_is_expired(a, now)
            || !state.workflow_seen.contains_key(target.assignment_id)
            || self.workspace_revision(&metadata, &state, a, lease.generation)? != revision
        {
            return Err(StorageError::AssignmentConflict(
                "work item revision changed".into(),
            ));
        }
        if matches!(
            intent,
            AnnotationIntent::Previous | AnnotationIntent::Forward
        ) {
            drop(_image);
            self.require_open_selection(&selection, lease.workspace)
                .await?;
            self.prepare_review_history().await?;
            let history = self.review_history_cache.workflow_history(
                user,
                &selection,
                metadata.workflow_queue.history_depth,
            )?;
            let Some(index) = projection::history_index(&history, &state, &a.assignment_id) else {
                return Ok(CommandResult::HistoryBoundary);
            };
            let next = if matches!(intent, AnnotationIntent::Previous) {
                index.checked_add(1)
            } else {
                index.checked_sub(1)
            };
            let Some(entry) = next.and_then(|idx| history.get(idx)) else {
                return Ok(CommandResult::HistoryBoundary);
            };
            let mut saved = NavigationIntent {
                generation: 0,
                event_id: event_id.clone(),
                image_id: entry.image_id.clone(),
                root: entry.assignment_id.clone(),
                source_image: target.image_id.clone(),
                source_assignment: target.assignment_id.clone(),
            };
            if let Some(prior) = navigation {
                if prior.root != saved.root || prior.image_id != saved.image_id {
                    return Err(StorageError::AssignmentConflict(
                        "history destination changed".into(),
                    ));
                }
                saved.generation = prior.generation;
            }
            if matches!(
                self.reopen_history_locked(
                    user,
                    AssignmentContext {
                        assignment_id: &entry.assignment_id,
                        image_id: &entry.image_id,
                        task_id: target.task_id,
                        kind: target.kind,
                    },
                    task,
                    &metadata,
                    independent_available,
                    Some((lease.workspace, &mut saved, &path)),
                )
                .await?,
                history::Reopened::IndependentReviewerRequired
            ) {
                return Ok(CommandResult::Blocked(
                    AnnotationBlockReason::IndependentReviewerRequired,
                ));
            }
            return self
                .navigation_receipt(&saved, lease.workspace, user)
                .await?
                .ok_or_else(|| invalid("missing navigation receipt"));
        }
        if let AnnotationIntent::Leave { transferred } = intent {
            let actor = Actor {
                user_id: user.clone(),
                role: role.clone(),
            };
            self.commit_payloads_unlocked(
                target.image_id,
                &actor,
                vec![release_item_payload(a, now)],
                None,
                Some(&event_id),
            )
            .await?;
            drop(_image);
            self.finish_command_leave(&metadata, user, &selection, lease.workspace, transferred)
                .await?;
            return Ok(CommandResult::Committed(event_id));
        }
        let editor = Editor {
            task,
            context,
            assignment: target.assignment_id,
            state: &state,
        };
        if review {
            if matches!(intent, AnnotationIntent::Skip { draft: None }) {
                self.commit_payloads_unlocked(
                    target.image_id,
                    &Actor {
                        user_id: user.clone(),
                        role,
                    },
                    vec![release_item_payload(a, now)],
                    None,
                    Some(&event_id),
                )
                .await?;
            } else if let Some(reason) = self
                .apply_review_intent(
                    user,
                    AssignmentContext {
                        kind: target.kind.clone(),
                        ..target
                    },
                    &metadata,
                    &state,
                    &editor,
                    independent_available,
                    intent,
                    &event_id,
                )
                .await?
            {
                return Ok(CommandResult::Blocked(reason));
            }
            if matches!(
                intent,
                AnnotationIntent::ApproveUnchanged | AnnotationIntent::SubmitCorrection { .. }
            ) {
                let receipt = self
                    .review_receipt(target.image_id, task, &selection, event_id)
                    .await?;
                drop(_image);
                // Forward visits have priority even without a prefetch hint.
                // Keep the history and display future off the ordinary command stack.
                // A failed handoff cannot undo the decision or replay it.
                if let CommandResult::Reviewed(id, pass) = &receipt
                    && let Ok(forward) = self.forward_visit(&metadata, user, &selection, &state, a)
                {
                    let next = if let Some(entry) = forward {
                        match Box::pin(self.advance_history_after_decision(
                            &metadata, user, task, lease, &entry, id, a,
                        ))
                        .await
                        {
                            Ok(ItemClaim::Claimed(next)) => Some(next),
                            _ => None,
                        }
                    } else {
                        self.display_reserved(
                            &metadata,
                            user,
                            &selection,
                            lease.workspace,
                            target.image_id,
                            next_reservation,
                        )
                        .await
                    };
                    if let Some(next) = next {
                        return Ok(CommandResult::Advanced(id.clone(), *pass, next));
                    }
                }
                return Ok(receipt);
            }
            return Ok(CommandResult::Committed(event_id));
        }
        if matches!(
            intent,
            AnnotationIntent::CreateDiscovery { .. }
                | AnnotationIntent::EditDiscovery { .. }
                | AnnotationIntent::RemoveDiscovery { .. }
                | AnnotationIntent::RevisitGuide { .. }
                | AnnotationIntent::ReconcileCompanion { .. }
        ) {
            if context.item != WorkflowItem::Overview
                || !state.conversions.contains_key(target.task_id)
                || state.migration_cursor(target.task_id, None)?
                    != labello_domain::MigrationCursor::FullImage
            {
                return Err(StorageError::AssignmentConflict(
                    "select an editable conversion Overview".into(),
                ));
            }
            let image = &metadata.images[target.image_id];
            match intent {
                AnnotationIntent::CreateDiscovery { geometry } => {
                    let AnnotationGeometry::Skeleton(pose) = editor.geometry(geometry)? else {
                        return Err(invalid("expected a pose"));
                    };
                    let result = self
                        .add_discovery_unlocked(
                            user, target, None, pose, operation, &metadata, image, state, &event_id,
                        )
                        .await?;
                    return Ok(CommandResult::DiscoveryChanged(
                        event_id,
                        result
                            .annotation_id
                            .ok_or_else(|| invalid("missing discovery receipt"))?,
                    ));
                }
                AnnotationIntent::EditDiscovery {
                    annotation_id,
                    expected_version,
                    geometry,
                } => {
                    let id = annotation_id.as_str().into();
                    let AnnotationGeometry::Skeleton(pose) =
                        editor.target_geometry(geometry, Some((&id, *expected_version)))?
                    else {
                        return Err(invalid("expected a pose"));
                    };
                    self.edit_discovery_unlocked(
                        user,
                        target,
                        None,
                        &id,
                        *expected_version,
                        pose,
                        &metadata,
                        image,
                        state,
                        &event_id,
                    )
                    .await?;
                    return Ok(CommandResult::DiscoveryChanged(event_id, id));
                }
                AnnotationIntent::RemoveDiscovery {
                    annotation_id,
                    expected_version,
                } => {
                    let id = annotation_id.as_str().into();
                    self.delete_discovery_unlocked(
                        user,
                        target,
                        None,
                        &id,
                        *expected_version,
                        &metadata,
                        image,
                        state,
                        &event_id,
                    )
                    .await?;
                    return Ok(CommandResult::DiscoveryChanged(event_id, id));
                }
                AnnotationIntent::RevisitGuide {
                    object_group_id,
                    expected_disposition_version,
                } => {
                    let group = object_group_id.as_str().into();
                    let expected = crate::assignment::MigrationTargetExpectation::current(
                        &state,
                        target.task_id,
                        &group,
                    )?;
                    if expected.expected_disposition_version != *expected_disposition_version
                        || state
                            .skipped_migration_groups(target.task_id)
                            .contains(&group)
                    {
                        return Err(StorageError::AssignmentConflict(
                            "guide disposition changed".into(),
                        ));
                    }
                    self.revisit_guide_unlocked(
                        user, target, None, &expected, &metadata, image, state, &event_id,
                    )
                    .await?;
                }
                AnnotationIntent::ReconcileCompanion {
                    annotation_id,
                    expected_skeleton_version,
                    expected_box_version,
                } => {
                    let id = annotation_id.as_str().into();
                    if state.migration_companion_is_derived(&id) {
                        return Err(StorageError::AssignmentConflict(
                            "companion is already derived".into(),
                        ));
                    }
                    self.reconcile_companion_unlocked(
                        user,
                        target,
                        None,
                        &id,
                        *expected_skeleton_version,
                        *expected_box_version,
                        &metadata,
                        image,
                        state,
                        &event_id,
                    )
                    .await?;
                }
                _ => unreachable!(),
            }
            return Ok(CommandResult::Committed(event_id));
        }
        let migration_confirm = task.manual_box_guide_migration.is_some()
            && context.item == WorkflowItem::Overview
            && matches!(intent, AnnotationIntent::Confirm { changes } if changes.is_empty());
        // Imported guides without a conversion selection use the ordinary
        // Overview editor. Conversion jobs save individual discoveries instead.
        let imported_overview = task.manual_box_guide_migration.is_some()
            && !state.conversions.contains_key(target.task_id)
            && projection::migration_overview_ready(&state, target.task_id, context);
        let migration_queue_action = matches!(intent, AnnotationIntent::Skip { draft: None })
            || (imported_overview && matches!(intent, AnnotationIntent::Confirm { .. }))
            || ((imported_overview || matches!(context.item, WorkflowItem::Object { .. }))
                && matches!(
                    intent,
                    AnnotationIntent::SaveDraft { .. } | AnnotationIntent::Skip { .. }
                ));
        let resolving = matches!(intent, AnnotationIntent::ResolveGuide { .. });
        if !resolving
            && !migration_confirm
            && !migration_queue_action
            && task.manual_box_guide_migration.is_some()
            && !matches!(
                context.item,
                WorkflowItem::Object {
                    object: WorkflowObject::Annotation { .. } | WorkflowObject::Prelabel { .. }
                }
            )
        {
            return Err(invalid("migration command required"));
        }
        let actor = Actor {
            user_id: user.clone(),
            role: role.clone(),
        };
        if matches!(
            intent,
            AnnotationIntent::ResolveGuide { .. }
                | AnnotationIntent::Confirm { .. }
                | AnnotationIntent::ConfirmSuggestion { .. }
                | AnnotationIntent::ConfirmSuggestionDeletion
        ) {
            if let AnnotationIntent::ResolveGuide {
                disposition,
                reconcile_version,
            } = intent
            {
                let object_group_id =
                    projection::displayed_guide_group(&state, target.task_id, &context.item)?
                        .ok_or_else(|| invalid("Select a conversion guide"))?;
                let expected = crate::assignment::MigrationTargetExpectation::current(
                    &state,
                    target.task_id,
                    &object_group_id,
                )?;
                let conflict = state
                    .migration_dependencies
                    .get(target.task_id)
                    .and_then(|m| m.get(&object_group_id))
                    .is_some_and(|marker| {
                        marker.kind != labello_domain::MigrationDependencyKind::ManualSelection
                    });
                if *reconcile_version
                    != conflict.then_some(expected.expected_guide_annotation_version)
                {
                    return Err(StorageError::AssignmentConflict(
                        "Reconcile the current guide version".into(),
                    ));
                }
                let image = &metadata.images[target.image_id];
                let ctx = AssignmentContext {
                    kind: target.kind.clone(),
                    ..target
                };
                match disposition {
                    labello_contract::review_work::DispositionProposal::Skeleton { geometry } => {
                        let guide =
                            state.migration_target(target.task_id, &expected.object_group_id)?;
                        let current =
                            state.current_annotation(&guide.reserved_skeleton_annotation_id);
                        let AnnotationGeometry::Skeleton(pose) = editor.target_geometry(
                            geometry,
                            current.map(|a| (&a.annotation_id, a.version)),
                        )?
                        else {
                            return Err(invalid("Expected a skeleton"));
                        };
                        self.save_guide_unlocked(
                            user,
                            ctx,
                            None,
                            &expected,
                            pose,
                            &metadata,
                            image,
                            state.clone(),
                            &event_id,
                        )
                        .await?;
                    }
                    labello_contract::review_work::DispositionProposal::Exclude {
                        reason,
                        note,
                    } => {
                        self.exclude_guide_unlocked(
                            user,
                            ctx,
                            None,
                            &expected,
                            review::category(*reason),
                            note.clone(),
                            &metadata,
                            image,
                            state.clone(),
                            &event_id,
                        )
                        .await?;
                    }
                }
                if context.item == WorkflowItem::Overview {
                    return Ok(CommandResult::Committed(event_id));
                }
            } else if migration_confirm {
                let set = state
                    .migration_target_sets
                    .get(target.task_id)
                    .ok_or_else(|| invalid("missing migration target set"))?;
                let hash = state.current_migration_state_hash(target.task_id)?;
                let confirmation =
                    labello_domain::migration_confirmation_hash(&set.target_set_hash, &hash)?;
                self.submit_migration_overview_unlocked(
                    user,
                    &target,
                    task,
                    &state,
                    &set.target_set_hash,
                    &hash,
                    &confirmation,
                    &event_id,
                )
                .await?;
            } else {
                let payloads = match intent {
                    AnnotationIntent::Confirm { changes } => {
                        if requires_suggestion_decision(&state, target.task_id, &context.item) {
                            return Err(invalid(
                                "confirm acceptance or deletion of the displayed suggestion",
                            ));
                        }
                        mutations(editor.changes(&state, changes)?, &state, task, user)?
                    }
                    AnnotationIntent::ConfirmSuggestion { .. }
                    | AnnotationIntent::ConfirmSuggestionDeletion => editor.suggestion_decision(
                        &state,
                        &metadata.dataset_id,
                        user,
                        proof_guard,
                        intent,
                    )?,
                    _ => unreachable!(),
                };
                let payloads = validate_annotation_batch(
                    &state,
                    target.assignment_id,
                    task,
                    metadata.images[target.image_id].dimensions(),
                    &actor,
                    payloads,
                )?;
                self.apply_workflow_annotation_unlocked(
                    &state,
                    task,
                    &actor,
                    target.assignment_id,
                    payloads,
                    ItemSave::Confirm(Some(&event_id)),
                )
                .await?;
            }
            drop(_image);
            let Ok(forward) = self.forward_visit(&metadata, user, &selection, &state, a) else {
                return Ok(CommandResult::Confirmed(event_id, ItemClaim::RetryLater));
            };
            let next = if let Some(entry) = forward {
                Box::pin(self.advance_history_after_decision(
                    &metadata, user, task, lease, &entry, &event_id, a,
                ))
                .await
            } else {
                if let Some(next) = self
                    .display_reserved(
                        &metadata,
                        user,
                        &selection,
                        lease.workspace,
                        target.image_id,
                        next_reservation,
                    )
                    .await
                {
                    return Ok(CommandResult::Advanced(event_id, None, next));
                }
                drop(_admission);
                drop(_config);
                self.acquire_workspace_item(
                    user,
                    &selection,
                    lease.workspace,
                    false,
                    std::slice::from_ref(target.assignment_id),
                )
                .await
            };
            return Ok(CommandResult::Confirmed(
                event_id,
                next.unwrap_or(ItemClaim::RetryLater),
            ));
        } else {
            let mut payloads = Vec::new();
            let draft = match intent {
                AnnotationIntent::SaveDraft { draft }
                | AnnotationIntent::Skip { draft: Some(draft) } => Some(draft),
                _ => None,
            };
            if let Some(draft) = draft {
                let event = editor.draft(&state, target.assignment_id, draft)?;
                if !labello_domain::pose_writes_enabled(metadata.schema_version)
                    && match &event {
                        WorkflowEvent::DraftSaved { geometry, .. } => {
                            geometry_has_absence(geometry)
                        }
                        WorkflowEvent::EditsSaved { edits, .. } => edits_have_absence(edits),
                        _ => false,
                    }
                {
                    return Ok(CommandResult::Blocked(
                        AnnotationBlockReason::RequiresUpgradedDataset,
                    ));
                }
                payloads.push(workflow_payload(event));
                payloads.extend(reopen_annotation_payload(&state, target.task_id, now));
            }
            if matches!(intent, AnnotationIntent::Skip { .. }) {
                payloads.push(release_item_payload(a, now));
            } else {
                let mut renewed = a.clone();
                renew_assignment(&mut renewed, now);
                payloads.push(EventPayload::AssignmentUpdated {
                    assignment: renewed,
                });
            }
            self.commit_payloads_unlocked(target.image_id, &actor, payloads, None, Some(&event_id))
                .await?;
        }
        Ok(CommandResult::Committed(event_id))
    }
}

#[derive(serde::Deserialize, serde::Serialize)]
pub(super) struct NavigationIntent {
    generation: u64,
    source_image: ImageId,
    source_assignment: AssignmentId,
    pub(super) event_id: labello_domain::EventId,
    image_id: ImageId,
    root: AssignmentId,
}

impl NavigationIntent {
    pub(super) async fn record(
        &mut self,
        path: &std::path::Path,
        generation: u64,
    ) -> StorageResult<()> {
        if self.generation != 0 && self.generation != generation {
            return Err(StorageError::AssignmentConflict(
                "history destination changed".into(),
            ));
        }
        self.generation = generation;
        workspace::write_private(path, self).await
    }
}

impl DatasetRepository {
    fn forward_visit(
        &self,
        metadata: &DatasetMetadata,
        user: &UserId,
        selection: &WorkflowSelection,
        state: &ImageState,
        source: &Assignment,
    ) -> StorageResult<Option<labello_domain::WorkflowHistoryEntry>> {
        let history = self.review_history_cache.workflow_history(
            user,
            selection,
            metadata.workflow_queue.history_depth,
        )?;
        Ok(
            projection::history_index(&history, state, &source.assignment_id)
                .and_then(|i| i.checked_sub(1))
                .and_then(|i| history.get(i).cloned()),
        )
    }

    #[allow(clippy::too_many_arguments)]
    async fn advance_history_after_decision(
        &self,
        metadata: &DatasetMetadata,
        user: &UserId,
        task: &TaskDefinition,
        lease: &WorkspaceLease<'_>,
        entry: &labello_domain::WorkflowHistoryEntry,
        receipt: &labello_domain::EventId,
        source: &Assignment,
    ) -> StorageResult<ItemClaim> {
        let id = labello_domain::EventId::new(format!(
            "advance_{}",
            blake3::hash(receipt.as_str().as_bytes()).to_hex()
        ));
        let path = self
            .root()
            .join(".labello/command-intents")
            .join(id.as_str());
        let mut intent = NavigationIntent {
            generation: 0,
            event_id: id,
            image_id: entry.image_id.clone(),
            root: entry.assignment_id.clone(),
            source_image: source.image_id.clone(),
            source_assignment: source.assignment_id.clone(),
        };
        let review = source.kind == AssignmentKind::Review;
        let independent = review && self.has_independent_workflow_review(metadata, user).await?;
        let history::Reopened::Assignment(assignment) = self
            .reopen_history_locked(
                user,
                AssignmentContext {
                    assignment_id: &entry.assignment_id,
                    image_id: &entry.image_id,
                    task_id: &task.task_id,
                    kind: source.kind.clone(),
                },
                task,
                metadata,
                independent,
                Some((lease.workspace, &mut intent, &path)),
            )
            .await?
        else {
            return Ok(ItemClaim::RetryLater);
        };
        if review {
            // Reviewed responses carry a displayed editor, never a bare claim.
            let (_, displayed) = self
                .refresh_item_locked(
                    metadata,
                    user,
                    AssignmentContext {
                        assignment_id: &assignment.assignment_id,
                        image_id: &assignment.image_id,
                        task_id: &assignment.task_id,
                        kind: assignment.kind.clone(),
                    },
                    true,
                    false,
                    Some(&WorkspaceLease {
                        workspace: lease.workspace,
                        generation: intent.generation,
                    }),
                    None,
                )
                .await?;
            return Ok(displayed.map_or(ItemClaim::RetryLater, |item| {
                ItemClaim::Claimed(Box::new(item))
            }));
        }
        let state = self.load_image_state(&assignment.image_id).await?;
        let mut next = claimed_item(&state, assignment);
        next.generation = intent.generation;
        next.writable = true;
        self.project_workspace(metadata, &state, &mut next, false)
            .await?;
        Ok(ItemClaim::Claimed(Box::new(next)))
    }

    /// Reopen the most recent review visit without requiring a current working
    /// lease. The journal binds retries to the original destination and tab.
    pub async fn previous_review(
        &self,
        user: &UserId,
        selection: &WorkflowSelection,
        workspace: &Workspace,
        image: &ImageId,
        root: &AssignmentId,
        operation: &str,
    ) -> StorageResult<CommandResult> {
        if selection.kind != AssignmentKind::Review {
            return Err(invalid("expected a review selection"));
        }
        self.ensure_artifact_migration().await?;
        let _config = self.review_config_lock.read().await;
        let _admission = self.assignment_claim_lock.lock().await;
        let metadata = self.load_workflow_dataset().await?;
        require_role(
            &metadata.role_assignments,
            &metadata.dataset_id,
            user,
            DatasetRole::Reviewer,
        )?;
        self.require_open_selection(selection, workspace).await?;
        ensure_assignment_target_exists(&metadata, image, &selection.task_id)?;
        let task = metadata.task(&selection.task_id).expect("validated task");
        if !Self::task_supports_assignment(task, &selection.kind)? {
            return Err(StorageError::AssignmentConflict(
                "review workflow disabled".into(),
            ));
        }
        let identity = serde_json::to_vec(&(
            &metadata.dataset_id,
            user,
            &workspace.0,
            selection,
            operation,
        ))
        .expect("serializable review navigation identity");
        let prefix = format!("previous_{}", blake3::hash(&identity).to_hex());
        let target = serde_json::to_vec(&(image, root)).expect("serializable history target");
        let event_id =
            labello_domain::EventId::new(format!("{prefix}_{}", blake3::hash(&target).to_hex()));
        let path = self.root().join(".labello/command-intents").join(prefix);
        let mut saved = match crate::fsjson::read_json::<NavigationIntent>(&path).await {
            Ok(saved)
                if saved.event_id == event_id
                    && saved.image_id == *image
                    && saved.root == *root =>
            {
                saved
            }
            Ok(_) => {
                return Err(StorageError::AssignmentConflict(
                    "operation already used with other inputs".into(),
                ));
            }
            Err(StorageError::NotFound(_)) => NavigationIntent {
                generation: 0,
                event_id,
                image_id: image.clone(),
                root: root.clone(),
                source_image: image.clone(),
                source_assignment: root.clone(),
            },
            Err(e) => return Err(e),
        };
        if saved.generation > 0
            && let Some(result) = self.navigation_receipt(&saved, workspace, user).await?
        {
            return Ok(result);
        }
        self.prepare_review_history().await?;
        let history = self.review_history_cache.workflow_history(
            user,
            selection,
            metadata.workflow_queue.history_depth,
        )?;
        let Some(latest) = history.first() else {
            return Ok(CommandResult::HistoryBoundary);
        };
        if latest.image_id != *image || latest.assignment_id != *root {
            return Err(StorageError::AssignmentConflict(
                "latest review visit changed".into(),
            ));
        }
        // A tab can already be displaying an earlier visit on another image.
        // Only images with a recorded visit can have a displayed review cursor.
        let now = labello_domain::now();
        for seen_image in self
            .review_history_cache
            .workflow_history_images(user, selection)?
        {
            if !metadata.images.contains_key(&seen_image) {
                continue;
            }
            let state = self
                .workflow_polling_state(&seen_image, metadata.bounding_box_visibility)
                .await?;
            for held in &state.assignments {
                if held.assigned_to == *user
                    && held.task_id == selection.task_id
                    && held.kind == AssignmentKind::Review
                    && held.status == AssignmentStatus::Active
                    && !assignment_is_expired(held, now)
                    && state.workflow_seen.contains_key(&held.assignment_id)
                    && state
                        .workflow_assignments
                        .get(&held.assignment_id)
                        .is_some_and(|visit| visit.item.variant() == selection.variant)
                    && self
                        .binding(&seen_image, &held.assignment_id)
                        .await?
                        .is_some_and(|binding| binding.owner == workspace.0)
                {
                    return Err(StorageError::AssignmentConflict(
                        "review workspace already displays a visit".into(),
                    ));
                }
            }
        }
        let independent = self
            .has_independent_workflow_review(&metadata, user)
            .await?;
        let requested = AssignmentContext {
            assignment_id: root,
            image_id: image,
            task_id: &selection.task_id,
            kind: AssignmentKind::Review,
        };
        if matches!(
            self.reopen_history_locked(
                user,
                requested,
                task,
                &metadata,
                independent,
                Some((workspace, &mut saved, &path))
            )
            .await?,
            history::Reopened::IndependentReviewerRequired
        ) {
            return Ok(CommandResult::Blocked(
                AnnotationBlockReason::IndependentReviewerRequired,
            ));
        }
        self.navigation_receipt(&saved, workspace, user)
            .await?
            .ok_or_else(|| invalid("missing navigation receipt"))
    }

    async fn navigation_receipt(
        &self,
        saved: &NavigationIntent,
        w: &Workspace,
        user: &UserId,
    ) -> StorageResult<Option<CommandResult>> {
        let events = self.load_events(&saved.image_id).await?;
        let Some(event) = events
            .iter()
            .find(|e| e.event_id == saved.event_id && e.actor_user_id == *user)
        else {
            return Ok(None);
        };
        let assignment = match &event.payload {
            EventPayload::AssignmentUpdated { assignment } => assignment,
            EventPayload::Workflow { event } => match event.as_ref() {
                WorkflowEvent::AssignmentOpened { assignment, .. } => assignment,
                _ => return Err(invalid("invalid navigation receipt")),
            },
            _ => return Err(invalid("invalid navigation receipt")),
        };
        let binding = self
            .binding(&saved.image_id, &assignment.assignment_id)
            .await?
            .filter(|b| b.owner == w.0 && b.generation == saved.generation)
            .ok_or_else(|| StorageError::AssignmentConflict("history lease changed".into()))?;
        Ok(Some(CommandResult::Navigated(
            saved.event_id.clone(),
            saved.image_id.clone(),
            assignment.assignment_id.clone(),
            binding.generation,
        )))
    }

    async fn finish_command_leave(
        &self,
        metadata: &DatasetMetadata,
        user: &UserId,
        selection: &WorkflowSelection,
        w: &Workspace,
        transferred: &std::collections::BTreeMap<String, labello_contract::DecimalU64>,
    ) -> StorageResult<()> {
        let generations = transferred
            .iter()
            .map(|(id, generation)| (id.as_str().into(), generation.0))
            .collect();
        self.close_selection(selection, w).await?;
        self.release_workflow_reservations(
            metadata,
            user,
            selection,
            &[],
            true,
            Some(w),
            Some(&generations),
        )
        .await
    }
}

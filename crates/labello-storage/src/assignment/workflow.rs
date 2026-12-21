use super::*;
use labello_domain::{
    ImageState, WorkflowAnnotation, WorkflowAssignmentContext, WorkflowConfirmation, WorkflowEvent,
    WorkflowItem, WorkflowItemRef, WorkflowObject, WorkflowPreparation, WorkflowSelection,
    WorkflowVariant,
};

mod availability;
mod waits;
pub(crate) use waits::QueueWait;
use waits::object_allocation_until;
pub(super) mod commands;
#[cfg(test)]
mod edits;
mod history;
mod preparation;
mod projection;
pub(super) mod scheduling;
use scheduling::Schedule;
pub(super) mod workspace;
use workspace::{Workspace, WorkspaceLease};
#[cfg(test)]
mod tests;

pub(super) enum ItemSave<'a> {
    #[cfg(test)]
    Draft,
    Confirm(Option<&'a labello_domain::EventId>),
}

fn workflow_payload(event: WorkflowEvent) -> EventPayload {
    EventPayload::Workflow {
        event: Box::new(event),
    }
}

fn release_item_payload(assignment: &Assignment, now: labello_domain::Timestamp) -> EventPayload {
    let mut released = assignment.clone();
    released.status = AssignmentStatus::Cancelled;
    released.updated_at = now;
    EventPayload::AssignmentUpdated {
        assignment: released,
    }
}

fn reopen_annotation_payload(
    state: &ImageState,
    task: &TaskId,
    now: labello_domain::Timestamp,
) -> Option<EventPayload> {
    (!state.assignment_eligible(task)).then(|| EventPayload::TaskStateChanged {
        task_state: TaskState {
            task_id: task.clone(),
            status: TaskStatus::InProgress,
            outcome: None,
            assigned_to: None,
            completed_by: None,
            completed_at: None,
            updated_at: now,
        },
    })
}

fn matches_definition(context: &WorkflowAssignmentContext, fingerprint: &str) -> bool {
    context.task_fingerprint == fingerprint
}

#[cfg(test)]
fn add_draft_renewal(
    payloads: &mut Vec<EventPayload>,
    renewed: Assignment,
    metadata: &labello_domain::DatasetMetadata,
    state: &ImageState,
) {
    let needs_pin = metadata.schema_version == labello_domain::POSE_SCHEMA_VERSION
        && metadata
            .task(&renewed.task_id)
            .is_some_and(|task| task.annotation_type == labello_domain::AnnotationType::Skeleton)
        && !state
            .pose_history
            .as_ref()
            .is_some_and(|h| h.assignments.contains_key(&renewed.assignment_id));
    let renewal = EventPayload::AssignmentUpdated {
        assignment: renewed,
    };
    if needs_pin {
        // The first edit on a legacy lease needs the fingerprint-proven pin in replay.
        payloads.insert(0, renewal);
    } else {
        payloads.push(renewal);
    }
}

fn validate_definition(
    context: &WorkflowAssignmentContext,
    task: &TaskDefinition,
) -> StorageResult<()> {
    if !matches_definition(context, &labello_domain::workflow_task_fingerprint(task)) {
        return Err(StorageError::AssignmentConflict(
            "workflow definition changed since this item was claimed".into(),
        ));
    }
    Ok(())
}

fn overview_fingerprint(state: &ImageState, task: &TaskDefinition) -> String {
    let mut definition = task.clone();
    definition.prelabel_config_ids.clear();
    state.review_target_fingerprint(&definition)
}

fn review_task_current(
    state: &ImageState,
    task: &TaskId,
    captured: &WorkflowAssignmentContext,
) -> bool {
    state.task_states.get(task).is_some_and(|s| {
        state.review_work_eligible(task)
            || (captured.source_assignment_id.is_some() && s.status == TaskStatus::Completed)
    })
}

pub(super) fn validate_review_target(
    state: &ImageState,
    task: &TaskDefinition,
    captured: &WorkflowAssignmentContext,
) -> StorageResult<()> {
    // A task-level Overview target survives edits and removals. The fingerprint
    // also binds the exact object versions the reviewer was shown.
    if captured.review_target.as_ref().is_none_or(|target| {
        !state
            .review_targets(task)
            .is_ok_and(|targets| targets.contains(target))
    }) {
        return Err(StorageError::AssignmentConflict(
            "review target changed".into(),
        ));
    }
    if captured.item == WorkflowItem::Overview
        && (captured.overview_fingerprint.as_ref() != Some(&overview_fingerprint(state, task))
            || !state.workflow_pending_reviews(task)?.is_empty())
    {
        return Err(StorageError::AssignmentConflict(
            "Overview targets or prerequisites changed".into(),
        ));
    }
    Ok(())
}

fn initial_preparation(state: &ImageState, task: &TaskDefinition) -> WorkflowPreparation {
    let objects = if let Some(set) = state.migration_target_sets.get(&task.task_id) {
        let mut targets = set.targets.iter().collect::<Vec<_>>();
        targets.sort_by_key(|target| target.sequence_index);
        targets
            .into_iter()
            .map(|target| WorkflowObject::Migration {
                object_group_id: target.object_group_id.clone(),
            })
            .collect()
    } else {
        state
            .visible_annotations()
            .filter(|a| a.task_id == task.task_id)
            .map(|annotation| WorkflowObject::Annotation {
                annotation_id: annotation.annotation_id.clone(),
            })
            .collect()
    };
    WorkflowPreparation {
        objects,
        ..Default::default()
    }
}

fn annotation_objects(state: &ImageState, task: &TaskDefinition) -> usize {
    if state.workflow_preparations.contains_key(&task.task_id) {
        state.workflow_pending_objects(&task.task_id).len()
    } else {
        initial_preparation(state, task).objects.len()
    }
}

impl DatasetRepository {
    #[cfg(test)]
    pub(super) async fn claim_rank(
        &self,
        metadata: &DatasetMetadata,
        state: &ImageState,
        task: &TaskDefinition,
        kind: &AssignmentKind,
    ) -> StorageResult<labello_domain::ClaimRank> {
        let (outside_full_coverage, remaining_workflows) = self
            .scheduling_distance(metadata, state, Some(&task.task_id))
            .await?;
        Self::item_rank(
            state,
            task,
            kind,
            outside_full_coverage,
            remaining_workflows,
        )
    }

    pub(crate) fn item_rank(
        state: &ImageState,
        task: &TaskDefinition,
        kind: &AssignmentKind,
        outside_full_coverage: bool,
        remaining_workflows: usize,
    ) -> StorageResult<labello_domain::ClaimRank> {
        let pending = match kind {
            AssignmentKind::Review if state.review_work_eligible(&task.task_id) => {
                state.workflow_pending_reviews(task)?.len()
            }
            AssignmentKind::Annotation => annotation_objects(state, task),
            _ => 0,
        };
        let downstream =
            *kind == AssignmentKind::Annotation && task.review.workflow == ReviewWorkflow::Approval;
        Ok(labello_domain::ClaimRank {
            outside_full_coverage,
            remaining_workflows,
            nonterminal_item: pending != 0 || downstream,
            remaining_items: task
                .annotation_type
                .kind()
                .estimated_remaining_work(pending, 1),
        })
    }
}

fn pending_revisit(state: &ImageState, task: &TaskId, pending: &[WorkflowObject]) -> bool {
    let Some(markers) = state.migration_dependencies.get(task) else {
        return false;
    };
    state.conversions.contains_key(task)
        && pending.iter().all(|object| match object {
            WorkflowObject::Migration { object_group_id } => markers.contains_key(object_group_id),
            _ => false,
        })
}

fn held_item<'a>(
    state: &'a ImageState,
    selection: &WorkflowSelection,
    item: &WorkflowItem,
    user: &UserId,
    fingerprint: &str,
    displayed_only: bool,
    now: labello_domain::Timestamp,
) -> Option<&'a Assignment> {
    state.assignments.iter().find(|held| {
        held.task_id == selection.task_id
            && held.assigned_to == *user
            && held.kind == selection.kind
            && held.status == AssignmentStatus::Active
            && !assignment_is_expired(held, now)
            && (!displayed_only || state.workflow_seen.contains_key(&held.assignment_id))
            && state
                .workflow_assignments
                .get(&held.assignment_id)
                .is_some_and(|context| {
                    context.item == *item && matches_definition(context, fingerprint)
                })
    })
}

// A stale unseen review reservation can block either pass. A previous writer
// could issue one through history, or visibility may have changed since claim.
// Never infer that a displayed draft is disposable from a changed target.
fn replace_on_acquire(
    state: &ImageState,
    task: &TaskDefinition,
    a: &Assignment,
    pass: WorkflowVariant,
    fingerprint: &str,
) -> bool {
    let captured = &state.workflow_assignments[&a.assignment_id];
    let unseen_review =
        a.kind == AssignmentKind::Review && !state.workflow_seen.contains_key(&a.assignment_id);
    if unseen_review && validate_review_target(state, task, captured).is_err() {
        return true;
    }
    // A competing independent item only displaces a fallback temporarily.
    captured.item.variant() == pass
        && (!matches_definition(captured, fingerprint)
            || (unseen_review
                && !state.workflow_held_review_allowed(&a.assignment_id, &a.assigned_to, false)))
}

// Resuming must satisfy the same target and independence checks as display.
fn resumable_review(
    state: &ImageState,
    assignment: &Assignment,
    candidate: &WorkflowAssignmentContext,
    independent_available: bool,
) -> bool {
    let captured = &state.workflow_assignments[&assignment.assignment_id];
    captured.review_target == candidate.review_target
        && captured.overview_fingerprint == candidate.overview_fingerprint
        && state.workflow_held_review_allowed(
            &assignment.assignment_id,
            &assignment.assigned_to,
            independent_available,
        )
}

fn offers_items(state: &ImageState, task: &TaskDefinition) -> bool {
    task.enabled
        && state.included_in_completion_denominator(&task.task_id)
        && (task.manual_box_guide_migration.is_none()
            || state.migration_target_sets.contains_key(&task.task_id))
}

fn candidates(
    state: &ImageState,
    task: &TaskDefinition,
    selection: &WorkflowSelection,
    resume_for: Option<&UserId>,
) -> StorageResult<Vec<WorkflowAssignmentContext>> {
    if !offers_items(state, task) {
        return Ok(vec![]);
    }
    let contexts = match selection.kind {
        AssignmentKind::Annotation if state.assignment_eligible(&task.task_id) => {
            if !state.workflow_preparations.contains_key(&task.task_id) {
                return Ok(vec![]);
            }
            let pending = state.workflow_pending_objects(&task.task_id);
            let items = match selection.variant {
                WorkflowVariant::Objects => pending
                    .into_iter()
                    .map(|object| WorkflowItem::Object { object })
                    .collect(),
                WorkflowVariant::Overview => {
                    if state.workflow_preparations[&task.task_id].status
                        == labello_domain::WorkflowPreparationStatus::Pending
                    {
                        return Ok(vec![]);
                    }
                    if !pending.is_empty() {
                        let Some(user) = resume_for else {
                            return Ok(vec![]);
                        };
                        if !pending_revisit(state, &task.task_id, &pending)
                            || held_item(
                                state,
                                selection,
                                &WorkflowItem::Overview,
                                user,
                                &labello_domain::workflow_task_fingerprint(task),
                                true,
                                labello_domain::now(),
                            )
                            .is_none()
                        {
                            return Ok(vec![]);
                        }
                    }
                    vec![WorkflowItem::Overview]
                }
            };
            items
                .into_iter()
                .map(|item| WorkflowAssignmentContext {
                    item,
                    task_fingerprint: labello_domain::workflow_task_fingerprint(task),
                    overview_fingerprint: None,
                    review_target: None,
                    review_exception: false,
                    source_assignment_id: None,
                })
                .collect()
        }
        AssignmentKind::Review
            if task.review.workflow == ReviewWorkflow::Approval
                && state.review_work_eligible(&task.task_id) =>
        {
            let pending = state.workflow_pending_reviews(task)?;
            let targets = match selection.variant {
                WorkflowVariant::Objects => pending,
                WorkflowVariant::Overview if pending.is_empty() => state
                    .review_targets(task)?
                    .into_iter()
                    .rev()
                    .take(1)
                    .collect(),
                WorkflowVariant::Overview => vec![],
            };
            targets
                .into_iter()
                .map(|target| WorkflowAssignmentContext {
                    task_fingerprint: labello_domain::workflow_task_fingerprint(task),
                    overview_fingerprint: (selection.variant == WorkflowVariant::Overview)
                        .then(|| overview_fingerprint(state, task)),
                    item: WorkflowItem::from_review_target(&target),
                    review_target: Some(target),
                    review_exception: false,
                    source_assignment_id: None,
                })
                .collect()
        }
        _ => vec![],
    };
    Ok(contexts)
}

#[derive(PartialEq, Eq)]
enum CandidateAccess {
    Available,
    Claimed,
    Ineligible,
}

// Both the picker and the dataset-wide self-review check must see the
// candidate as acquisition will see it after retiring this user's stale
// leases. Only acquisition actually releases them, under the image lock.
fn candidate_access(
    state: &ImageState,
    task: &TaskDefinition,
    selection: &WorkflowSelection,
    context: &WorkflowAssignmentContext,
    user: Option<&UserId>,
    independent_available: bool,
    now: labello_domain::Timestamp,
) -> CandidateAccess {
    let mut access = CandidateAccess::Available;
    let mut retained = None;
    for a in &state.assignments {
        if assignment_is_expired(a, now)
            || !blocks_item(state, &selection.task_id, &selection.kind, &context.item, a)
        {
            continue;
        }
        let Some(held) = state.workflow_assignments.get(&a.assignment_id) else {
            access = CandidateAccess::Claimed;
            continue;
        };
        if Some(&a.assigned_to) != user || a.kind != selection.kind {
            access = CandidateAccess::Claimed;
        } else if !replace_on_acquire(state, task, a, selection.variant, &context.task_fingerprint)
        {
            if held.item == context.item {
                retained = Some(a);
            } else {
                access = CandidateAccess::Claimed;
            }
        }
    }
    if let Some(target) = &context.review_target {
        let eligible = match retained {
            Some(a) => resumable_review(state, a, context, independent_available),
            None => {
                !independent_available
                    || state.workflow_independent_reviewer(
                        &context.item,
                        target,
                        user.expect("review queues require a user"),
                    )
            }
        };
        if !eligible {
            return CandidateAccess::Ineligible;
        }
    }
    access
}

fn claimable(
    state: &ImageState,
    selection: &WorkflowSelection,
    context: &WorkflowAssignmentContext,
    now: labello_domain::Timestamp,
) -> bool {
    !state.assignments.iter().any(|assignment| {
        !assignment_is_expired(assignment, now)
            && blocks_item(
                state,
                &selection.task_id,
                &selection.kind,
                &context.item,
                assignment,
            )
    })
}

fn blocks_item(
    state: &ImageState,
    task: &TaskId,
    kind: &AssignmentKind,
    item: &WorkflowItem,
    assignment: &Assignment,
) -> bool {
    assignment.task_id == *task
        && assignment.status == AssignmentStatus::Active
        && state
            .workflow_assignments
            .get(&assignment.assignment_id)
            .is_none_or(|held| {
                assignment.kind != *kind
                    || held.item == *item
                    || held.item == WorkflowItem::Overview
                    || *item == WorkflowItem::Overview
            })
}

fn opening_payloads(
    user: &UserId,
    image_id: &ImageId,
    selection: &WorkflowSelection,
    context: WorkflowAssignmentContext,
    scoped: bool,
    now: labello_domain::Timestamp,
) -> (Assignment, Vec<EventPayload>) {
    let assignment = Assignment {
        assignment_id: if scoped {
            format!("tab_{}", AssignmentId::generate()).into()
        } else {
            AssignmentId::generate()
        },
        image_id: image_id.clone(),
        task_id: selection.task_id.clone(),
        assigned_to: user.clone(),
        kind: selection.kind.clone(),
        status: AssignmentStatus::Active,
        expires_at: Some(lease_expiration(now)),
        created_at: now,
        updated_at: now,
    };
    let mut payloads = vec![workflow_payload(WorkflowEvent::AssignmentOpened {
        assignment: assignment.clone(),
        context,
    })];
    if selection.kind == AssignmentKind::Annotation {
        payloads.push(EventPayload::TaskStateChanged {
            task_state: TaskState {
                task_id: selection.task_id.clone(),
                status: TaskStatus::InProgress,
                outcome: None,
                assigned_to: None,
                completed_by: None,
                completed_at: None,
                updated_at: now,
            },
        });
    }
    (assignment, payloads)
}

impl DatasetRepository {
    #[cfg(test)]
    pub async fn save_workflow_draft(
        &self,
        user: &UserId,
        assignment: AssignmentContext<'_>,
        geometry: AnnotationGeometry,
        expected_sequence: u64,
    ) -> StorageResult<ImageState> {
        self.ensure_artifact_migration().await?;
        let _config = self.review_config_lock.read().await;
        let _admission = self.assignment_claim_lock.lock().await;
        let metadata = self.load_workflow_dataset().await?;
        if assignment.kind != AssignmentKind::Annotation {
            return Err(StorageError::InvalidAssignment(
                "partial drafts require annotation work".into(),
            ));
        }
        require_role(
            &metadata.role_assignments,
            &metadata.dataset_id,
            user,
            DatasetRole::Annotator,
        )?;
        ensure_assignment_target_exists(&metadata, assignment.image_id, assignment.task_id)?;
        let task = metadata.task(assignment.task_id).expect("validated task");
        let lock = self.image_lock(assignment.image_id);
        let _image = lock.lock().await;
        let state = self.load_image_state(assignment.image_id).await?;
        let stored = exact_active_assignment(
            &state.assignments,
            assignment.assignment_id,
            assignment.image_id,
            assignment.task_id,
            user,
            &AssignmentKind::Annotation,
            labello_domain::now(),
        )?;
        let context = state
            .workflow_assignments
            .get(assignment.assignment_id)
            .ok_or_else(|| StorageError::AssignmentConflict("missing object context".into()))?;
        let target = state.active_annotations().find(|a| {
            a.task_id == task.task_id && state.workflow_object_matches_annotation(&context.item, a)
        });
        let effective = state.pose_task_for_target(
            task,
            assignment.assignment_id,
            target.map(|a| (&a.annotation_id, a.version)),
        )?;
        labello_domain::validate_workflow_partial_geometry(&effective, &geometry)?;
        validate_definition(context, task)?;
        if let Some(previous) = state.workflow_object_draft(assignment.task_id, &context.item)
            && previous.geometry == geometry
            && previous.previous_sequence == expected_sequence
            && state.workflow_drafts.get(assignment.assignment_id) == Some(previous)
        {
            return Ok(state);
        }
        let mut renewed = stored.clone();
        renew_assignment(&mut renewed, labello_domain::now());
        let mut payloads = vec![workflow_payload(WorkflowEvent::DraftSaved {
            task_id: assignment.task_id.clone(),
            assignment_id: assignment.assignment_id.clone(),
            geometry,
            expected_sequence,
        })];
        payloads.extend(reopen_annotation_payload(
            &state,
            assignment.task_id,
            labello_domain::now(),
        ));
        add_draft_renewal(&mut payloads, renewed, &metadata, &state);
        self.append_payloads_with_state_unlocked(
            assignment.image_id,
            &Actor {
                user_id: user.clone(),
                role: DatasetRole::Annotator,
            },
            payloads,
        )
        .await
        .map(|(_, state)| state)
    }

    #[cfg(test)]
    pub async fn confirm_workflow_review(
        &self,
        user: &UserId,
        assignment: AssignmentContext<'_>,
        review: ReviewRecord,
    ) -> StorageResult<ImageState> {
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
        ensure_assignment_target_exists(&metadata, assignment.image_id, assignment.task_id)?;
        let task = metadata.task(assignment.task_id).expect("validated task");
        let independent_available = self
            .has_independent_workflow_review(&metadata, user)
            .await?;
        let lock = self.image_lock(assignment.image_id);
        let _image = lock.lock().await;
        let state = self.load_image_state(assignment.image_id).await?;
        workspace::require_legacy(assignment.assignment_id)?;
        self.confirm_review_unlocked(
            user,
            assignment,
            task,
            &state,
            review,
            independent_available,
            None,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn confirm_review_unlocked(
        &self,
        user: &UserId,
        assignment: AssignmentContext<'_>,
        task: &TaskDefinition,
        state: &ImageState,
        review: ReviewRecord,
        independent_available: bool,
        receipt: Option<&labello_domain::EventId>,
    ) -> StorageResult<ImageState> {
        let context = state
            .workflow_assignments
            .get(assignment.assignment_id)
            .ok_or_else(|| StorageError::AssignmentConflict("item context is missing".into()))?;
        if review.reviewer_user_id != *user || assignment.kind != AssignmentKind::Review {
            return Err(StorageError::Unauthorized(
                "review belongs to another worker".into(),
            ));
        }
        if let Some(confirmed) = state.workflow_confirmations.get(assignment.assignment_id) {
            let mut retry = review.clone();
            if let Some(previous) = &confirmed.review {
                retry.timestamp = previous.timestamp;
                if retry == *previous {
                    return Ok(state.clone());
                }
            }
            return Err(StorageError::AssignmentConflict(
                "changed review confirmation retry".into(),
            ));
        }
        crate::assignment::active_assignment_for_target(
            &state.assignments,
            assignment.assignment_id,
            assignment.image_id,
            assignment.task_id,
            user,
            &AssignmentKind::Review,
            labello_domain::now(),
        )?;
        validate_definition(context, task)?;
        validate_review_target(state, task, context)?;
        if !task.enabled
            || task.review.workflow != ReviewWorkflow::Approval
            || !review_task_current(state, assignment.task_id, context)
            || context.review_target.as_ref() != Some(&review.target)
            || review.decision != ReviewDecision::Approved
        {
            return Err(StorageError::AssignmentConflict(
                "review target changed or needs a correction transaction".into(),
            ));
        }
        if !state.workflow_held_review_allowed(
            assignment.assignment_id,
            user,
            independent_available,
        ) {
            return Err(StorageError::AssignmentConflict(
                "independent review work is available".into(),
            ));
        }
        let now = labello_domain::now();
        let mut payloads = vec![
            EventPayload::ReviewRecorded {
                review: review.clone(),
            },
            workflow_payload(WorkflowEvent::ItemConfirmed {
                confirmation: WorkflowConfirmation {
                    assignment_id: assignment.assignment_id.clone(),
                    task_id: task.task_id.clone(),
                    annotation: None,
                    reviewed_targets: vec![review.target.clone()],
                    review: Some(review),
                },
            }),
        ];
        if context.item == WorkflowItem::Overview {
            payloads.push(EventPayload::TaskStateChanged {
                task_state: TaskState {
                    task_id: task.task_id.clone(),
                    status: TaskStatus::Completed,
                    outcome: Some(TaskOutcome::Approved),
                    assigned_to: None,
                    completed_by: Some(user.clone()),
                    completed_at: Some(now),
                    updated_at: now,
                },
            });
        }
        self.commit_payloads_unlocked(
            assignment.image_id,
            &Actor {
                user_id: user.clone(),
                role: DatasetRole::Reviewer,
            },
            payloads,
            None,
            receipt,
        )
        .await
        .map(|(_, state)| state)
    }

    pub(super) async fn apply_workflow_annotation_unlocked(
        &self,
        state: &ImageState,
        task: &TaskDefinition,
        actor: &Actor,
        assignment_id: &AssignmentId,
        mut payloads: Vec<EventPayload>,
        save: ItemSave<'_>,
    ) -> StorageResult<ImageState> {
        let (complete, confirmation_id) = match save {
            ItemSave::Confirm(id) => (true, id),
            #[cfg(test)]
            ItemSave::Draft => (false, None),
        };
        let context = &state.workflow_assignments[assignment_id];
        let stored = state
            .assignments
            .iter()
            .find(|a| a.assignment_id == *assignment_id)
            .ok_or_else(|| StorageError::AssignmentConflict("item assignment is missing".into()))?;
        if stored.assigned_to != actor.user_id || stored.kind != AssignmentKind::Annotation {
            return Err(StorageError::Unauthorized(
                "item belongs to another worker".into(),
            ));
        }
        if complete
            && payloads.is_empty()
            && state.workflow_confirmations.contains_key(assignment_id)
        {
            return Ok(state.clone());
        }
        validate_definition(context, task)?;
        let now = labello_domain::now();
        let mut assignment = active_assignment_for_target(
            &state.assignments,
            assignment_id,
            &state.image_id,
            &task.task_id,
            &actor.user_id,
            &AssignmentKind::Annotation,
            now,
        )?
        .clone();
        if (!state.assignment_eligible(&task.task_id) && context.source_assignment_id.is_none())
            || !state.workflow_seen.contains_key(assignment_id)
        {
            return Err(StorageError::AssignmentConflict(
                "item is not displayed annotation work".into(),
            ));
        }
        let mut next = state.clone();
        for payload in &payloads {
            let annotation = match payload {
                EventPayload::AnnotationVersionCreated { annotation, .. } => annotation,
                EventPayload::AnnotationDeleted { annotation_id, .. } => {
                    next.current_annotation(annotation_id).ok_or_else(|| {
                        StorageError::InvalidAssignment("deleted annotation is missing".into())
                    })?
                }
                _ => {
                    return Err(StorageError::InvalidAssignment(
                        "item saves accept annotation mutations only".into(),
                    ));
                }
            };
            if !next.workflow_object_matches_annotation(&context.item, annotation) {
                return Err(StorageError::AssignmentConflict(
                    "mutation belongs to another queue item".into(),
                ));
            }
            next.preview_command_payload(&EventLogEntry::new(
                next.current_sequence + 1,
                state.image_id.clone(),
                actor.user_id.clone(),
                actor.role.clone(),
                now,
                payload.clone(),
            ))?;
        }
        let changed = !payloads.is_empty();
        if changed && task.manual_box_guide_migration.is_some() {
            self.append_migration_changes(
                task,
                &mut next,
                actor,
                &context.item,
                &mut payloads,
                now,
            )
            .await?;
        }
        if context.item != WorkflowItem::Overview
            && next
                .active_annotations()
                .filter(|a| {
                    a.task_id == task.task_id
                        && next.workflow_object_matches_annotation(&context.item, a)
                })
                .count()
                > 1
        {
            return Err(StorageError::AssignmentConflict(
                "an object item can produce only one annotation".into(),
            ));
        }
        if changed {
            payloads.extend(reopen_annotation_payload(state, &task.task_id, now));
        }
        if complete {
            let annotation = match context.item {
                WorkflowItem::Object { .. } => next
                    .active_annotations()
                    .find(|a| {
                        a.task_id == task.task_id
                            && next.workflow_object_matches_annotation(&context.item, a)
                    })
                    .map(|a| WorkflowAnnotation {
                        annotation_id: a.annotation_id.clone(),
                        version: a.version,
                    }),
                WorkflowItem::Overview => {
                    if !next.workflow_pending_objects(&task.task_id).is_empty() {
                        return Err(StorageError::AssignmentConflict(
                            "object work must finish before Overview".into(),
                        ));
                    }
                    if changed && task.manual_box_guide_migration.is_some() {
                        let target_set_hash = next.migration_target_sets[&task.task_id]
                            .target_set_hash
                            .clone();
                        let state_hash = next.current_migration_state_hash(&task.task_id)?;
                        payloads.push(EventPayload::MigrationFullImageConfirmed {
                            confirmation: labello_domain::MigrationConfirmation {
                                task_id: task.task_id.clone(),
                                confirmation_hash: labello_domain::migration_confirmation_hash(
                                    &target_set_hash,
                                    &state_hash,
                                )?,
                                target_set_hash,
                                state_hash,
                                actor_user_id: actor.user_id.clone(),
                                timestamp: now,
                            },
                        });
                    }
                    None
                }
            };
            if let Some(confirmed) = &annotation
                && let Some(draft) = state.workflow_object_draft(&task.task_id, &context.item)
                && next.current_annotation(&confirmed.annotation_id).is_some_and(|a| a.geometry != draft.geometry)
                && !payloads.iter().any(|p| matches!(p, EventPayload::AnnotationVersionCreated { annotation, .. } if annotation.annotation_id == confirmed.annotation_id))
            {
                return Err(StorageError::AssignmentConflict("finish or replace the saved partial object before confirming".into()));
            }
            payloads.push(workflow_payload(WorkflowEvent::ItemConfirmed {
                confirmation: WorkflowConfirmation {
                    assignment_id: assignment_id.clone(),
                    task_id: task.task_id.clone(),
                    annotation,
                    review: None,
                    reviewed_targets: vec![],
                },
            }));
            if context.item == WorkflowItem::Overview
                && (changed || state.assignment_eligible(&task.task_id))
            {
                let (status, outcome) = match task.review.workflow {
                    ReviewWorkflow::None => (
                        TaskStatus::Completed,
                        Some(TaskOutcome::AnnotationCompleted),
                    ),
                    ReviewWorkflow::Approval => (TaskStatus::Submitted, None),
                    ReviewWorkflow::LegacyIndependentAgreement => {
                        return Err(StorageError::InvalidAssignment(
                            "unsupported review workflow".into(),
                        ));
                    }
                };
                payloads.push(EventPayload::TaskStateChanged {
                    task_state: TaskState {
                        task_id: task.task_id.clone(),
                        status,
                        outcome,
                        assigned_to: None,
                        completed_by: Some(actor.user_id.clone()),
                        completed_at: Some(now),
                        updated_at: now,
                    },
                });
            }
        } else {
            renew_assignment(&mut assignment, now);
            payloads.push(EventPayload::AssignmentUpdated { assignment });
        }
        self.commit_payloads_unlocked(&state.image_id, actor, payloads, None, confirmation_id)
            .await
            .map(|(_, state)| state)
    }

    /// Claims one durable item. Dataset admission serializes the global review
    /// fallback check with other queue claims and submissions.
    #[cfg(test)]
    pub async fn claim_workflow_item(
        &self,
        user: &UserId,
        selection: &WorkflowSelection,
        excluded: &[WorkflowItemRef],
    ) -> StorageResult<Option<Assignment>> {
        self.claim_workflow_item_with_prefetch(user, selection, excluded, false)
            .await
    }

    #[cfg(test)]
    pub async fn claim_workflow_item_with_prefetch(
        &self,
        user: &UserId,
        selection: &WorkflowSelection,
        excluded: &[WorkflowItemRef],
        prefetch: bool,
    ) -> StorageResult<Option<Assignment>> {
        self.claim_workflow_item_for_workspace(user, selection, excluded, prefetch, None)
            .await
    }

    #[cfg(test)]
    pub async fn claim_workflow_item_for_workspace(
        &self,
        user: &UserId,
        selection: &WorkflowSelection,
        excluded: &[WorkflowItemRef],
        prefetch: bool,
        workspace: Option<&Workspace>,
    ) -> StorageResult<Option<Assignment>> {
        let outcome = self
            .claim_item(user, selection, excluded, prefetch, workspace, false, &[])
            .await?;
        Ok(match outcome {
            ItemClaim::Claimed(item) if workspace.is_none() || item.writable => {
                Some(item.assignment)
            }
            _ => None,
        })
    }

    pub async fn acquire_box_object(
        &self,
        user: &UserId,
        task_id: TaskId,
        prefetch: bool,
        excluded_ids: &[AssignmentId],
    ) -> StorageResult<ItemClaim> {
        let selection = WorkflowSelection {
            task_id,
            kind: AssignmentKind::Annotation,
            variant: WorkflowVariant::Objects,
        };
        self.claim_item(user, &selection, &[], prefetch, None, true, excluded_ids)
            .await
    }

    pub async fn acquire_workspace_item(
        &self,
        user: &UserId,
        selection: &WorkflowSelection,
        workspace: &Workspace,
        prefetch: bool,
        excluded_ids: &[AssignmentId],
    ) -> StorageResult<ItemClaim> {
        self.claim_item(
            user,
            selection,
            &[],
            prefetch,
            Some(workspace),
            false,
            excluded_ids,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn claim_item(
        &self,
        user: &UserId,
        selection: &WorkflowSelection,
        excluded: &[WorkflowItemRef],
        prefetch: bool,
        workspace: Option<&Workspace>,
        box_claim: bool,
        excluded_ids: &[AssignmentId],
    ) -> StorageResult<ItemClaim> {
        self.ensure_artifact_migration().await?;
        let _config = self.review_config_lock.read().await;
        let _admission = self.assignment_claim_lock.lock().await;
        let metadata = self.load_workflow_dataset().await?;
        require_role(
            &metadata.role_assignments,
            &metadata.dataset_id,
            user,
            role_for_kind(&selection.kind),
        )?;
        let task = metadata
            .task(&selection.task_id)
            .ok_or_else(|| StorageError::InvalidAssignment("workflow does not exist".into()))?;
        if let Some(w) = workspace {
            self.require_open_selection(selection, w).await?;
            self.prepare_review_history().await?;
        }
        if box_claim && task.annotation_type != labello_domain::AnnotationType::BoundingBox {
            return Err(StorageError::InvalidAssignment(
                "expected a bounding-box workflow".into(),
            ));
        }
        if !Self::task_supports_assignment(task, &selection.kind)? {
            return Ok(ItemClaim::Disabled);
        }
        let exception = selection.kind == AssignmentKind::Review
            && !self
                .has_independent_workflow_review(&metadata, user)
                .await?;
        let mut excluded = excluded.to_vec();
        let mut latest_workspace_visit = None;
        // Workspace, actor and selection are already bound by the lease. The
        // set of acknowledged assignments distinguishes successive prefetches.
        let prefetch_request = (prefetch && workspace.is_some()).then(|| {
            let ids: std::collections::BTreeSet<_> = excluded_ids.iter().collect();
            blake3::hash(&serde_json::to_vec(&ids).expect("serializable assignment IDs"))
                .to_hex()
                .to_string()
        });
        let mut retry = None;
        let mut reusable = Vec::new();
        let mut unseen = 0;
        let fingerprint = labello_domain::workflow_task_fingerprint(task);
        let mut ranked_images = Vec::with_capacity(metadata.images.len());
        let mut schedule = Schedule::new(
            &metadata,
            Some(user),
            labello_domain::now(),
            self.aging_turn(),
        );
        let displaced = |state: &ImageState, a: &Assignment| {
            selection.kind == AssignmentKind::Review
                && !state.workflow_held_review_allowed(&a.assignment_id, user, !exception)
        };
        // Displaced fallbacks can fill the queue, never the foreground slot.
        // A smaller queue can leave a surplus across several images.
        let mut displaced_slots = metadata.preload_queue_size;
        let mut owned_images = std::collections::BTreeSet::new();
        for image in metadata.images.keys() {
            let mut state = self
                .workflow_polling_state(image, metadata.bounding_box_visibility)
                .await?;
            let now = labello_domain::now();
            let mine = |state: &ImageState, a: &Assignment| {
                a.assigned_to == *user
                    && a.task_id == selection.task_id
                    && a.kind == selection.kind
                    && a.status == AssignmentStatus::Active
                    && !assignment_is_expired(a, now)
                    && state.workflow_assignments.contains_key(&a.assignment_id)
            };
            let in_pass = |state: &ImageState, a: &Assignment| {
                state.workflow_assignments[&a.assignment_id].item.variant() == selection.variant
            };
            let owned = |state: &ImageState, a: &Assignment| mine(state, a) && in_pass(state, a);
            // Retire stale and excess leases before counting reservations, even
            // on excluded images. Recheck the exact state under the image lock.
            let retirements = |state: &ImageState| {
                let mut slots = displaced_slots;
                let mut releases = Vec::new();
                for a in state.assignments.iter().filter(|a| mine(state, a)) {
                    if !replace_on_acquire(state, task, a, selection.variant, &fingerprint) {
                        if !in_pass(state, a)
                            || state.workflow_seen.contains_key(&a.assignment_id)
                            || !displaced(state, a)
                        {
                            continue;
                        }
                        if slots > 0 {
                            slots -= 1;
                            continue;
                        }
                    }
                    releases.push(release_item_payload(a, now));
                }
                releases
            };
            if !retirements(&state).is_empty() {
                let lock = self.image_lock(image);
                let _image = lock.lock().await;
                let exact = self.load_image_state(image).await?;
                let releases = retirements(&exact);
                state = if releases.is_empty() {
                    exact
                } else {
                    let actor = Actor {
                        user_id: user.clone(),
                        role: role_for_kind(&selection.kind),
                    };
                    self.append_payloads_with_state_unlocked(image, &actor, releases)
                        .await?
                        .1
                }
                .into();
            }
            let has_lease = state.assignments.iter().any(|a| owned(&state, a));
            let eligible = match selection.kind {
                AssignmentKind::Annotation => state.assignment_eligible(&task.task_id),
                AssignmentKind::Review => state.review_work_eligible(&task.task_id),
                AssignmentKind::LegacyAdjudication => false,
            };
            if let Some(work) = schedule.observe(self, &state).await?
                && (has_lease || eligible)
            {
                let item = work.item(&state, task, &selection.kind)?;
                ranked_images.push((work, item, image));
            }
            for assignment in &state.assignments {
                if let Some(tab) = workspace
                    && workspace::scoped(&assignment.assignment_id)
                    && assignment.assigned_to == *user
                    && assignment.task_id == selection.task_id
                    && assignment.kind == selection.kind
                    && let Some(context) = state.workflow_assignments.get(&assignment.assignment_id)
                    && context.item.variant() == selection.variant
                    && state.workflow_seen.contains_key(&assignment.assignment_id)
                    && latest_workspace_visit
                        .as_ref()
                        .is_none_or(|(time, _, _, _)| assignment.updated_at > *time)
                    && self
                        .binding(image, &assignment.assignment_id)
                        .await?
                        .is_some_and(|binding| binding.owner == tab.0)
                {
                    latest_workspace_visit = Some((
                        assignment.updated_at,
                        assignment.status.clone(),
                        assignment.assignment_id.clone(),
                        WorkflowItemRef {
                            image_id: image.clone(),
                            item: context.item.clone(),
                        },
                    ));
                }
                if excluded_ids.contains(&assignment.assignment_id)
                    && assignment.assigned_to == *user
                    && assignment.task_id == selection.task_id
                    && assignment.kind == selection.kind
                    && let Some(context) = state.workflow_assignments.get(&assignment.assignment_id)
                {
                    excluded.push(WorkflowItemRef {
                        image_id: image.clone(),
                        item: context.item.clone(),
                    });
                }
                if !owned(&state, assignment) {
                    continue;
                }
                // Independent work can displace a fallback without releasing its lease.
                // Such an unseen reservation still occupies a slot but cannot be reused.
                let unacknowledged = !state.workflow_seen.contains_key(&assignment.assignment_id);
                unseen += usize::from(unacknowledged);
                if displaced(&state, assignment) {
                    displaced_slots -= usize::from(unacknowledged);
                    continue;
                }
                owned_images.insert(image.clone());
                if unacknowledged
                    && let (Some(w), Some(request)) = (workspace, &prefetch_request)
                    && let Some(binding) = self.binding(image, &assignment.assignment_id).await?
                    && binding.owner == w.0
                {
                    let item = WorkflowItemRef {
                        image_id: image.clone(),
                        item: state.workflow_assignments[&assignment.assignment_id]
                            .item
                            .clone(),
                    };
                    if binding.matches_request(request) {
                        retry = Some(item.clone());
                    }
                    reusable.push(item);
                }
            }
        }
        // A combined confirmation may have displayed a later reservation or
        // a new Overview before its response was lost. Resume that visit first.
        let mut displayed_review = None;
        if !prefetch && let Some((_, AssignmentStatus::Active, id, item)) = &latest_workspace_visit
        {
            retry = Some(item.clone());
            if selection.kind == AssignmentKind::Review && !excluded.contains(item) {
                displayed_review = Some(id.clone());
            }
        }
        if let Some((_, AssignmentStatus::Cancelled, id, item)) = latest_workspace_visit
            && self.load_events(&item.image_id).await?.iter().rev().any(|e| e.event_id.as_str().ends_with("_skip") && matches!(&e.payload, EventPayload::AssignmentUpdated { assignment } if assignment.assignment_id == id))
        {
            excluded.push(item);
        }
        // An evicted request may still have an unseen lease. Prefer eligible work
        // already held by this tab before allocating another reservation.
        let retry = retry
            .filter(|r| !excluded.contains(r))
            .or_else(|| reusable.into_iter().find(|r| !excluded.contains(r)))
            .map(|r| (r.image_id, r.item));
        ranked_images.sort_unstable_by_key(|&(work, item, image)| {
            (schedule.priority(image, work, item, &selection.kind), image)
        });
        let reservation_available = unseen < metadata.preload_queue_size + usize::from(!prefetch);
        let restricted_images = if selection.variant == WorkflowVariant::Objects {
            if let Some(limit) = metadata.workflow_queue.max_pending_overviews {
                let in_flight = self
                    .workflow_images_awaiting_overview(&metadata, task, selection, None)
                    .await?;
                (in_flight.len() >= limit).then_some(in_flight)
            } else {
                None
            }
        } else {
            None
        };
        // Exclusion is a scheduling preference: only reuse a skipped item once
        // all alternatives in this queue have been considered.
        let mut outcome = if reservation_available {
            ItemClaim::Empty
        } else {
            ItemClaim::ReservationLimit
        };
        for allow_excluded in [false, true] {
            if allow_excluded && prefetch {
                break;
            }
            let retry_image = retry.as_ref().map(|(image, _)| image);
            // A held item can resume ahead of new work. Holding a different object
            // on the same image gives no priority to a fresh reservation.
            let resumes = retry_image
                .into_iter()
                .chain(
                    owned_images
                        .iter()
                        .filter(|image| Some(*image) != retry_image),
                )
                .map(|image| (true, image));
            let ordered = ranked_images.iter().map(|(_, _, image)| (false, *image));
            for (resume_only, image_id) in resumes.chain(ordered) {
                // At capacity only existing leases can be returned. Avoid preparing
                // or reloading unrelated images while holding dataset admission.
                if !reservation_available && !owned_images.contains(image_id) {
                    continue;
                }
                let outside_overview_limit = restricted_images
                    .as_ref()
                    .is_some_and(|images| !images.contains(image_id));
                if outside_overview_limit && !box_claim && workspace.is_none() {
                    continue;
                }
                // Use invalidated projections to skip unrelated histories. Admission
                // serializes claims; the selected image is still reloaded and validated
                // under its lock before any preparation or lease is published.
                let projected = self
                    .workflow_polling_state(image_id, metadata.bounding_box_visibility)
                    .await?;
                let mut prepared;
                let projected = if selection.kind == AssignmentKind::Annotation
                    && projected.assignment_eligible(&task.task_id)
                    && !projected.workflow_preparations.contains_key(&task.task_id)
                {
                    if labello_domain::workflow_prelabel_config(&metadata, task).is_some() {
                        if matches!(outcome, ItemClaim::Empty) {
                            outcome = ItemClaim::RetryLater;
                        }
                        continue;
                    }
                    prepared = projected.as_ref().clone();
                    prepared
                        .workflow_preparations
                        .insert(task.task_id.clone(), initial_preparation(&projected, task));
                    &prepared
                } else {
                    projected.as_ref()
                };
                if workspace.is_some()
                    && selection.kind == AssignmentKind::Review
                    && projected.assignments.iter().any(|a| {
                        a.kind == AssignmentKind::Review
                            && a.task_id == selection.task_id
                            && a.status == AssignmentStatus::Active
                            && !assignment_is_expired(a, labello_domain::now())
                            && !projected
                                .workflow_assignments
                                .contains_key(&a.assignment_id)
                    })
                {
                    outcome = ItemClaim::LegacyPassRequiresMigration;
                    continue;
                }
                // Only the held-lease pass may resume a displayed Overview with
                // a pending guide revisit. The later fresh-claim pass must wait.
                let resume_for = (resume_only && workspace.is_some()).then_some(user);
                let for_claim = |state: &ImageState| {
                    // A lost decision reply can leave an approved visit displayed.
                    // It is no longer pending. Only this tab's exact held lease
                    // can resume it, without opening work or using another slot.
                    if resume_only
                        && Some(image_id) == retry_image
                        && let Some(id) = &displayed_review
                        && let Some(visit) = state.workflow_assignments.get(id)
                        && visit.source_assignment_id.is_some()
                        && review_task_current(state, &task.task_id, visit)
                        && validate_review_target(state, task, visit).is_ok()
                        && state.workflow_held_review_allowed(id, user, !exception)
                    {
                        return Ok(vec![visit.clone()]);
                    }
                    candidates(state, task, selection, resume_for)
                };
                let candidates_here = for_claim(projected)?;
                if outside_overview_limit
                    && !candidates_here
                        .iter()
                        .any(|c| c.source_assignment_id.is_some())
                {
                    if !candidates_here.is_empty() {
                        outcome = ItemClaim::OverviewLimit;
                    }
                    continue;
                }
                if matches!(outcome, ItemClaim::Empty | ItemClaim::RetryLater)
                    && projected.assignment_eligible(&task.task_id)
                    && let Some(preparation) = projected.workflow_preparations.get(&task.task_id)
                {
                    use labello_domain::WorkflowPreparationStatus;
                    match preparation.status {
                        WorkflowPreparationStatus::Pending => outcome = ItemClaim::RetryLater,
                        WorkflowPreparationStatus::Failed => outcome = ItemClaim::PreparationFailed,
                        WorkflowPreparationStatus::Ready => {}
                    }
                }
                let now = labello_domain::now();
                if !candidates_here.iter().any(|context| {
                    if excluded.contains(&WorkflowItemRef {
                        image_id: image_id.clone(),
                        item: context.item.clone(),
                    }) != allow_excluded
                    {
                        return false;
                    }
                    let available = (!resume_only
                        && reservation_available
                        && claimable(projected, selection, context, now))
                        || projected.assignments.iter().any(|a| {
                            a.task_id == task.task_id
                                && a.kind == selection.kind
                                && a.assigned_to == *user
                                && a.status == AssignmentStatus::Active
                                && !assignment_is_expired(a, now)
                                && projected
                                    .workflow_assignments
                                    .get(&a.assignment_id)
                                    .is_some_and(|held| held.item == context.item)
                        });
                    if !resume_only && !available && matches!(outcome, ItemClaim::Empty) {
                        outcome = ItemClaim::RetryLater;
                    }
                    available
                }) {
                    continue;
                }
                let lock = self.image_lock(image_id);
                let _image = lock.lock().await;
                let mut state = self.load_image_state(image_id).await?;
                let actor = Actor {
                    user_id: user.clone(),
                    role: role_for_kind(&selection.kind),
                };
                if selection.kind == AssignmentKind::Annotation
                    && state.assignment_eligible(&task.task_id)
                    && !state.workflow_preparations.contains_key(&task.task_id)
                {
                    // Configured model work is prepared by the managed generator.
                    if labello_domain::workflow_prelabel_config(&metadata, task).is_some() {
                        if matches!(outcome, ItemClaim::Empty) {
                            outcome = ItemClaim::RetryLater;
                        }
                        continue;
                    }
                    let preparation = initial_preparation(&state, task);
                    (_, state) = self
                        .append_payloads_with_state_unlocked(
                            image_id,
                            &actor,
                            vec![workflow_payload(WorkflowEvent::Prepared {
                                task_id: task.task_id.clone(),
                                preparation,
                            })],
                        )
                        .await?;
                }
                if selection.kind == AssignmentKind::Annotation
                    && state.workflow_preparation_needs_refresh(
                        &task.task_id,
                        labello_domain::workflow_prelabel_digest(&metadata, task).as_deref(),
                    )
                {
                    if matches!(outcome, ItemClaim::Empty) {
                        outcome = ItemClaim::RetryLater;
                    }
                    continue;
                }
                let now = labello_domain::now();
                let mut available = for_claim(&state)?;
                if let Some((image, item)) = &retry
                    && image == image_id
                {
                    available.sort_by_key(|context| &context.item != item);
                }
                for mut context in available {
                    if excluded.contains(&WorkflowItemRef {
                        image_id: image_id.clone(),
                        item: context.item.clone(),
                    }) != allow_excluded
                    {
                        continue;
                    }
                    let displayed_only = selection.kind == AssignmentKind::Annotation
                        && context.item == WorkflowItem::Overview
                        && !state.workflow_pending_objects(&task.task_id).is_empty();
                    let existing = held_item(
                        &state,
                        selection,
                        &context.item,
                        user,
                        &fingerprint,
                        displayed_only,
                        now,
                    );
                    let (item, binding, newly_bound) = if let Some(existing) = existing {
                        if context.source_assignment_id.is_some()
                            && Some(&existing.assignment_id) != displayed_review.as_ref()
                        {
                            continue;
                        }
                        if selection.kind == AssignmentKind::Review
                            && !resumable_review(&state, existing, &context, !exception)
                        {
                            continue;
                        }
                        let mut item = claimed_item(&state, existing.clone());
                        let binding = if let Some(workspace) = workspace {
                            let binding = self.binding(image_id, &existing.assignment_id).await?;
                            item.generation = binding.as_ref().map_or(0, |b| b.generation);
                            item.writable =
                                binding.as_ref().is_some_and(|b| b.owner == workspace.0);
                            if prefetch && !item.writable {
                                outcome = ItemClaim::RetryLater;
                                continue;
                            }
                            binding
                        } else if workspace::scoped(&existing.assignment_id) {
                            outcome = ItemClaim::RetryLater;
                            continue;
                        } else {
                            None
                        };
                        if workspace.is_some() {
                            self.project_workspace(&metadata, &state, &mut item, !exception)
                                .await?;
                        }
                        (item, binding, false)
                    } else {
                        if resume_only || !claimable(&state, selection, &context, now) {
                            continue;
                        }
                        if !reservation_available {
                            continue;
                        }
                        if let Some(target) = &context.review_target {
                            let independent =
                                state.workflow_independent_reviewer(&context.item, target, user);
                            if !independent && !exception {
                                continue;
                            }
                            context.review_exception = !independent;
                        }
                        let (assignment, payloads) = opening_payloads(
                            user,
                            image_id,
                            selection,
                            context,
                            workspace.is_some(),
                            now,
                        );
                        let (_, state) = self
                            .append_payloads_with_state_unlocked(image_id, &actor, payloads)
                            .await?;
                        self.scheduled_claims
                            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let mut item = claimed_item(&state, assignment);
                        let binding = workspace.map(|w| workspace::Binding::new(w, 1));
                        if binding.is_some() {
                            item.writable = true;
                            item.generation = 1;
                        }
                        if workspace.is_some() {
                            self.project_workspace(&metadata, &state, &mut item, !exception)
                                .await?;
                        }
                        (item, binding, true)
                    };
                    if let Some(mut binding) = binding {
                        let recorded =
                            prefetch_request.is_some_and(|request| binding.record_request(request));
                        if newly_bound || recorded {
                            self.save_binding(image_id, &item.assignment.assignment_id, &binding)
                                .await?;
                        }
                    }
                    return Ok(ItemClaim::Claimed(Box::new(item)));
                }
            }
        }
        Ok(outcome)
    }

    pub(in crate::assignment) async fn has_independent_workflow_review(
        &self,
        metadata: &DatasetMetadata,
        user: &UserId,
    ) -> StorageResult<bool> {
        let mut eligible = std::collections::BTreeSet::new();
        let mut limits = std::collections::BTreeMap::new();
        for task in &metadata.tasks {
            if !Self::task_supports_assignment(task, &AssignmentKind::Review)? {
                continue;
            }
            eligible.insert(task.task_id.clone());
            if let Some(limit) = metadata.workflow_queue.max_pending_overviews {
                let selection = WorkflowSelection {
                    task_id: task.task_id.clone(),
                    kind: AssignmentKind::Review,
                    variant: WorkflowVariant::Objects,
                };
                let images = self
                    .workflow_images_awaiting_overview(metadata, task, &selection, Some(user))
                    .await?;
                if images.len() >= limit {
                    limits.insert(task.task_id.clone(), images);
                }
            }
        }
        for image_id in metadata.images.keys() {
            let state = self
                .workflow_polling_state(image_id, metadata.bounding_box_visibility)
                .await?;
            for task in metadata
                .tasks
                .iter()
                .filter(|t| eligible.contains(&t.task_id))
            {
                for variant in [WorkflowVariant::Objects, WorkflowVariant::Overview] {
                    if variant == WorkflowVariant::Objects
                        && limits
                            .get(&task.task_id)
                            .is_some_and(|images| !images.contains(image_id))
                    {
                        continue;
                    }
                    let selection = WorkflowSelection {
                        task_id: task.task_id.clone(),
                        kind: AssignmentKind::Review,
                        variant,
                    };
                    for context in candidates(&state, task, &selection, None)? {
                        if candidate_access(
                            &state,
                            task,
                            &selection,
                            &context,
                            Some(user),
                            true,
                            labello_domain::now(),
                        ) == CandidateAccess::Available
                        {
                            return Ok(true);
                        }
                    }
                }
            }
        }
        Ok(false)
    }

    async fn workflow_images_awaiting_overview(
        &self,
        metadata: &DatasetMetadata,
        task: &TaskDefinition,
        selection: &WorkflowSelection,
        acquiring: Option<&UserId>,
    ) -> StorageResult<std::collections::BTreeSet<ImageId>> {
        let mut images = std::collections::BTreeSet::new();
        for image in metadata.images.keys() {
            let state = self
                .workflow_polling_state(image, metadata.bounding_box_visibility)
                .await?;
            if Self::awaiting_overview(&state, task, selection, acquiring, labello_domain::now())? {
                images.insert(image.clone());
            }
        }
        Ok(images)
    }

    fn awaiting_overview(
        state: &ImageState,
        task: &TaskDefinition,
        selection: &WorkflowSelection,
        acquiring: Option<&UserId>,
        sampled_at: labello_domain::Timestamp,
    ) -> StorageResult<bool> {
        let eligible = if selection.kind == AssignmentKind::Annotation {
            state.assignment_eligible(&task.task_id)
        } else {
            state.review_work_eligible(&task.task_id)
        };
        if !eligible {
            return Ok(false);
        }
        let has_objects = if selection.kind == AssignmentKind::Annotation {
            state
                .workflow_preparations
                .get(&task.task_id)
                .is_some_and(|p| !p.objects.is_empty())
        } else {
            !state.review_object_targets(task)?.is_empty()
        };
        Ok(has_objects
            && object_allocation_until(state, task, &selection.kind, acquiring) > sampled_at)
    }

    /// Called when an item is displayed, never for claim/prefetch alone.
    #[cfg(test)]
    pub async fn display_workflow_item(
        &self,
        user: &UserId,
        context: AssignmentContext<'_>,
    ) -> StorageResult<ImageState> {
        self.refresh_workflow_item(user, context, true).await
    }

    #[cfg(test)]
    pub(in crate::assignment) async fn refresh_workflow_item(
        &self,
        user: &UserId,
        context: AssignmentContext<'_>,
        mark_seen: bool,
    ) -> StorageResult<ImageState> {
        self.refresh_item(user, context, mark_seen, false, None)
            .await
            .map(|(state, _)| state)
    }

    pub async fn display_box_object(
        &self,
        user: &UserId,
        context: AssignmentContext<'_>,
    ) -> StorageResult<ClaimedItem> {
        let assignment_id = context.assignment_id.clone();
        let (state, _) = self.refresh_item(user, context, true, true, None).await?;
        let assignment = state
            .assignments
            .iter()
            .find(|a| a.assignment_id == assignment_id)
            .expect("refreshed assignment");
        Ok(claimed_item(&state, assignment.clone()))
    }

    async fn refresh_item(
        &self,
        user: &UserId,
        context: AssignmentContext<'_>,
        mark_seen: bool,
        box_only: bool,
        workspace: Option<&WorkspaceLease<'_>>,
    ) -> StorageResult<(ImageState, Option<ClaimedItem>)> {
        self.ensure_artifact_migration().await?;
        let _config = self.review_config_lock.read().await;
        let _admission = self.assignment_claim_lock.lock().await;
        let metadata = self.load_workflow_dataset().await?;
        self.refresh_item_locked(
            &metadata, user, context, mark_seen, box_only, workspace, None,
        )
        .await
    }

    /// The caller holds configuration and claim admission. A confirmation can
    /// display an existing reservation without reloading the dataset index.
    #[allow(clippy::too_many_arguments)]
    async fn refresh_item_locked(
        &self,
        metadata: &DatasetMetadata,
        user: &UserId,
        context: AssignmentContext<'_>,
        mark_seen: bool,
        box_only: bool,
        workspace: Option<&WorkspaceLease<'_>>,
        reserved: Option<WorkflowVariant>,
    ) -> StorageResult<(ImageState, Option<ClaimedItem>)> {
        let role = role_for_kind(&context.kind);
        require_role(
            &metadata.role_assignments,
            &metadata.dataset_id,
            user,
            role.clone(),
        )?;
        ensure_assignment_target_exists(metadata, context.image_id, context.task_id)?;
        let task = metadata.task(context.task_id).expect("validated task");
        let independent_available = context.kind == AssignmentKind::Review
            && self.has_independent_workflow_review(metadata, user).await?;
        let lock = self.image_lock(context.image_id);
        let _image = lock.lock().await;
        let state = self.load_image_state(context.image_id).await?;
        if let Some(workspace) = workspace {
            self.clear_expired_requests(&state).await?;
            self.verify_binding(&context, workspace).await?;
        } else {
            workspace::require_legacy(context.assignment_id)?;
        }
        let mut renewed = active_assignment_for_target(
            &state.assignments,
            context.assignment_id,
            context.image_id,
            context.task_id,
            user,
            &context.kind,
            labello_domain::now(),
        )?
        .clone();
        let captured = state
            .workflow_assignments
            .get(context.assignment_id)
            .ok_or_else(|| StorageError::AssignmentConflict("missing item context".into()))?;
        if let Some(variant) = reserved
            && (captured.item.variant() != variant
                || captured.source_assignment_id.is_some()
                || state.workflow_seen.contains_key(context.assignment_id))
        {
            return Err(StorageError::AssignmentConflict(
                "not a pending reservation for this pass".into(),
            ));
        }
        if box_only {
            require_box_object(task, &state, context.assignment_id)?;
        }
        validate_definition(captured, task)?;
        if !Self::task_supports_assignment(task, &context.kind)? {
            return Err(StorageError::AssignmentConflict(
                "workflow is no longer enabled".into(),
            ));
        }
        if context.kind == AssignmentKind::Annotation {
            if !state.assignment_eligible(context.task_id)
                && captured.source_assignment_id.is_none()
            {
                return Err(StorageError::AssignmentConflict(
                    "annotation is no longer queued".into(),
                ));
            }
            let preparation = state
                .workflow_preparations
                .get(context.task_id)
                .ok_or_else(|| {
                    StorageError::AssignmentConflict("workflow is not prepared".into())
                })?;
            let valid = match &captured.item {
                WorkflowItem::Object { object } => preparation.objects.contains(object),
                WorkflowItem::Overview => {
                    let pending = state.workflow_pending_objects(context.task_id);
                    let revisiting = state.workflow_seen.contains_key(context.assignment_id)
                        && pending_revisit(&state, context.task_id, &pending);
                    preparation.status != labello_domain::WorkflowPreparationStatus::Pending
                        && (pending.is_empty() || revisiting)
                }
            };
            if !valid
                || (!state.workflow_seen.contains_key(context.assignment_id)
                    && state.workflow_preparation_needs_refresh(
                        context.task_id,
                        labello_domain::workflow_prelabel_digest(metadata, task).as_deref(),
                    ))
            {
                return Err(StorageError::AssignmentConflict(
                    "workflow preparation changed before display".into(),
                ));
            }
            if let WorkflowItem::Object {
                object: WorkflowObject::Prelabel { suggestion_id },
            } = &captured.item
                && !state.workflow_item_seen(context.task_id, &captured.item)
            {
                let proof = preparation
                    .prelabels
                    .iter()
                    .find(|hint| &hint.suggestion_id == suggestion_id)
                    .and_then(|hint| hint.evidence.as_deref())
                    .ok_or_else(|| {
                        StorageError::AssignmentConflict("prediction evidence missing".into())
                    })?;
                self.check_prediction_display(
                    &metadata.dataset_id,
                    context.task_id,
                    &proof.provenance,
                )
                .await?;
            }
        } else {
            if !review_task_current(&state, context.task_id, captured) {
                return Err(StorageError::AssignmentConflict(
                    "review item changed before display".into(),
                ));
            }
            validate_review_target(&state, task, captured)?;
        }
        if captured.review_target.is_some()
            && !state.workflow_held_review_allowed(
                context.assignment_id,
                user,
                independent_available,
            )
        {
            return Err(StorageError::AssignmentConflict(
                "independent review work is available".into(),
            ));
        }
        let selection = WorkflowSelection {
            task_id: context.task_id.clone(),
            kind: context.kind.clone(),
            variant: captured.item.variant(),
        };
        let mut payloads = Vec::new();
        if mark_seen && !state.workflow_seen.contains_key(context.assignment_id) {
            payloads.push(workflow_payload(WorkflowEvent::ItemSeen {
                task_id: context.task_id.clone(),
                assignment_id: context.assignment_id.clone(),
            }));
        }
        renew_assignment(&mut renewed, labello_domain::now());
        payloads.push(EventPayload::AssignmentUpdated {
            assignment: renewed,
        });
        let state = self
            .append_payloads_with_state_unlocked(
                context.image_id,
                &Actor {
                    user_id: user.clone(),
                    role,
                },
                payloads,
            )
            .await?
            .1;
        drop(_image);
        if !mark_seen {
            return Ok((state, None));
        }
        self.finish_display(
            metadata,
            &selection,
            context.assignment_id,
            state,
            workspace,
            box_only,
            independent_available,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn finish_display(
        &self,
        metadata: &DatasetMetadata,
        selection: &WorkflowSelection,
        assignment_id: &AssignmentId,
        state: ImageState,
        workspace: Option<&WorkspaceLease<'_>>,
        box_only: bool,
        independent_available: bool,
    ) -> StorageResult<(ImageState, Option<ClaimedItem>)> {
        let assignment = state
            .assignments
            .iter()
            .find(|a| &a.assignment_id == assignment_id)
            .expect("displayed assignment");
        let user = &assignment.assigned_to;
        let display_focus = workspace.map(|_| self.display_focuses.display(assignment));
        self.prepare_review_history().await?;
        let mut keep = self
            .review_history_cache
            .workflow_history(user, selection, metadata.workflow_queue.history_depth)?
            .into_iter()
            .map(|entry| entry.assignment_id)
            .collect::<Vec<_>>();
        keep.push(
            state.workflow_assignments[assignment_id]
                .source_assignment_id
                .as_ref()
                .unwrap_or(assignment_id)
                .clone(),
        );
        self.release_workflow_reservations(
            metadata,
            user,
            selection,
            &keep,
            false,
            workspace.map(|lease| lease.workspace),
            None,
        )
        .await?;
        if box_only || workspace.is_some() {
            // History cleanup can release an older lease on this same image.
            let state = self.load_image_state(&state.image_id).await?;
            let assignment = state
                .assignments
                .iter()
                .find(|a| &a.assignment_id == assignment_id)
                .expect("displayed assignment");
            let projected = if let Some(lease) = workspace {
                let mut item = claimed_item(&state, assignment.clone());
                item.display_focus = display_focus;
                item.generation = lease.generation;
                item.writable = true;
                self.project_workspace(metadata, &state, &mut item, independent_available)
                    .await?;
                Some(item)
            } else {
                None
            };
            return Ok((state, projected));
        }
        Ok((state, None))
    }
}

fn requires_suggestion_decision(state: &ImageState, task: &TaskId, item: &WorkflowItem) -> bool {
    matches!(item, WorkflowItem::Object { object: object @ WorkflowObject::Prelabel { .. } }
        if !state.workflow_annotation_confirmed(task, object)
        && !state.active_annotations().any(|a| &a.task_id == task && state.workflow_object_matches_annotation(item, a)))
}

fn require_box_object(
    task: &TaskDefinition,
    state: &ImageState,
    assignment: &AssignmentId,
) -> StorageResult<()> {
    if task.annotation_type != labello_domain::AnnotationType::BoundingBox
        || !state
            .workflow_assignments
            .get(assignment)
            .is_some_and(|context| matches!(context.item, WorkflowItem::Object { .. }))
    {
        return Err(StorageError::InvalidAssignment(
            "expected bounding-box object work".into(),
        ));
    }
    Ok(())
}

fn claimed_item(state: &ImageState, assignment: Assignment) -> ClaimedItem {
    ClaimedItem {
        display_focus: None,
        editor: None,
        generation: 0,
        writable: false,
        revision: box_revision(state, &assignment.assignment_id),
        item: state.workflow_assignments[&assignment.assignment_id]
            .item
            .clone(),
        assignment,
    }
}

fn box_revision(state: &ImageState, assignment: &AssignmentId) -> String {
    let fingerprint = &state.workflow_assignments[assignment].task_fingerprint;
    blake3::hash(
        &serde_json::to_vec(&(
            assignment,
            fingerprint,
            state.current_sequence,
            state.bounding_box_visibility,
        ))
        .expect("serializable revision inputs"),
    )
    .to_hex()
    .to_string()
}

impl DatasetRepository {
    pub async fn confirm_box_object(
        &self,
        user: &UserId,
        context: AssignmentContext<'_>,
        revision: &str,
        operation_id: &str,
        workspace: Option<&WorkspaceLease<'_>>,
    ) -> StorageResult<labello_domain::EventId> {
        self.ensure_artifact_migration().await?;
        let _config = self.review_config_lock.read().await;
        let _admission = self.assignment_claim_lock.lock().await;
        let metadata = self.load_workflow_dataset().await?;
        require_role(
            &metadata.role_assignments,
            &metadata.dataset_id,
            user,
            DatasetRole::Annotator,
        )?;
        ensure_assignment_target_exists(&metadata, context.image_id, context.task_id)?;
        let task = metadata.task(context.task_id).expect("validated task");
        if workspace.is_some() {
            self.prepare_review_history().await?;
        }
        let lock = self.image_lock(context.image_id);
        let _guard = lock.lock().await;
        let state = self.load_image_state(context.image_id).await?;
        let assignment = state
            .assignments
            .iter()
            .find(|a| {
                &a.assignment_id == context.assignment_id
                    && &a.assigned_to == user
                    && &a.task_id == context.task_id
                    && a.kind == AssignmentKind::Annotation
            })
            .ok_or_else(|| {
                StorageError::Unauthorized("assignment is not owned by this annotator".into())
            })?;
        if let Some(lease) = workspace {
            self.clear_expired_requests(&state).await?;
            if assignment.status != AssignmentStatus::Active
                && assignment.updated_at + DEFAULT_ASSIGNMENT_LEASE_DURATION
                    <= labello_domain::now()
            {
                return Err(StorageError::AssignmentConflict(
                    "confirmation retry window expired".into(),
                ));
            }
            self.verify_binding(&context, lease).await?;
        } else {
            workspace::require_legacy(context.assignment_id)?;
        }
        require_box_object(task, &state, &assignment.assignment_id)?;
        let identity = serde_json::to_vec(&(
            "confirmBoxObject",
            &metadata.dataset_id,
            user,
            &assignment.assignment_id,
            context.image_id,
            context.task_id,
            operation_id,
            revision,
        ))
        .expect("string tuple is serializable");
        let event_id =
            labello_domain::EventId::new(format!("evt_{}", blake3::hash(&identity).to_hex()));
        if state
            .workflow_confirmations
            .contains_key(context.assignment_id)
        {
            if self
                .load_events(context.image_id)
                .await?
                .iter()
                .any(|event| event.event_id == event_id)
            {
                return Ok(event_id);
            }
            return Err(StorageError::AssignmentConflict(
                "item already confirmed".into(),
            ));
        }
        let expected = if let Some(lease) = workspace {
            self.workspace_revision(&metadata, &state, assignment, lease.generation)?
        } else {
            box_revision(&state, context.assignment_id)
        };
        if !task.enabled || expected != revision {
            return Err(StorageError::AssignmentConflict(
                "work item revision changed".into(),
            ));
        }
        if requires_suggestion_decision(
            &state,
            context.task_id,
            &state.workflow_assignments[context.assignment_id].item,
        ) {
            return Err(StorageError::InvalidAssignment(
                "confirm acceptance or deletion of the displayed suggestion".into(),
            ));
        }
        let actor = Actor {
            user_id: user.clone(),
            role: DatasetRole::Annotator,
        };
        self.apply_workflow_annotation_unlocked(
            &state,
            task,
            &actor,
            context.assignment_id,
            vec![],
            ItemSave::Confirm(Some(&event_id)),
        )
        .await?;
        Ok(event_id)
    }
}

/// Check the first reachable queue of each migrated pass through the candidate
/// selection used by acquisition. Overview becomes reachable after Objects.
pub(crate) fn verify_cutover_queue(
    state: &ImageState,
    config: &labello_domain::DatasetConfig,
) -> StorageResult<()> {
    let Some(work) = &state.cutover_work else {
        return Ok(());
    };
    let invalid = || StorageError::AssignmentConflict("migrated work is not claimable".into());
    let queues = work
        .reviews
        .iter()
        .filter(|(_, work)| !work.targets.is_empty())
        .map(|(id, _)| (id, AssignmentKind::Review))
        .chain(work.migration_passes.iter().map(|(id, pass)| {
            // A legacy lease can outlive submission. With every visit
            // resolved and confirmation intact, Review owns the next item.
            let submitted = pass.unvisited.is_empty()
                && state.migration_confirmations.contains_key(id)
                && state
                    .task_states
                    .get(id)
                    .is_some_and(|task| task.status == TaskStatus::Submitted);
            (
                id,
                if submitted {
                    AssignmentKind::Review
                } else {
                    AssignmentKind::Annotation
                },
            )
        }));
    for (task_id, kind) in queues {
        let task = config
            .tasks
            .iter()
            .find(|t| t.task_id == *task_id)
            .ok_or_else(invalid)?;
        let role = role_for_kind(&kind);
        if !config
            .role_assignments
            .iter()
            .any(|a| a.dataset_id == config.dataset_id && a.has_role(&role))
        {
            return Err(invalid());
        }
        let mut selection = WorkflowSelection {
            task_id: task_id.clone(),
            kind,
            variant: WorkflowVariant::Objects,
        };
        let mut available = candidates(state, task, &selection, None)?;
        if available.is_empty() {
            selection.variant = WorkflowVariant::Overview;
            available = candidates(state, task, &selection, None)?;
        }
        if available.is_empty()
            || !available
                .iter()
                .all(|context| claimable(state, &selection, context, labello_domain::now()))
        {
            return Err(invalid());
        }
        if let Some(expected) = work.reviews.get(task_id) {
            let object_targets = expected
                .targets
                .iter()
                .filter(|target| {
                    WorkflowItem::from_review_target(target).variant() == WorkflowVariant::Objects
                })
                .count();
            if selection.variant == WorkflowVariant::Objects && available.len() != object_targets {
                return Err(invalid());
            }
        }
    }
    Ok(())
}

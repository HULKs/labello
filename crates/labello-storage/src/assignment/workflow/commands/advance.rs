use super::*;

impl DatasetRepository {
    // Admission and configuration are still held, and the decision has committed.
    // The suggested lease stays reserved unless it is the one actually displayed.
    pub(super) async fn terminal_overview(
        &self,
        metadata: &DatasetMetadata,
        user: &UserId,
        selection: &WorkflowSelection,
        source: &ImageId,
        suggested: &AssignmentContext<'_>,
        lease: &WorkspaceLease<'_>,
    ) -> StorageResult<Option<ClaimedItem>> {
        // Keep the prepared head. Only the normal oldest-first selection may
        // consume the next fresh lease on this turn.
        if self.aging_turn() {
            return Ok(None);
        }
        let task = metadata.task(&selection.task_id).expect("validated task");
        if selection.kind == AssignmentKind::Annotation
            && task.review.workflow != ReviewWorkflow::None
            || !Self::task_supports_assignment(task, &selection.kind)?
        {
            return Ok(None);
        }
        ensure_assignment_target_exists(metadata, suggested.image_id, suggested.task_id)?;
        let head = self
            .workflow_polling_state(suggested.image_id, metadata.bounding_box_visibility)
            .await?;
        if self
            .scheduling_distance(metadata, &head, Some(&task.task_id))
            .await?
            == (false, 1)
            || head
                .pending_workflow_edits(&task.task_id, &WorkflowItem::Overview, &selection.kind)
                .is_some()
        {
            return Ok(None);
        }
        let fingerprint = labello_domain::workflow_task_fingerprint(task);
        if self
            .overview_reservation(&head, user, selection, &fingerprint, lease.workspace)
            .await?
            != Some((suggested.assignment_id, lease.generation))
        {
            return Ok(None);
        }

        // Skip histories that cannot possibly finish. The scheduling distance
        // checks export evidence for the remaining candidates.
        let peers = metadata
            .tasks
            .iter()
            .filter(|t| t.enabled && t.task_id != task.task_id);
        let digest = labello_domain::workflow_prelabel_digest(metadata, task);
        let independent = selection.kind == AssignmentKind::Review
            && self.has_independent_workflow_review(metadata, user).await?;
        for image in metadata.images.keys() {
            if image == source || image == suggested.image_id {
                continue;
            }
            let projected = self
                .workflow_polling_state(image, metadata.bounding_box_visibility)
                .await?;
            if !peers.clone().all(|peer| {
                projected
                    .task_states
                    .get(&peer.task_id)
                    .is_some_and(|s| s.status == TaskStatus::Completed)
            }) || !overview_ready(
                &projected,
                task,
                selection,
                digest.as_deref(),
                user,
                independent,
            )? || self
                .scheduling_distance(metadata, &projected, Some(&task.task_id))
                .await?
                != (false, 1)
            {
                continue;
            }
            if let Some((id, generation)) = self
                .overview_reservation(&projected, user, selection, &fingerprint, lease.workspace)
                .await?
            {
                let target = AssignmentContext {
                    assignment_id: id,
                    image_id: image,
                    task_id: &task.task_id,
                    kind: selection.kind.clone(),
                };
                let reserved = WorkspaceLease {
                    workspace: lease.workspace,
                    generation,
                };
                return Ok(self
                    .refresh_item_locked(
                        metadata,
                        user,
                        target,
                        true,
                        false,
                        Some(&reserved),
                        Some(selection.variant),
                    )
                    .await?
                    .1);
            }
            // An Overview cannot share its task with any other live lease.
            if projected.assignments.iter().any(|a| {
                a.task_id == task.task_id
                    && a.status == AssignmentStatus::Active
                    && !assignment_is_expired(a, labello_domain::now())
            }) {
                continue;
            }
            if let Some(item) = self
                .open_terminal_overview(
                    metadata,
                    user,
                    selection,
                    image,
                    lease.workspace,
                    independent,
                )
                .await?
            {
                return Ok(Some(item));
            }
        }
        Ok(None)
    }

    async fn overview_reservation<'a>(
        &self,
        state: &'a ImageState,
        user: &UserId,
        selection: &WorkflowSelection,
        fingerprint: &str,
        workspace: &Workspace,
    ) -> StorageResult<Option<(&'a AssignmentId, u64)>> {
        let Some(held) = held_item(
            state,
            selection,
            &WorkflowItem::Overview,
            user,
            fingerprint,
            false,
            labello_domain::now(),
        ) else {
            return Ok(None);
        };
        let id = &held.assignment_id;
        if state.workflow_seen.contains_key(id)
            || state.workflow_assignments[id]
                .source_assignment_id
                .is_some()
        {
            return Ok(None);
        }
        Ok(self
            .binding(&state.image_id, id)
            .await?
            .filter(|b| b.prefetched_by(workspace))
            .map(|binding| (id, binding.generation)))
    }

    async fn open_terminal_overview(
        &self,
        metadata: &DatasetMetadata,
        user: &UserId,
        selection: &WorkflowSelection,
        image: &ImageId,
        workspace: &Workspace,
        independent: bool,
    ) -> StorageResult<Option<ClaimedItem>> {
        let task = metadata.task(&selection.task_id).expect("validated task");
        let lock = self.image_lock(image);
        let guard = lock.lock().await;
        let mut state = self.load_image_state(image).await?;
        if self
            .scheduling_distance(metadata, &state, Some(&task.task_id))
            .await?
            != (false, 1)
        {
            return Ok(None);
        }
        let mut payloads = Vec::new();
        if selection.kind == AssignmentKind::Annotation {
            if state.workflow_preparation_needs_refresh(
                &task.task_id,
                labello_domain::workflow_prelabel_digest(metadata, task).as_deref(),
            ) {
                return Ok(None);
            }
            if !state.workflow_preparations.contains_key(&task.task_id) {
                let preparation = initial_preparation(&state, task);
                state
                    .workflow_preparations
                    .insert(task.task_id.clone(), preparation.clone());
                payloads.push(workflow_payload(WorkflowEvent::Prepared {
                    task_id: task.task_id.clone(),
                    preparation,
                }));
            }
        }
        let Some(mut context) = candidates(&state, task, selection, None)?.pop() else {
            return Ok(None);
        };
        let now = labello_domain::now();
        if !claimable(&state, selection, &context, now) {
            return Ok(None);
        }
        if let Some(target) = &context.review_target {
            context.review_exception =
                !state.workflow_independent_reviewer(&context.item, target, user);
            if context.review_exception && independent {
                return Ok(None);
            }
        }

        // Opening and display are a single event batch. A failed append can
        // leave an unused verifier, never an extra unseen reservation.
        self.clear_expired_requests(&state).await?;
        let (assignment, opening) = opening_payloads(user, image, selection, context, true, now);
        let id = &assignment.assignment_id;
        payloads.extend(opening);
        payloads.push(workflow_payload(WorkflowEvent::ItemSeen {
            task_id: task.task_id.clone(),
            assignment_id: id.clone(),
        }));
        self.bind(image, id, workspace, 1).await?;
        let actor = Actor {
            user_id: user.clone(),
            role: role_for_kind(&selection.kind),
        };
        let (_, state) = self
            .append_payloads_with_state_unlocked(image, &actor, payloads)
            .await?;
        self.scheduled_claims
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        drop(guard);
        let lease = WorkspaceLease {
            workspace,
            generation: 1,
        };
        Ok(self
            .finish_display(
                metadata,
                selection,
                id,
                state,
                Some(&lease),
                false,
                independent,
            )
            .await?
            .1)
    }
}

fn overview_ready(
    state: &ImageState,
    task: &TaskDefinition,
    selection: &WorkflowSelection,
    digest: Option<&str>,
    user: &UserId,
    independent: bool,
) -> StorageResult<bool> {
    if selection.kind == AssignmentKind::Annotation {
        if !state.assignment_eligible(&task.task_id)
            || state.workflow_preparation_needs_refresh(&task.task_id, digest)
        {
            return Ok(false);
        }
        if !state.workflow_preparations.contains_key(&task.task_id) {
            return Ok(initial_preparation(state, task).objects.is_empty());
        }
    }
    Ok(candidates(state, task, selection, None)?
        .iter()
        .any(|context| {
            !independent || state.workflow_assignment_independent_reviewer(context, user)
        }))
}

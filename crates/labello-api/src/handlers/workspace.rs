use super::*;
use labello_contract::*;
use labello_domain::{
    AssignmentId, AssignmentKind, WorkflowItem, WorkflowObject, WorkflowSelection, WorkflowVariant,
};
use labello_storage::assignment::{
    AssignmentContext, ClaimedItem, ItemClaim, Workspace, WorkspaceLease,
};

fn session_key(headers: &HeaderMap) -> ApiResult<blake3::Hash> {
    let session = session_token(headers).ok_or(ApiError::SessionExpired)?;
    Ok(blake3::hash(session.as_bytes()))
}

pub(super) async fn open(
    State(state): State<ApiState>,
    headers: HeaderMap,
) -> ApiResult<Json<WorkspaceToken>> {
    actor_from_headers(&state, &headers)?;
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let tag = blake3::keyed_hash(session_key(&headers)?.as_bytes(), nonce.as_bytes());
    Ok(Json(WorkspaceToken {
        workspace_token: format!("{nonce}.{}", tag.to_hex()),
    }))
}

pub(super) fn workspace(headers: &HeaderMap, token: &str) -> ApiResult<Workspace> {
    let invalid = || ApiError::Forbidden("invalid workspace".into());
    let (nonce, tag) = token.split_once('.').ok_or_else(invalid)?;
    let expected = blake3::keyed_hash(session_key(headers)?.as_bytes(), nonce.as_bytes());
    if nonce.len() != 32 || blake3::Hash::from_hex(tag).ok() != Some(expected) {
        return Err(invalid());
    }
    Ok(Workspace(
        blake3::hash(token.as_bytes()).to_hex().to_string(),
    ))
}
fn kind(k: WorkKind) -> AssignmentKind {
    match k {
        WorkKind::Annotation => AssignmentKind::Annotation,
        WorkKind::Review => AssignmentKind::Review,
    }
}
fn selection(s: WorkspaceSelection) -> ApiResult<WorkflowSelection> {
    let selection = WorkflowSelection {
        task_id: s.task_id.into(),
        kind: kind(s.kind),
        variant: match s.variant {
            WorkPass::Objects => WorkflowVariant::Objects,
            WorkPass::Overview => WorkflowVariant::Overview,
        },
    };
    selection.task_id.validate_path_segment()?;
    Ok(selection)
}
fn project(c: ClaimedItem) -> WorkspaceItem {
    let source = match c.item {
        WorkflowItem::Overview => None,
        WorkflowItem::Object { object } => Some(match object {
            WorkflowObject::Annotation { annotation_id } => ObjectSource::Annotation {
                annotation_id: annotation_id.to_string(),
            },
            WorkflowObject::Migration { object_group_id } => ObjectSource::Migration {
                object_group_id: object_group_id.to_string(),
            },
            WorkflowObject::Prelabel { suggestion_id } => ObjectSource::Prelabel { suggestion_id },
        }),
    };
    WorkspaceItem {
        editor: c.editor.map(Box::new),
        assignment_id: c.assignment.assignment_id.to_string(),
        image_id: c.assignment.image_id.to_string(),
        task_id: c.assignment.task_id.to_string(),
        variant: if source.is_some() {
            WorkPass::Objects
        } else {
            WorkPass::Overview
        },
        source,
        revision: c.revision,
        writable: c.writable,
        generation: DecimalU64(c.generation),
    }
}
pub(super) async fn acquire(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(req): Json<AcquireWorkspaceItem>,
) -> ApiResult<Json<WorkspaceOutcome>> {
    let actor = actor_from_headers(&state, &headers)?;
    let w = workspace(&headers, &req.selection.workspace_token)?;
    let repo = state.repo(&req.selection.dataset_id.as_str().into())?;
    let selection = selection(req.selection)?;
    if req.excluded_assignment_ids.len()
        > labello_domain::MAX_PRELOAD_QUEUE_SIZE + labello_domain::MAX_WORKFLOW_HISTORY_DEPTH + 1
    {
        return Err(ApiError::BadRequest("too many exclusions".into()));
    }
    let excluded = req
        .excluded_assignment_ids
        .into_iter()
        .map(AssignmentId::from)
        .collect::<Vec<_>>();
    for id in &excluded {
        id.validate_path_segment()?;
    }
    Ok(Json(claim_outcome(
        repo.acquire_workspace_item(&actor.user_id, &selection, &w, req.prefetch, &excluded)
            .await?,
    )))
}

pub(super) async fn queue_choices(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(req): Json<QueueBoundary>,
) -> ApiResult<Json<QueueChoices>> {
    let actor = actor_from_headers(&state, &headers)?;
    let tab = workspace(&headers, &req.selection.workspace_token)?;
    let dataset = req.selection.dataset_id.clone();
    let repo = state.repo(&dataset.as_str().into())?;
    let pass = req.selection.variant;
    let selected = selection(req.selection)?;
    let mut queues = repo
        .role_queues(&actor.user_id, selected.kind.clone())
        .await?;
    let task = selected.task_id.as_str();
    let selected_pass = queues
        .passes
        .iter()
        .find(|p| p.selection == selected)
        .ok_or_else(|| ApiError::BadRequest("unknown workflow".into()))?;
    let exhausted = !selected_pass.available;
    queues.opportunities.sort_by(|(a_score, a), (b_score, b)| {
        b_score
            .cmp(a_score)
            .then_with(|| (b.task_id == task).cmp(&(a.task_id == task)))
            .then_with(|| a.task_id.cmp(&b.task_id))
    });
    let zero = labello_domain::QueueYield::default();
    let current = queues
        .opportunities
        .iter()
        .find(|(_, q)| q.task_id == task && q.leading_pass == pass)
        .map_or(&zero, |(score, _)| score);
    let continue_with_other_workflows = state
        .preferences
        .load(&actor.user_id)
        .await?
        .is_some_and(|p| p.continue_with_other_workflows);
    // Keep the worker on the same task when the other pass is worthwhile,
    // even if another task has a higher absolute yield.
    let (suggestion, suggestion_id) = state.server_store.with_queue(
        &session_token(&headers).ok_or(ApiError::SessionExpired)?,
        &dataset,
        selected.kind == AssignmentKind::Review,
        &tab.0,
        |q| {
            if let Some(id) = req.dismissed_suggestion_id.as_deref()
                && q.stay(task, selected.variant, id)
            {
                repo.record_suggestion_response(false);
            }
            if req.stay_here {
                return (None, None);
            }
            let ready = q.consider(task, selected.variant, queues.switch_dwell);
            let suggestion = queues
                .opportunities
                .iter()
                .find(|(score, row)| {
                    row.task_id == task
                        && row.leading_pass != pass
                        && (exhausted || (ready && current.warrants_pass_switch_to(score)))
                })
                .or_else(|| {
                    queues.opportunities.iter().find(|(score, row)| {
                        row.task_id != task
                            && (exhausted || (ready && current.warrants_switch_to(score)))
                    })
                });
            let id = (suggestion.is_some() && !exhausted).then(|| q.offered());
            (suggestion, id)
        },
    )?;
    let suggested_task_id = suggestion.map(|(_, q)| q.task_id.clone());
    let suggested_pass = suggestion.map(|(_, q)| q.leading_pass);
    let suggestion_reason = suggestion.map(|(score, best)| {
        if !exhausted {
            SuggestionReason::HigherYield
        } else if best.last_workflow_images > 0 {
            SuggestionReason::LastWorkflow
        } else if score > &zero {
            SuggestionReason::CompletionPriority
        } else {
            SuggestionReason::Available
        }
    });
    let previous_review = if selected.kind == AssignmentKind::Review
        && exhausted
        && !matches!(
            selected_pass.reason,
            Some(
                labello_domain::WorkflowUnavailableReason::WorkflowDisabled
                    | labello_domain::WorkflowUnavailableReason::ReviewDisabled
            )
        ) {
        repo.workflow_history(&actor.user_id, &selected)
            .await?
            .into_iter()
            .next()
            .map(|entry| ReviewHistoryTarget {
                image_id: entry.image_id.to_string(),
                assignment_id: entry.assignment_id.to_string(),
            })
    } else {
        None
    };
    Ok(Json(QueueChoices {
        previous_review,
        workflows: queues.opportunities.into_iter().map(|(_, q)| q).collect(),
        suggested_task_id,
        suggestion_id,
        suggestion_reason,
        suggested_pass,
        exhausted,
        continue_with_other_workflows,
    }))
}

fn unavailable(reason: labello_domain::WorkflowUnavailableReason) -> PassUnavailableReason {
    use PassUnavailableReason as To;
    use labello_domain::WorkflowUnavailableReason as From;
    match reason {
        From::BalanceLimit => To::BalanceLimit,
        From::ReviewDisabled => To::ReviewDisabled,
        From::EmptyDataset => To::EmptyDataset,
        From::AnnotationFinished => To::AnnotationFinished,
        From::NothingAwaitingReview => To::NothingAwaitingReview,
        From::ClaimedByOthers => To::ClaimedByOthers,
        From::ReviewRevision => To::ReviewRevision,
        From::ImportExcluded => To::ImportExcluded,
        From::ReviewFinalized => To::ReviewFinalized,
        From::WorkflowDisabled => To::WorkflowDisabled,
        From::ObjectsPending => To::ObjectsPending,
        From::PreparationPending => To::PreparationPending,
        From::PreparationFailed => To::PreparationFailed,
        From::OverviewLimit => To::OverviewLimit,
        From::NoObjects => To::NoObjects,
        From::Unavailable => To::Unavailable,
    }
}

/// The account's pass availability for the workflow picker. Unlike queue
/// choices it needs no workspace, ranks nothing and leaves boundary dwell alone.
pub(super) async fn availability(
    State(state): State<ApiState>,
    Path(path): Path<super::DatasetPath>,
    Query(query): Query<WorkAvailabilityQuery>,
    headers: HeaderMap,
) -> ApiResult<Json<WorkAvailability>> {
    use labello_domain::WorkflowUnavailableReason as Reason;
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&path.dataset_id.as_str().into())?;
    let role = kind(query.kind);
    let available = repo
        .workflow_availability(&actor.user_id, role.clone())
        .await?;
    let mut passes = Vec::with_capacity(available.len());
    for entry in available {
        let history = role == AssignmentKind::Review
            && !entry.available
            && !matches!(
                entry.reason,
                Some(Reason::WorkflowDisabled | Reason::ReviewDisabled)
            )
            && !repo
                .workflow_history(&actor.user_id, &entry.selection)
                .await?
                .is_empty();
        passes.push(PassAvailability {
            task_id: entry.selection.task_id.to_string(),
            pass: match entry.selection.variant {
                WorkflowVariant::Objects => WorkPass::Objects,
                WorkflowVariant::Overview => WorkPass::Overview,
            },
            available: entry.available,
            reason: if entry.available {
                None
            } else {
                Some(
                    entry
                        .reason
                        .map_or(PassUnavailableReason::Unavailable, unavailable),
                )
            },
            history,
        });
    }
    Ok(Json(WorkAvailability { passes }))
}

pub(super) async fn previous_review(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(request): Json<PreviousReview>,
) -> ApiResult<Json<PreviousReviewOutcome>> {
    use PreviousReviewOutcome as Outcome;
    use annotation_work::AnnotationBlockReason;
    use labello_storage::assignment::CommandResult;
    let actor = actor_from_headers(&state, &headers)?;
    let token = request.selection.workspace_token.clone();
    let tab = workspace(&headers, &token)?;
    let dataset = request.selection.dataset_id.clone();
    let repo = state.repo(&dataset.as_str().into())?;
    let selected = selection(request.selection)?;
    let image = labello_domain::ImageId::from(request.previous_review.image_id);
    let id = AssignmentId::from(request.previous_review.assignment_id);
    image.validate_path_segment()?;
    id.validate_path_segment()?;
    box_objects::validate_operation(&request.operation_id)?;
    let task_id = selected.task_id.to_string();
    let operation = request.operation_id.clone();
    // A disconnected request must retain admission until its navigation receipt is durable.
    let result = tokio::spawn(async move {
        repo.previous_review(&actor.user_id, &selected, &tab, &image, &id, &operation)
            .await
    })
    .await
    .map_err(|_| ApiError::Internal("review navigation interrupted".into()))??;
    Ok(Json(match result {
        CommandResult::Navigated(event, image, assignment, generation) => Outcome::Navigated {
            receipt: ConfirmationReceipt {
                operation_id: request.operation_id,
                event_id: event.to_string(),
            },
            target: WorkspaceTarget {
                workspace_token: token,
                kind: WorkKind::Review,
                generation: DecimalU64(generation),
                item: WorkItemTarget {
                    dataset_id: dataset,
                    image_id: image.to_string(),
                    assignment_id: assignment.to_string(),
                    task_id,
                },
            },
        },
        CommandResult::Blocked(AnnotationBlockReason::IndependentReviewerRequired) => {
            Outcome::Blocked {
                reason: PreviousReviewBlock::IndependentReviewerRequired,
            }
        }
        CommandResult::HistoryBoundary => Outcome::Blocked {
            reason: PreviousReviewBlock::HistoryBoundary,
        },
        _ => return Err(ApiError::Internal("invalid navigation outcome".into())),
    }))
}

fn claim_outcome(claim: ItemClaim) -> WorkspaceOutcome {
    match claim {
        ItemClaim::Claimed(c) => WorkspaceOutcome::Claimed { item: project(*c) },
        ItemClaim::Empty => WorkspaceOutcome::Empty,
        ItemClaim::RetryLater => WorkspaceOutcome::RetryLater,
        other => WorkspaceOutcome::Blocked {
            reason: match other {
                ItemClaim::PreparationFailed => ClaimBlockReason::PreparationFailed,
                ItemClaim::OverviewLimit => ClaimBlockReason::OverviewLimit,
                ItemClaim::ReservationLimit => ClaimBlockReason::ReservationLimit,
                ItemClaim::ImbalanceLimit => ClaimBlockReason::ImbalanceLimit,
                ItemClaim::LegacyPassRequiresMigration => {
                    ClaimBlockReason::LegacyPassRequiresMigration
                }
                ItemClaim::Disabled => ClaimBlockReason::WorkflowDisabled,
                _ => unreachable!(),
            },
        },
    }
}

struct Command {
    dataset: String,
    actor: labello_domain::Actor,
    repo: std::sync::Arc<labello_storage::DatasetRepository>,
    workspace: Workspace,
    generation: u64,
    assignment: AssignmentId,
    image: labello_domain::ImageId,
    task: labello_domain::TaskId,
    kind: AssignmentKind,
}
impl Command {
    fn new(state: &ApiState, headers: &HeaderMap, t: WorkspaceTarget) -> ApiResult<Self> {
        let command = Self {
            dataset: t.item.dataset_id.clone(),
            actor: actor_from_headers(state, headers)?,
            repo: state.repo(&t.item.dataset_id.into())?,
            workspace: workspace(headers, &t.workspace_token)?,
            generation: t.generation.0,
            assignment: t.item.assignment_id.into(),
            image: t.item.image_id.into(),
            task: t.item.task_id.into(),
            kind: kind(t.kind),
        };
        command.assignment.validate_path_segment()?;
        command.image.validate_path_segment()?;
        command.task.validate_path_segment()?;
        Ok(command)
    }
    fn update_dwell(
        &self,
        state: &ApiState,
        headers: &HeaderMap,
        action: impl FnOnce(&mut crate::session::QueueDwell, &str, &str),
    ) -> ApiResult<()> {
        state.server_store.with_queue(
            &session_token(headers).ok_or(ApiError::SessionExpired)?,
            &self.dataset,
            self.kind == AssignmentKind::Review,
            &self.workspace.0,
            |q| action(q, self.task.as_str(), self.assignment.as_str()),
        )
    }
    fn context(&self) -> AssignmentContext<'_> {
        AssignmentContext {
            assignment_id: &self.assignment,
            image_id: &self.image,
            task_id: &self.task,
            kind: self.kind.clone(),
        }
    }
    fn lease(&self) -> WorkspaceLease<'_> {
        WorkspaceLease {
            workspace: &self.workspace,
            generation: self.generation,
        }
    }
}
pub(super) async fn display(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(t): Json<WorkspaceTarget>,
) -> ApiResult<Json<WorkspaceItem>> {
    let c = Command::new(&state, &headers, t)?;
    let mut item = c
        .repo
        .display_workspace_item(&c.actor.user_id, c.context(), &c.lease())
        .await?;
    c.update_dwell(&state, &headers, |q, task, id| {
        q.display(task, item.item.variant(), id);
        q.focus = item.display_focus.take();
    })?;
    Ok(Json(project(item)))
}
pub(super) async fn takeover(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(t): Json<WorkspaceTarget>,
) -> ApiResult<Json<TakeoverResult>> {
    let c = Command::new(&state, &headers, t)?;
    let (id, generation) = c
        .repo
        .change_workspace_lease(&c.actor.user_id, c.context(), &c.lease(), true)
        .await?;
    Ok(Json(TakeoverResult {
        assignment_id: id.to_string(),
        generation: DecimalU64(generation),
    }))
}
pub(super) async fn release(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Query(query): Query<WorkspaceReleaseQuery>,
    Json(t): Json<WorkspaceTarget>,
) -> ApiResult<Json<()>> {
    let c = Command::new(&state, &headers, t)?;
    if query.unseen_only {
        c.repo
            .release_workspace_reservation(&c.actor.user_id, c.context(), &c.lease())
            .await?;
    } else {
        c.repo
            .change_workspace_lease(&c.actor.user_id, c.context(), &c.lease(), false)
            .await?;
    }
    c.update_dwell(&state, &headers, |q, task, id| q.release(task, Some(id)))?;
    Ok(Json(()))
}
pub(super) async fn leave(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(departure): Json<WorkspaceDeparture>,
) -> ApiResult<Json<()>> {
    let actor = actor_from_headers(&state, &headers)?;
    let s = departure.selection;
    let mut transferred = std::collections::BTreeMap::new();
    for (id, generation) in departure.transferred {
        let id = AssignmentId::from(id);
        id.validate_path_segment()?;
        transferred.insert(id, generation.0);
    }
    let w = workspace(&headers, &s.workspace_token)?;
    let repo = state.repo(&s.dataset_id.as_str().into())?;
    let dataset = s.dataset_id.clone();
    let selected = selection(s)?;
    // Leaving retires the displayed focus, which also evicts its dwell record.
    let token = session_token(&headers).ok_or(ApiError::SessionExpired)?;
    let followed = departure.followed_suggestion
        && state.server_store.with_queue(
            &token,
            &dataset,
            selected.kind == AssignmentKind::Review,
            &w.0,
            |q| q.matches_pass(selected.variant) && q.take_offer(selected.task_id.as_str()),
        )?;
    repo.leave_workspace_selection(&actor.user_id, &selected, Some((&w, &transferred)))
        .await?;
    if followed {
        repo.record_suggestion_response(true);
    }
    state.server_store.with_queue(
        &token,
        &dataset,
        selected.kind == AssignmentKind::Review,
        &w.0,
        |q| {
            // A late departure must not retire a new visit to the sibling pass.
            if q.matches_pass(selected.variant) {
                q.release(selected.task_id.as_str(), None);
            }
        },
    )?;
    Ok(Json(()))
}
pub(super) async fn confirm(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(req): Json<WorkspaceConfirmation>,
) -> ApiResult<Json<ConfirmationReceipt>> {
    let c = Command::new(&state, &headers, req.target)?;
    box_objects::validate_confirmation(&req.operation_id, &req.expected_revision)?;
    if c.kind != AssignmentKind::Annotation {
        return Err(ApiError::BadRequest("expected annotation work".into()));
    }
    let event = c
        .repo
        .confirm_box_object(
            &c.actor.user_id,
            c.context(),
            &req.expected_revision,
            &req.operation_id,
            Some(&c.lease()),
        )
        .await?;
    c.update_dwell(&state, &headers, crate::session::QueueDwell::confirm)?;
    Ok(Json(ConfirmationReceipt {
        operation_id: req.operation_id,
        event_id: event.to_string(),
    }))
}

pub(super) async fn command(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(request): Json<annotation_work::AnnotationCommand>,
) -> ApiResult<Json<annotation_work::AnnotationCommandOutcome>> {
    use annotation_work::{AnnotationBlockReason, AnnotationCommandOutcome as Outcome};
    use labello_storage::assignment::CommandResult;
    let mut target = request.target;
    let c = Command::new(&state, &headers, target.clone())?;
    box_objects::validate_confirmation(&request.operation_id, &request.expected_revision)?;
    let guard = if matches!(
        request.intent,
        annotation_work::AnnotationIntent::ConfirmSuggestion { .. }
    ) {
        let metadata = c.repo.load_dataset_config().await?;
        ensure_dataset_role(&metadata, &c.actor, DatasetRole::Annotator)?;
        Some(
            state
                .prelabel_service()?
                .configuration_guard(&metadata.dataset_id)
                .await
                .map_err(super::prelabels::failure)?,
        )
    } else {
        None
    };
    let mut result = c
        .repo
        .annotation_command_with_next(
            guard.as_ref(),
            &c.actor.user_id,
            c.context(),
            &c.lease(),
            &request.expected_revision,
            &request.operation_id,
            &request.intent,
            request.next_reservation.as_ref(),
        )
        .await?;
    if let CommandResult::Advanced(_, _, next) = &mut result {
        c.update_dwell(&state, &headers, |q, task, id| {
            q.advance(
                task,
                next.item.variant(),
                id,
                next.assignment.assignment_id.as_str(),
            );
            q.focus = next.display_focus.take();
        })?;
    } else if matches!(
        &result,
        CommandResult::Confirmed(..) | CommandResult::Reviewed(..)
    ) {
        c.update_dwell(&state, &headers, crate::session::QueueDwell::confirm)?;
    }
    if matches!(
        &result,
        CommandResult::Committed(_) | CommandResult::DiscoveryChanged(..)
    ) {
        use annotation_work::AnnotationIntent;
        c.update_dwell(&state, &headers, |queue, task, id| match request.intent {
            AnnotationIntent::Leave { .. } | AnnotationIntent::Skip { .. } => {
                queue.release(task, Some(id))
            }
            AnnotationIntent::SaveDraft { .. }
            | AnnotationIntent::CreateDiscovery { .. }
            | AnnotationIntent::EditDiscovery { .. }
            | AnnotationIntent::RemoveDiscovery { .. }
            | AnnotationIntent::RevisitGuide { .. }
            | AnnotationIntent::ResolveGuide { .. }
            | AnnotationIntent::ReconcileCompanion { .. }
            | AnnotationIntent::SaveReviewDraft { .. }
            | AnnotationIntent::ResetItem => queue.renew_display(task, id),
            _ => {}
        })?;
    }
    Ok(Json(match result {
        CommandResult::Advanced(id, required_next_pass, next) => {
            let receipt = ConfirmationReceipt {
                operation_id: request.operation_id,
                event_id: id.to_string(),
            };
            if c.kind == AssignmentKind::Review {
                Outcome::Reviewed {
                    receipt,
                    required_next_pass,
                    displayed_next: Some(Box::new(project(*next))),
                }
            } else {
                Outcome::Confirmed {
                    receipt,
                    next: Box::new(WorkspaceOutcome::Claimed {
                        item: project(*next),
                    }),
                    displayed: true,
                }
            }
        }
        CommandResult::Confirmed(id, next) => Outcome::Confirmed {
            displayed: false,
            receipt: ConfirmationReceipt {
                operation_id: request.operation_id,
                event_id: id.to_string(),
            },
            next: Box::new(claim_outcome(next)),
        },
        CommandResult::Reviewed(id, required_next_pass) => Outcome::Reviewed {
            displayed_next: None,
            receipt: ConfirmationReceipt {
                operation_id: request.operation_id,
                event_id: id.to_string(),
            },
            required_next_pass,
        },
        CommandResult::DiscoveryChanged(id, discovery) => Outcome::Committed {
            discovery_id: Some(discovery.to_string()),
            receipt: ConfirmationReceipt {
                operation_id: request.operation_id,
                event_id: id.to_string(),
            },
        },
        CommandResult::Committed(id) => Outcome::Committed {
            discovery_id: None,
            receipt: ConfirmationReceipt {
                operation_id: request.operation_id,
                event_id: id.to_string(),
            },
        },
        CommandResult::Navigated(id, image, assignment, generation) => {
            target.item.image_id = image.to_string();
            target.item.assignment_id = assignment.to_string();
            target.generation = DecimalU64(generation);
            Outcome::Navigated {
                receipt: ConfirmationReceipt {
                    operation_id: request.operation_id,
                    event_id: id.to_string(),
                },
                target,
            }
        }
        CommandResult::Blocked(reason) => Outcome::Blocked { reason },
        CommandResult::HistoryBoundary => Outcome::Blocked {
            reason: AnnotationBlockReason::HistoryBoundary,
        },
    }))
}

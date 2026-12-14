use super::*;
use labello_contract::*;
use labello_domain::{AssignmentId, AssignmentKind, ImageId, TaskId};
use labello_storage::assignment::{AssignmentContext, ItemClaim};

pub(super) async fn acquire(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(request): Json<AcquireBoxObject>,
) -> ApiResult<Json<AcquireOutcome>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&request.dataset_id.into())?;
    let task = TaskId::from(request.task_id);
    task.validate_path_segment()?;
    if request.excluded_assignment_ids.len()
        > labello_domain::MAX_PRELOAD_QUEUE_SIZE + labello_domain::MAX_WORKFLOW_HISTORY_DEPTH + 1
    {
        return Err(ApiError::BadRequest("too many exclusions".into()));
    }
    let excluded = request
        .excluded_assignment_ids
        .into_iter()
        .map(AssignmentId::from)
        .collect::<Vec<_>>();
    for id in &excluded {
        id.validate_path_segment()?;
    }
    Ok(Json(
        match repo
            .acquire_box_object(&actor.user_id, task, request.prefetch, &excluded)
            .await?
        {
            ItemClaim::Claimed(a) => AcquireOutcome::Claimed { item: project(*a)? },
            ItemClaim::Empty => AcquireOutcome::Empty,
            ItemClaim::RetryLater => AcquireOutcome::RetryLater,
            ItemClaim::ImbalanceLimit => AcquireOutcome::Blocked {
                reason: ClaimBlockReason::ImbalanceLimit,
            },
            ItemClaim::LegacyPassRequiresMigration => AcquireOutcome::Blocked {
                reason: ClaimBlockReason::LegacyPassRequiresMigration,
            },
            ItemClaim::Disabled => AcquireOutcome::Blocked {
                reason: ClaimBlockReason::WorkflowDisabled,
            },
            ItemClaim::OverviewLimit => AcquireOutcome::Blocked {
                reason: ClaimBlockReason::OverviewLimit,
            },
            ItemClaim::PreparationFailed => AcquireOutcome::Blocked {
                reason: ClaimBlockReason::PreparationFailed,
            },
            ItemClaim::ReservationLimit => AcquireOutcome::Blocked {
                reason: ClaimBlockReason::ReservationLimit,
            },
        },
    ))
}

fn project(claim: labello_storage::assignment::ClaimedItem) -> ApiResult<BoxObjectItem> {
    use labello_domain::{WorkflowItem, WorkflowObject};
    let WorkflowItem::Object { object } = claim.item else {
        return Err(ApiError::Internal("expected an object item".into()));
    };
    let source = match object {
        WorkflowObject::Annotation { annotation_id } => ObjectSource::Annotation {
            annotation_id: annotation_id.to_string(),
        },
        WorkflowObject::Prelabel { suggestion_id } => ObjectSource::Prelabel { suggestion_id },
        WorkflowObject::Migration { object_group_id } => ObjectSource::Migration {
            object_group_id: object_group_id.to_string(),
        },
    };
    Ok(BoxObjectItem {
        assignment_id: claim.assignment.assignment_id.to_string(),
        task_id: claim.assignment.task_id.to_string(),
        image_id: claim.assignment.image_id.to_string(),
        source,
        revision: claim.revision,
    })
}

struct Target {
    assignment: AssignmentId,
    image: ImageId,
    task: TaskId,
}
impl Target {
    fn validated(request: WorkItemTarget) -> ApiResult<Self> {
        let target = Self {
            assignment: request.assignment_id.into(),
            image: request.image_id.into(),
            task: request.task_id.into(),
        };
        target.assignment.validate_path_segment()?;
        target.image.validate_path_segment()?;
        target.task.validate_path_segment()?;
        Ok(target)
    }

    fn context(&self) -> AssignmentContext<'_> {
        AssignmentContext {
            assignment_id: &self.assignment,
            image_id: &self.image,
            task_id: &self.task,
            kind: AssignmentKind::Annotation,
        }
    }
}

pub(super) async fn display(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(request): Json<WorkItemTarget>,
) -> ApiResult<Json<BoxObjectItem>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&request.dataset_id.as_str().into())?;
    let target = Target::validated(request)?;
    let item = repo
        .display_box_object(&actor.user_id, target.context())
        .await?;
    Ok(Json(project(item)?))
}

pub(super) async fn confirm(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Json(request): Json<ConfirmBoxObject>,
) -> ApiResult<Json<ConfirmationReceipt>> {
    let actor = actor_from_headers(&state, &headers)?;
    let repo = state.repo(&request.target.dataset_id.as_str().into())?;
    let target = Target::validated(request.target)?;
    validate_confirmation(&request.operation_id, &request.expected_revision)?;
    let event = repo
        .confirm_box_object(
            &actor.user_id,
            target.context(),
            &request.expected_revision,
            &request.operation_id,
            None,
        )
        .await?;
    Ok(Json(ConfirmationReceipt {
        operation_id: request.operation_id,
        event_id: event.to_string(),
    }))
}

pub(super) fn validate_operation(operation_id: &str) -> ApiResult<()> {
    if operation_id.is_empty()
        || operation_id.len() > 128
        || !operation_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return Err(ApiError::BadRequest(
            "invalid command identity or revision".into(),
        ));
    }
    Ok(())
}

pub(super) fn validate_confirmation(operation_id: &str, expected_revision: &str) -> ApiResult<()> {
    validate_operation(operation_id)?;
    if expected_revision.len() != 64 || !expected_revision.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ApiError::BadRequest(
            "invalid command identity or revision".into(),
        ));
    }
    Ok(())
}

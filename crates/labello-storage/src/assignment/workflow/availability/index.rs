//! Rebuildable annotation facts. A live lease can change availability for just
//! its owner, so those images take the ordinary per-user path. Review eligibility
//! and historical scoring always use their own inputs.
use super::*;

pub(in crate::assignment::workflow) type AnnotationRow = Arc<[AnnotationFact]>;

#[derive(Debug, Default)]
pub(in crate::assignment::workflow) struct AnnotationFact {
    pub(super) split: bool,
    pub(super) pending: bool,
    pub(super) preparation: Option<Reason>,
    pub(super) pass: Option<WorkflowVariant>,
    pub(super) rank: Option<labello_domain::ClaimRank>,
}

impl Schedule<'_> {
    pub(super) fn annotation_row(
        &self,
        repo: &DatasetRepository,
        state: &ImageState,
        work: Option<scheduling::ImageWork>,
        digests: &[Option<String>],
    ) -> StorageResult<Option<AnnotationRow>> {
        if state
            .assignments
            .iter()
            .any(|a| a.status == AssignmentStatus::Active)
        {
            return Ok(None);
        }
        let projection = repo.polling_images.lock().get(&state.image_id).cloned();
        let Some(projection) =
            projection.filter(|p| p.state.current_sequence == state.current_sequence)
        else {
            return Ok(None);
        };
        let mut cached = projection.schedule.lock();
        // The picker does not need team priority or item ranks. A later
        // ranked scan replaces these facts before it evaluates opportunities.
        if cached
            .as_ref()
            .is_none_or(|entry| entry.config != self.config)
        {
            *cached = Some(scheduling::CachedWork::picker(self.config));
        }
        let entry = cached.as_mut().expect("initialized picker row");
        // Claim scans can populate team priority before the picker adds
        // pass facts. A ranked image may still have an unranked pass row.
        if let Some(row) = &entry.annotation
            && (work.is_none()
                || row
                    .iter()
                    .all(|fact| fact.pass.is_none() || fact.rank.is_some()))
        {
            return Ok(Some(row.clone()));
        }
        let row: AnnotationRow = self
            .metadata
            .tasks
            .iter()
            .zip(digests)
            .map(|(task, digest)| AnnotationFact::project(state, task, digest.as_deref(), work))
            .collect::<StorageResult<Vec<_>>>()?
            .into();
        entry.annotation = Some(row.clone());
        Ok(Some(row))
    }
}

/// Project an implicit preparation the same way for cached and live scans.
/// Only the derived copy can be modified. The stored workflow remains unchanged.
pub(super) fn prepared_annotation<'a>(
    state: &'a ImageState,
    task: &TaskDefinition,
    digest: Option<&str>,
) -> std::borrow::Cow<'a, ImageState> {
    if state.workflow_preparations.contains_key(&task.task_id) {
        return std::borrow::Cow::Borrowed(state);
    }
    let mut prepared = state.clone();
    let mut initial = initial_preparation(state, task);
    if digest.is_some() {
        initial.status = WorkflowPreparationStatus::Pending;
    }
    prepared
        .workflow_preparations
        .insert(task.task_id.clone(), initial);
    std::borrow::Cow::Owned(prepared)
}

pub(super) fn preparation_reason(state: &ImageState, id: &TaskId) -> Option<Reason> {
    match state.workflow_preparations[id].status {
        WorkflowPreparationStatus::Pending => Some(Reason::PreparationPending),
        WorkflowPreparationStatus::Failed => Some(Reason::PreparationFailed),
        WorkflowPreparationStatus::Ready => None,
    }
}

impl AnnotationFact {
    fn project(
        state: &ImageState,
        task: &TaskDefinition,
        digest: Option<&str>,
        work: Option<scheduling::ImageWork>,
    ) -> StorageResult<Self> {
        let id = &task.task_id;
        // A manual workflow without a preparation, migration or prior
        // confirmation offers every initial object, then one Overview. No
        // need to clone the history or fingerprint every possible claim.
        if digest.is_none()
            && !state.workflow_preparations.contains_key(id)
            && !state.migration_target_sets.contains_key(id)
            && state.workflow_confirmations.is_empty()
        {
            let split = !initial_preparation(state, task).objects.is_empty();
            let eligible = task.enabled && state.assignment_eligible(id);
            let mut fact = Self {
                split,
                pending: eligible && split,
                ..Default::default()
            };
            if eligible && offers_items(state, task) {
                fact.pass = Some(if split {
                    WorkflowVariant::Objects
                } else {
                    WorkflowVariant::Overview
                });
                fact.rank = work
                    .map(|work| work.item(state, task, &AssignmentKind::Annotation))
                    .transpose()?;
            }
            return Ok(fact);
        }
        let state = &*prepared_annotation(state, task, digest);
        let preparation = &state.workflow_preparations[id];
        let mut fact = Self {
            split: !preparation.objects.is_empty(),
            ..Default::default()
        };
        if !task.enabled || !state.assignment_eligible(id) {
            return Ok(fact);
        }
        if state.workflow_preparation_needs_refresh(id, digest) {
            fact.preparation = Some(Reason::PreparationPending);
            return Ok(fact);
        }
        fact.preparation = preparation_reason(state, id);
        fact.pending = !state.workflow_pending_objects(id).is_empty();
        // Without a held Overview, an image can supply at most one pass.
        let selection = WorkflowSelection {
            task_id: id.clone(),
            kind: AssignmentKind::Annotation,
            variant: if fact.pending {
                WorkflowVariant::Objects
            } else {
                WorkflowVariant::Overview
            },
        };
        if !candidates(state, task, &selection, None)?.is_empty() {
            fact.pass = Some(selection.variant);
            fact.rank = work
                .map(|work| work.item(state, task, &selection.kind))
                .transpose()?;
        }
        Ok(fact)
    }
}

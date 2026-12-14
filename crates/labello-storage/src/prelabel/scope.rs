use super::*;
use labello_contract::predictions::*;
use std::collections::BTreeSet;

impl Run {
    pub(super) fn cancelled_by_reset(&self, scope: &PrelabelScope) -> bool {
        matches!(
            self.summary.phase,
            PrelabelRunPhase::Running | PrelabelRunPhase::Ready | PrelabelRunPhase::Interrupted
        ) && self
            .items
            .iter()
            .any(|item| scope.matches(&item.task_id, &item.config_id))
    }
}

fn selected_scope(selection: &ScopeSelection) -> Result<PrelabelScope> {
    let (workflow, model) = match selection {
        ScopeSelection::Dataset {} => (None, None),
        ScopeSelection::Workflow { workflow_id } => (Some(workflow_id), None),
        ScopeSelection::Model { config_id } => (None, Some(config_id)),
        ScopeSelection::Intersection {
            workflow_id,
            config_id,
        } => (Some(workflow_id), Some(config_id)),
    };
    let scope = PrelabelScope {
        task_id: workflow.map(|id| TaskId::from(id.as_str())),
        config_id: model.map(|id| PrelabelConfigId::from(id.as_str())),
    };
    if let Some(id) = &scope.task_id {
        id.validate_path_segment()
            .map_err(|_| PrelabelFailure::Invalid)?;
    }
    if let Some(id) = &scope.config_id {
        id.validate_path_segment()
            .map_err(|_| PrelabelFailure::Invalid)?;
    }
    Ok(scope)
}

fn authorize(metadata: &DatasetMetadata, dataset: &DatasetId, actor: &UserId) -> Result<()> {
    if &metadata.dataset_id != dataset {
        return Err(PrelabelFailure::NotFound);
    }
    require_role(
        &metadata.role_assignments,
        dataset,
        actor,
        DatasetRole::DataAdmin,
    )
    .map_err(|_| PrelabelFailure::RoleDenied)
}

fn preview(
    control: &Control,
    metadata: &DatasetMetadata,
    request: &PredictionScopeRequest,
    scope: &PrelabelScope,
) -> Result<PredictionScopePreview> {
    let entries: BTreeMap<_, _> = control
        .scopes
        .iter()
        .map(|s| ((&s.task_id, &s.config_id), s))
        .collect();
    let pairs: BTreeSet<_> = metadata
        .tasks
        .iter()
        .flat_map(|t| t.prelabel_config_ids.iter().map(|c| (&t.task_id, c)))
        .chain(entries.keys().copied())
        .filter(|(t, c)| scope.matches(t, c))
        .collect();
    if pairs.is_empty() && *scope != PrelabelScope::default() {
        return Err(PrelabelFailure::Invalid);
    }
    let mut scopes = Vec::new();
    let mut generations = Vec::new();
    for pair in pairs {
        let entry = entries.get(&pair);
        generations.push(entry.map_or(0, |s| s.generation));
        scopes.push(PredictionScopeState {
            workflow_id: pair.0.to_string(),
            config_id: pair.1.to_string(),
            paused: entry.is_some_and(|s| s.paused),
            run_id: entry.and_then(|s| s.run_id.clone()),
            updated_at: entry.and_then(|s| s.updated_at).map(|t| t.to_rfc3339()),
        });
    }
    let reset = request.action == ScopeAction::Reset;
    let results: Vec<_> = control
        .results
        .iter()
        .filter(|(_, r)| reset && scope.matches(&r.task_id, &r.config_id))
        .collect();
    let runs: Vec<_> = control
        .runs
        .iter()
        .filter(|r| reset && r.cancelled_by_reset(scope))
        .map(|r| &r.summary.run_id)
        .collect();
    let revision = digest(&(
        &metadata.dataset_id,
        &metadata.tasks,
        &metadata.prelabel_configs,
        request,
        control.generation,
        generations,
        &scopes,
        &results,
        &runs,
    ))?;
    Ok(PredictionScopePreview {
        revision,
        scopes,
        retained_results: results
            .len()
            .try_into()
            .map_err(|_| PrelabelFailure::Limit)?,
        affected_runs: runs.len().try_into().map_err(|_| PrelabelFailure::Limit)?,
    })
}

impl PrelabelService {
    pub async fn prediction_scope_preview(
        &self,
        dataset: &DatasetId,
        repo: &DatasetRepository,
        actor: &UserId,
        request: &PredictionScopeRequest,
    ) -> Result<PredictionScopePreview> {
        let scope = selected_scope(&request.scope)?;
        let control = self.lock(dataset).await?;
        let (_guard, metadata) = repo
            .config_reader()
            .await
            .map_err(|_| PrelabelFailure::Storage)?;
        authorize(&metadata, dataset, actor)?;
        preview(&control, &metadata, request, &scope)
    }

    pub async fn change_prediction_scope(
        &self,
        dataset: &DatasetId,
        repo: &DatasetRepository,
        actor: &UserId,
        input: &ChangePredictionScope,
    ) -> Result<()> {
        let scope = selected_scope(&input.request.scope)?;
        {
            let mut control = self.lock(dataset).await?;
            let (_guard, metadata) = repo
                .config_reader()
                .await
                .map_err(|_| PrelabelFailure::Storage)?;
            authorize(&metadata, dataset, actor)?;
            let current = preview(&control, &metadata, &input.request, &scope)?;
            if input.revision != current.revision {
                return Err(PrelabelFailure::Stale);
            }
            let reset = input.request.action == ScopeAction::Reset;
            if !current.scopes.iter().any(|s| s.paused != reset)
                && current.retained_results == 0
                && current.affected_runs == 0
            {
                return Err(PrelabelFailure::NotReady);
            }
            self.apply_scope(repo, dataset, &metadata, &mut control, &scope, reset)
                .await?;
        }
        // The pause state is durable. Maintenance retries preparation if this sweep fails.
        if self
            .synchronize_workflows(dataset, repo.clone(), true)
            .await
            .is_err()
        {
            tracing::warn!(event = "prelabels.maintenance.dataset_failed", dataset_id = %dataset);
        }
        Ok(())
    }
}

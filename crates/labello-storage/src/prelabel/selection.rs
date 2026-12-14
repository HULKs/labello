use super::*;
use labello_contract::{jobs::*, predictions::*};

struct SelectionPlan {
    workflows: Vec<PredictionWorkflow>,
    estimate: PredictionDryRun,
    items: Vec<WorkItem>,
}

impl PrelabelService {
    async fn selection_plan(
        &self,
        control: &Control,
        repo: &DatasetRepository,
        selection: Option<&PredictionSelection>,
    ) -> Result<SelectionPlan> {
        let metadata = repo
            .load_dataset()
            .await
            .map_err(|_| PrelabelFailure::Storage)?;
        let mut workflows = Vec::new();
        let mut estimates = Vec::new();
        let mut items = Vec::new();
        let mut identities = Vec::new();
        let mut availability = blake3::Hasher::new();
        let mut additional = 0;
        let mut retained_bytes: u64 = control.results.values().map(|r| r.bytes).sum();
        let mut bytes_blocked = false;
        for task in &metadata.tasks {
            let id = task.task_id.to_string();
            let Some(first) = task.prelabel_config_ids.first() else {
                continue;
            };
            if selection.is_some_and(|s| !s.workflow_ids.contains(&id)) {
                continue;
            }
            let config = workflow_prelabel_config(&metadata, task);
            let config_id = config.map_or(first, |c| &c.config_id);
            let generation = Self::generation(control, &task.task_id, config_id);
            let latest = control.runs.iter().rev().find(|r| {
                r.items
                    .iter()
                    .any(|i| i.task_id == task.task_id && i.config_id == *config_id)
            });
            let pause = control
                .scopes
                .iter()
                .find(|s| s.paused && s.task_id == task.task_id && s.config_id == *config_id);
            let run_id = pause
                .and_then(|s| s.run_id.clone())
                .or_else(|| latest.map(|r| r.summary.run_id.clone()));
            let scope = || PredictionScope {
                workflow_id: id.clone(),
                config_id: config_id.to_string(),
            };
            let mut estimate = PredictionEstimate {
                workflow_id: id.clone(),
                total: 0,
                reusable: 0,
                blockers: vec![],
                paused_scope: generation.paused.then(scope),
                run_id: run_id.clone(),
            };
            let mut preparation = Preparation::Prepared;
            let config_digest = config.map(|c| prediction_configuration_digest(&metadata, task, c));
            let model = match config {
                Some(c) => self.model(c).await.ok(),
                None => None,
            };
            let model_digest = model.as_ref().map(|m| blake3::hash(m).to_hex().to_string());
            identities.push((
                id.clone(),
                config_digest.clone(),
                model_digest.clone(),
                generation.clone(),
            ));
            if !task.enabled {
                estimate.blockers.push(PredictionBlocker::Disabled);
                preparation = Preparation::Failed {
                    reason: PredictionBlocker::Disabled,
                };
            } else if generation.paused {
                estimate.blockers.push(PredictionBlocker::Paused);
                preparation = Preparation::Paused { scope: scope() };
            } else if let (Some(model_digest), Some(config_digest), Some(model), Some(spec)) = (
                model_digest,
                config_digest,
                model,
                config.and_then(|c| c.yolo.as_ref()),
            ) {
                let inspection = self.inner.runner.inspect(model).await;
                let compatible = match inspection {
                    Ok(inspection) => inspection.supports(spec),
                    Err(PrelabelFailure::ModelInvalid) => false,
                    Err(error) => return Err(error),
                };
                if !compatible {
                    estimate.blockers.push(PredictionBlocker::ModelIncompatible);
                    preparation = Preparation::Failed {
                        reason: PredictionBlocker::ModelIncompatible,
                    };
                }
                let mut unavailable = 0;
                for record in metadata.images.values() {
                    let state = repo
                        .workflow_polling_state(&record.image_id, metadata.bounding_box_visibility)
                        .await
                        .map_err(|_| PrelabelFailure::Storage)?;
                    if !prelabel_task_eligible(task, &state)
                        || state.workflow_item_seen(&task.task_id, &WorkflowItem::Overview)
                    {
                        continue;
                    }
                    let item = WorkItem {
                        image_id: record.image_id.clone(),
                        image_hash: record.blake3.clone(),
                        task_id: task.task_id.clone(),
                        config_id: config_id.clone(),
                        config_digest: config_digest.clone(),
                        model_digest: model_digest.clone(),
                        generation: generation.clone(),
                        outcome: PrelabelItemOutcome::Pending,
                    };
                    let key = predictions::result_key(&item)?;
                    let modified =
                        files::image_modified(repo, record).map(labello_domain::Timestamp::from);
                    let available = modified.is_some();
                    let reusable = self
                        .retained_response(&metadata.dataset_id, control, &item)
                        .await?
                        .is_some();
                    availability.update(key.as_bytes());
                    if let Some(time) = modified {
                        availability.update(&time.timestamp().to_le_bytes());
                        availability.update(&time.timestamp_subsec_nanos().to_le_bytes());
                    }
                    availability.update(&[available as u8, reusable as u8]);
                    unavailable += u32::from(!available);
                    if reusable {
                        estimate.reusable += 1;
                    } else {
                        if let Some(old) = control.results.get(&key) {
                            retained_bytes = retained_bytes.saturating_sub(old.bytes);
                        } else {
                            additional += 1;
                        }
                        // Even an empty result occupies three bytes on disk ("[]\n").
                        retained_bytes = retained_bytes.saturating_add(3);
                        bytes_blocked |= retained_bytes > self.inner.limits.max_total_result_bytes
                            || self.inner.limits.max_result_bytes < 2;
                    }
                    match state
                        .workflow_preparations
                        .get(&task.task_id)
                        .filter(|p| p.generation_key.as_ref() == Some(&key))
                        .map(|p| p.status)
                    {
                        Some(WorkflowPreparationStatus::Ready) => (),
                        Some(WorkflowPreparationStatus::Failed) => {
                            preparation = Preparation::Failed {
                                reason: PredictionBlocker::GenerationFailed,
                            }
                        }
                        _ if matches!(preparation, Preparation::Prepared) => {
                            preparation = Preparation::Pending
                        }
                        _ => (),
                    }
                    estimate.total += 1;
                    if selection.is_some() {
                        if items.len() < self.inner.limits.max_work_items {
                            items.push(item);
                        } else if !estimate
                            .blockers
                            .contains(&PredictionBlocker::CapacityReached)
                        {
                            estimate.blockers.push(PredictionBlocker::CapacityReached);
                        }
                    }
                }
                if unavailable > 0 {
                    estimate
                        .blockers
                        .push(PredictionBlocker::ImagesUnavailable { count: unavailable });
                }
            } else {
                estimate.blockers.push(PredictionBlocker::ModelUnavailable);
                preparation = Preparation::Failed {
                    reason: PredictionBlocker::ModelUnavailable,
                };
            }
            if control
                .runs
                .iter()
                .any(|r| r.summary.phase == PrelabelRunPhase::Running)
            {
                estimate.blockers.push(PredictionBlocker::JobActive);
            }
            if control.runs.len() >= self.inner.limits.max_retained_runs {
                estimate.blockers.push(PredictionBlocker::CapacityReached);
            }
            workflows.push(PredictionWorkflow {
                workflow_id: id,
                name: task.name.clone(),
                kind: task.annotation_type.to_string(),
                config_id: config_id.to_string(),
                preparation,
                run_id,
                updated_at: pause
                    .and_then(|s| s.updated_at)
                    .or_else(|| latest.map(|r| r.summary.updated_at))
                    .map(|time| time.to_rfc3339()),
            });
            estimates.push(estimate);
        }
        if selection
            .is_some_and(|s| s.workflow_ids.is_empty() || workflows.len() != s.workflow_ids.len())
        {
            return Err(PrelabelFailure::Invalid);
        }
        if selection.is_some() && estimates.iter().all(|e| e.total == 0) {
            for estimate in estimates.iter_mut().filter(|e| e.blockers.is_empty()) {
                estimate.blockers.push(PredictionBlocker::NoEligibleImages);
            }
        }
        for estimate in &mut estimates {
            if self
                .inner
                .limits
                .result_count_exceeded(control.results.len(), additional)
            {
                estimate.blockers.push(PredictionBlocker::ResultLimit {
                    projected: u32::try_from(control.results.len() + additional)
                        .map_err(|_| PrelabelFailure::Limit)?,
                    limit: self.inner.limits.max_retained_results as u32,
                });
            }
            if bytes_blocked {
                estimate.blockers.push(PredictionBlocker::ResultBytesLimit);
            }
        }
        let revision = digest(&(
            &metadata.dataset_id,
            identities,
            &items,
            &estimates,
            availability.finalize().to_hex().as_str(),
        ))?;
        Ok(SelectionPlan {
            workflows,
            estimate: PredictionDryRun {
                workflows: estimates,
                revision,
            },
            items,
        })
    }

    pub async fn predictions(
        &self,
        dataset: &DatasetId,
        repo: &DatasetRepository,
    ) -> Result<Vec<PredictionWorkflow>> {
        let _permit = self.inner.workers.interactive().await?;
        let control = self.lock(dataset).await?;
        Ok(self.selection_plan(&control, repo, None).await?.workflows)
    }

    pub async fn prediction_dry_run(
        &self,
        dataset: &DatasetId,
        repo: &DatasetRepository,
        selection: &PredictionSelection,
    ) -> Result<PredictionDryRun> {
        let _permit = self.inner.workers.interactive().await?;
        let mut control = self.lock(dataset).await?;
        self.prune(dataset, &mut control).await?;
        Ok(self
            .selection_plan(&control, repo, Some(selection))
            .await?
            .estimate)
    }

    pub async fn generate_predictions(
        &self,
        dataset: &DatasetId,
        repo: DatasetRepository,
        creator: UserId,
        request: GeneratePredictions,
    ) -> Result<JobResource> {
        let _permit = self.inner.workers.interactive().await?;
        let mut control = self.lock(dataset).await?;
        self.prune(dataset, &mut control).await?;
        let config = repo
            .load_dataset_config()
            .await
            .map_err(|_| PrelabelFailure::Storage)?;
        if &config.dataset_id != dataset
            || require_role(
                &config.role_assignments,
                dataset,
                &creator,
                DatasetRole::DataAdmin,
            )
            .is_err()
        {
            return Err(PrelabelFailure::RoleDenied);
        }
        let plan = self
            .selection_plan(&control, &repo, Some(&request.selection))
            .await
            .map_err(|e| {
                if e == PrelabelFailure::Invalid {
                    PrelabelFailure::Stale
                } else {
                    e
                }
            })?;
        if plan.estimate.revision != request.revision {
            return Err(PrelabelFailure::Stale);
        }
        if plan
            .estimate
            .workflows
            .iter()
            .any(|e| !e.blockers.is_empty())
            || plan.items.is_empty()
        {
            return Err(PrelabelFailure::NotReady);
        }
        let run_id = uuid::Uuid::now_v7().to_string();
        let timestamp = now();
        let total = plan.items.len();
        let run = Run {
            creator: Some(creator),
            managed: true,
            items: plan.items,
            summary: PrelabelRunSummary {
                run_id: run_id.clone(),
                phase: PrelabelRunPhase::Ready,
                created_at: timestamp,
                updated_at: timestamp,
                total,
                pending: total,
                reusable: plan
                    .estimate
                    .workflows
                    .iter()
                    .map(|e| e.reusable as usize)
                    .sum(),
                ineligible: 0,
                generated: 0,
                empty: 0,
                skipped: 0,
                failed: 0,
                blockers: vec![],
            },
        };
        self.start_locked(dataset, repo, &run_id, false, control, Some(run))
            .await
    }

    pub async fn prediction_jobs(&self) -> Result<Vec<JobResource>> {
        let mut jobs = Vec::new();
        let mut entries = tokio::fs::read_dir(&self.inner.path)
            .await
            .map_err(|_| PrelabelFailure::Storage)?;
        while let Some(entry) = entries
            .next_entry()
            .await
            .map_err(|_| PrelabelFailure::Storage)?
        {
            let dataset = DatasetId::from(entry.file_name().to_string_lossy().into_owned());
            if dataset.validate_path_segment().is_ok()
                && entry
                    .file_type()
                    .await
                    .map_err(|_| PrelabelFailure::Storage)?
                    .is_dir()
            {
                let control = self.lock(&dataset).await?;
                jobs.extend(control.runs.iter().map(|r| r.resource(&dataset)));
            }
        }
        Ok(jobs)
    }
}

impl Run {
    pub(super) fn resource(&self, dataset: &DatasetId) -> JobResource {
        let s = &self.summary;
        let (phase, outcome) = match s.phase {
            PrelabelRunPhase::Ready => (JobPhase::Queued, None),
            PrelabelRunPhase::Running => (JobPhase::Scanning, None),
            PrelabelRunPhase::Completed => (
                JobPhase::Finished,
                Some(if s.failed > 0 {
                    JobOutcome::Failed
                } else if s.skipped > 0 {
                    JobOutcome::InputsChanged
                } else {
                    JobOutcome::Completed
                }),
            ),
            PrelabelRunPhase::Cancelled => (JobPhase::Finished, Some(JobOutcome::Cancelled)),
            PrelabelRunPhase::Interrupted => (JobPhase::Finished, Some(JobOutcome::Interrupted)),
        };
        JobResource {
            created_at_ms: Some(s.created_at.timestamp_millis()),
            id: s.run_id.clone(),
            kind: JobKind::Prelabel,
            dataset: Some(dataset.to_string()),
            creator: self
                .creator
                .as_ref()
                .map(ToString::to_string)
                .unwrap_or_default(),
            phase,
            progress: JobProgress {
                processed: s.total.saturating_sub(s.pending) as u32,
                total: Some(s.total as u32),
            },
            cancelable: outcome.is_none(),
            outcome,
            diagnostics_link: format!("jobs/{}/diagnostics", s.run_id),
            payload: JobPayload::Prelabel {
                generated: s.generated as u32,
                empty: s.empty as u32,
                skipped: s.skipped as u32,
                failed: s.failed as u32,
            },
            recoverable_action: None,
        }
    }
}

//! Frozen conversion selections are committed per image. The private job cursor
//! can lag an event after a crash and is advanced only after checking its identity.
mod plan;
use crate::{
    DatasetRepository, StorageError,
    changes::{Change, ChangeFeed},
    error::{PathIo, StorageResult},
    fsjson,
};
use labello_contract::jobs::*;
use labello_domain::*;
use plan::Plan;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::sync::Mutex;
use uuid::Uuid;

#[derive(Clone)]
pub struct ConversionJobs {
    root: PathBuf,
    gate: Arc<Mutex<()>>,
    feed: ChangeFeed,
    workers: Arc<Mutex<Option<tokio::task::JoinSet<()>>>>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Control {
    pub id: Uuid,
    pub resource: JobResource,
    pub dataset: DatasetId,
    request: ConvertTask,
    operations: Vec<String>,
    operator: UserId,
    created: Timestamp,
}

impl Control {
    fn reserves(&self, input: &ConvertTask) -> bool {
        self.request.dataset_id == input.dataset_id
            && (self.request.destination_task == input.destination_task
                || (self.resource.outcome != Some(JobOutcome::Completed)
                    && self.request.source_task == input.source_task))
    }
}

impl ConversionJobs {
    pub fn new(root: &Path, feed: ChangeFeed) -> Self {
        Self {
            root: root.join(".labello-server/jobs/v1/conversion"),
            gate: Default::default(),
            feed,
            workers: Arc::new(Mutex::new(Some(Default::default()))),
        }
    }

    fn manifest_path(&self, id: Uuid) -> PathBuf {
        self.root.join("manifests").join(format!("{id}.json"))
    }

    fn path(&self, id: Uuid) -> PathBuf {
        self.root.join(format!("{id}.json"))
    }
    pub async fn get(&self, id: Uuid) -> StorageResult<Control> {
        fsjson::read_json(&self.path(id)).await
    }
    pub async fn list(&self) -> StorageResult<Vec<Control>> {
        let mut dir = match tokio::fs::read_dir(&self.root).await {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            r => r.with_path(&self.root)?,
        };
        let mut jobs = Vec::new();
        while let Some(entry) = dir.next_entry().await.with_path(&self.root)? {
            if entry.path().extension().is_some_and(|e| e == "json") {
                jobs.push(fsjson::read_json(&entry.path()).await?);
            }
        }
        Ok(jobs)
    }
    async fn save(&self, job: &Control) -> StorageResult<()> {
        fsjson::write_json_with_notice(
            &self.path(job.id),
            job,
            Some((
                self.feed.clone(),
                Change::JobProgress(
                    job.dataset.clone(),
                    job.id,
                    job.resource.phase,
                    job.resource.progress,
                ),
            )),
        )
        .await
    }

    pub async fn preview(
        &self,
        repo: &DatasetRepository,
        input: &ConvertTask,
        actor: &UserId,
    ) -> StorageResult<ConversionPreview> {
        let _gate = self.gate.lock().await;
        let (_guard, metadata) = repo.config_reader().await?;
        authorize(&metadata, input, actor)?;
        let jobs = self.list().await?;
        let existing = jobs.iter().find(|job| job.reserves(input));
        Ok(self
            .assess(repo, &metadata, input, existing, Uuid::nil())
            .await?
            .0)
    }

    async fn assess(
        &self,
        repo: &DatasetRepository,
        metadata: &DatasetMetadata,
        input: &ConvertTask,
        existing: Option<&Control>,
        id: Uuid,
    ) -> StorageResult<(ConversionPreview, Option<Plan>)> {
        let mut counts = ConversionCounts::default();
        let mut captured = None;
        let mut resume_sequences = Vec::new();
        if let Some(job) = existing {
            if job.request == *input {
                let plan: Plan = fsjson::read_json(&self.manifest_path(job.id)).await?;
                if plan.check_config(metadata).is_err() {
                    counts.record_blocker(ConversionBlockerCode::ConfigurationChanged);
                }
                for (image, selection) in &plan.images {
                    let lock = repo.image_lock(image);
                    let _guard = lock.lock().await;
                    let state = repo.load_image_state(image).await?;
                    resume_sequences.push(state.current_sequence);
                    match plan::observe_image(state, selection, &mut counts) {
                        Err(StorageError::ConversionBlocked(reason)) => {
                            counts.record_blocker(reason);
                            break;
                        }
                        result => result?,
                    }
                }
                captured = Some(plan);
            }
            if job.request != *input
                || job.resource.phase != JobPhase::Finished
                || job.resource.outcome == Some(JobOutcome::Completed)
            {
                counts.record_blocker(ConversionBlockerCode::TaskReserved);
            }
        } else {
            match Plan::capture(repo, metadata, input, id).await {
                Ok((plan, observed)) => {
                    captured = Some(plan);
                    counts = observed;
                }
                Err(StorageError::ConversionBlocked(reason)) => counts.record_blocker(reason),
                Err(e) => return Err(e),
            }
        }
        let workflow = |id: &str| ConversionWorkflow {
            id: id.into(),
            name: metadata
                .task(&TaskId::from(id))
                .map_or_else(|| id.into(), |t| t.name.clone()),
        };
        counts.workflows = Some(ConversionWorkflows {
            source: workflow(&input.source_task),
            destination: workflow(&input.destination_task),
            copied: input.copy_workflow.as_deref().map(workflow),
        });
        // Newly reserved output IDs and event timestamps differ at every capture.
        // Only adopted sets already have durable reservations.
        let images = captured.as_ref().map(|plan| {
            plan.images
                .iter()
                .map(|(image, s)| {
                    (
                        image,
                        s.policy_revision,
                        &s.versions,
                        s.adopted.then_some(&s.set),
                    )
                })
                .collect::<Vec<_>>()
        });
        let bytes = serde_json::to_vec(&(
            input,
            metadata,
            existing.map(|j| &j.resource),
            images,
            resume_sequences,
            &counts,
        ))
        .expect("serializable conversion inputs");
        let revision = blake3::hash(&bytes).to_hex().to_string();
        Ok((ConversionPreview { revision, counts }, captured))
    }

    pub async fn start(
        &self,
        repo: Arc<DatasetRepository>,
        input: ConvertTask,
        revision: &str,
        key: Uuid,
        actor: UserId,
    ) -> StorageResult<JobResource> {
        let _guard = self.gate.lock().await;
        let (_config, metadata) = repo.config_writer().await?;
        authorize(&metadata, &input, &actor)?;
        let operation = blake3::hash(
            &serde_json::to_vec(&(&metadata.dataset_id, &actor, key)).expect("operation identity"),
        )
        .to_hex()
        .to_string();
        let jobs = self.list().await?;
        if let Some(job) = jobs.iter().find(|j| j.operations.contains(&operation)) {
            if job.request != input {
                return Err(conflict(
                    "Operation already used for a different conversion",
                ));
            }
            return Ok(job.resource.clone());
        }
        let id = Uuid::now_v7();
        let existing = jobs.into_iter().find(|j| j.reserves(&input));
        let (preview, plan) = self
            .assess(&repo, &metadata, &input, existing.as_ref(), id)
            .await?;
        if preview.revision != revision {
            return Err(StorageError::StaleConversionRevision);
        }
        let counts = preview.counts;
        if let Some(blocker) = counts.blocker_codes.first() {
            return Err(conflict(blocker.message()));
        }
        let mut workers = self.workers.lock().await;
        let workers = workers
            .as_mut()
            .ok_or_else(|| conflict("Server stopping"))?;
        while workers.try_join_next().is_some() {}
        if workers.len() >= 4 {
            return Err(conflict("Conversion workers busy"));
        }
        let mut job = if let Some(mut job) = existing {
            job.operations.push(operation);
            job.resource.phase = JobPhase::Queued;
            job.resource.outcome = None;
            job
        } else {
            let plan = plan.expect("eligible conversion has a captured plan");
            let resource = JobResource {
                created_at_ms: Some(now().timestamp_millis()),
                id: id.to_string(),
                kind: JobKind::Conversion,
                dataset: Some(input.dataset_id.clone()),
                creator: actor.to_string(),
                phase: JobPhase::Queued,
                progress: JobProgress {
                    processed: 0,
                    total: Some(counts.images),
                },
                cancelable: true,
                outcome: None,
                diagnostics_link: format!("jobs/{id}/diagnostics"),
                payload: JobPayload::Conversion(counts),
                recoverable_action: None,
            };
            fsjson::write_json_atomic(&self.manifest_path(id), &plan).await?;
            Control {
                id,
                resource,
                dataset: metadata.dataset_id.clone(),
                request: input,
                operations: vec![operation],
                operator: actor.clone(),
                created: now(),
            }
        };
        job.resource.cancelable = true;
        job.operator = actor;
        self.save(&job).await?;
        drop(_config);
        #[cfg(test)]
        interrupt_at("queued");
        self.launch(workers, repo, job.id);
        Ok(job.resource)
    }

    pub async fn recover(&self, repo: Arc<DatasetRepository>, id: Uuid) -> StorageResult<()> {
        let mut workers = self.workers.lock().await;
        let workers = workers
            .as_mut()
            .ok_or_else(|| conflict("Server stopping"))?;
        while workers.len() >= 4 {
            workers.join_next().await;
        }
        self.launch(workers, repo, id);
        Ok(())
    }

    fn launch(
        &self,
        workers: &mut tokio::task::JoinSet<()>,
        repo: Arc<DatasetRepository>,
        id: Uuid,
    ) {
        let store = self.clone();
        workers.spawn(async move {
            if let Err(error) = store.run(repo, id).await {
                tracing::error!(event="conversion.worker_failed",job_id=%id,category=error.kind());
            }
        });
    }

    async fn run(&self, repo: Arc<DatasetRepository>, id: Uuid) -> StorageResult<()> {
        let plan: Plan = fsjson::read_json(&self.manifest_path(id)).await?;
        loop {
            let _guard = self.gate.lock().await;
            let mut job = self.get(id).await?;
            if job.resource.phase == JobPhase::Finished {
                return Ok(());
            }
            let result = self.step(&repo, &mut job, &plan).await;
            if let Err(e) = result {
                job.resource.phase = JobPhase::Finished;
                job.resource.outcome = Some(
                    if matches!(
                        e,
                        StorageError::AssignmentConflict(_) | StorageError::ConversionBlocked(_)
                    ) {
                        JobOutcome::InputsChanged
                    } else {
                        JobOutcome::Failed
                    },
                );
                job.resource.cancelable = false;
            }
            #[cfg(test)]
            interrupt_at(match job.resource.phase {
                JobPhase::Scanning => "destination_staged",
                JobPhase::Publishing => "image_written",
                JobPhase::Finished => "destination_enabled",
                _ => "other",
            });
            self.save(&job).await?;
            #[cfg(test)]
            interrupt_at(match job.resource.phase {
                JobPhase::Scanning => "scanning",
                JobPhase::Publishing => "publishing",
                JobPhase::Finished => "finished",
                _ => "other",
            });
            if job.resource.phase == JobPhase::Finished {
                return Ok(());
            }
            drop(_guard);
            tokio::task::yield_now().await;
        }
    }

    async fn step(
        &self,
        repo: &DatasetRepository,
        job: &mut Control,
        plan: &Plan,
    ) -> StorageResult<()> {
        let destination = &plan.destination;
        if job.resource.phase != JobPhase::Queued
            && let Some((image, selection)) =
                plan.images.get(job.resource.progress.processed as usize)
        {
            let (_config, metadata) = repo.config_reader().await?;
            authorize(&metadata, &job.request, &job.operator)?;
            plan.check_staged(&metadata)?;
            let lock = repo.image_lock(image);
            let _guard = lock.lock().await;
            let state = repo.load_image_state(image).await?;
            if plan::needs_publication(&state, selection)? {
                repo.append_payloads_unlocked(
                    image,
                    &Actor {
                        user_id: job.resource.creator.clone().into(),
                        role: DatasetRole::DataAdmin,
                    },
                    vec![EventPayload::ConversionStarted {
                        selection: Box::new(selection.clone()),
                    }],
                )
                .await?;
            }
            job.resource.phase = JobPhase::Publishing;
            job.resource.progress.processed += 1;
            return Ok(());
        }
        let (writer, mut metadata) = repo.config_writer().await?;
        authorize(&metadata, &job.request, &job.operator)?;
        plan.check_config(&metadata)?;
        if job.resource.phase == JobPhase::Queued {
            if metadata.task(&destination.task_id) != Some(destination)
                && metadata.task(&destination.task_id) != Some(&plan.staged_destination())
            {
                if plan.original.is_some() {
                    for (image, selection) in &plan.images {
                        if !selection.adopted {
                            let lock = repo.image_lock(image);
                            let _image = lock.lock().await;
                            plan::needs_publication(
                                &repo.load_image_state(image).await?,
                                selection,
                            )?;
                        }
                    }
                }
                // Freeze destination admission while image selections are published.
                let staged = plan.staged_destination();
                if let Some(task) = metadata
                    .tasks
                    .iter_mut()
                    .find(|t| t.task_id == staged.task_id)
                {
                    *task = staged;
                } else {
                    metadata.tasks.push(staged);
                }
                metadata
                    .pose_templates
                    .insert(destination.task_id.clone(), plan.template.clone());
                writer.commit(&metadata).await?;
            } else {
                fsjson::write_json_atomic(&repo.schema_path(), &repo.schema_bundle()).await?;
            }
            job.resource.phase = JobPhase::Scanning;
            return Ok(());
        }
        plan.check_staged(&metadata)?;
        if metadata.task(&destination.task_id) != Some(destination) {
            if let Some(task) = metadata
                .tasks
                .iter_mut()
                .find(|t| t.task_id == destination.task_id)
            {
                *task = destination.clone();
            } else {
                metadata.tasks.push(destination.clone());
            }
            metadata
                .pose_templates
                .insert(destination.task_id.clone(), plan.template.clone());
            metadata.updated_at = metadata.updated_at.max(job.created);
            writer.commit(&metadata).await?;
        }
        job.resource.phase = JobPhase::Finished;
        job.resource.cancelable = false;
        job.resource.outcome = Some(JobOutcome::Completed);
        Ok(())
    }

    pub async fn shutdown(&self) {
        let workers = self.workers.lock().await.take();
        if let Some(mut workers) = workers {
            while workers.join_next().await.is_some() {}
        }
    }

    pub async fn cancel(&self, id: Uuid) -> StorageResult<JobResource> {
        let _guard = self.gate.lock().await;
        let mut job = self.get(id).await?;
        if job.resource.phase == JobPhase::Finished
            && job.resource.outcome != Some(JobOutcome::Cancelled)
        {
            return Err(conflict("Conversion has already finished"));
        }
        job.resource.phase = JobPhase::Finished;
        job.resource.outcome = Some(JobOutcome::Cancelled);
        job.resource.cancelable = false;
        self.save(&job).await?;
        Ok(job.resource)
    }
}

fn authorize(metadata: &DatasetMetadata, input: &ConvertTask, actor: &UserId) -> StorageResult<()> {
    if metadata.dataset_id.as_str() != input.dataset_id {
        return Err(conflict("Dataset identity changed"));
    }
    require_role(
        &metadata.role_assignments,
        &metadata.dataset_id,
        actor,
        DatasetRole::DataAdmin,
    )?;
    Ok(())
}
fn conflict(message: &str) -> StorageError {
    StorageError::AssignmentConflict(message.into())
}

#[cfg(test)]
fn interrupt_at(point: &str) {
    if std::env::var("LABELLO_TEST_CONVERSION_KILL").as_deref() == Ok(point) {
        std::process::Command::new("kill")
            .args(["-KILL", &std::process::id().to_string()])
            .status()
            .unwrap();
        panic!("test process survived SIGKILL");
    }
}

#[cfg(test)]
#[tokio::test]
async fn conversion_shutdown_closes_admission_before_waiting_for_workers() {
    let jobs = ConversionJobs::new(Path::new("."), ChangeFeed::default());
    let admission = jobs.workers.clone();
    let (reported, closed) = tokio::sync::oneshot::channel();
    jobs.workers
        .lock()
        .await
        .as_mut()
        .unwrap()
        .spawn(async move {
            reported.send(admission.lock().await.is_none()).unwrap();
        });
    tokio::time::timeout(std::time::Duration::from_secs(2), jobs.shutdown())
        .await
        .expect("admission lock held while waiting for workers");
    assert!(closed.await.unwrap());
}

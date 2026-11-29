use crate::{
    ApiState,
    error::{ApiError, ApiResult},
};
use labello_contract::jobs::{JobOutcome, JobPhase};
use labello_domain::{DatasetMetadata, UserId};
use labello_storage::ingest_jobs::IngestControl;
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Default)]
pub(crate) struct Workers {
    stopping: bool,
    handles: HashMap<Uuid, tokio::task::JoinHandle<()>>,
}

impl ApiState {
    pub(crate) async fn start_ingest(
        &self,
        metadata: DatasetMetadata,
        creator: UserId,
        operation: Option<Uuid>,
    ) -> ApiResult<IngestControl> {
        let state = self.clone();
        // Admission and worker ownership survive a disconnected HTTP request.
        tokio::spawn(async move {
            let mut workers = state.ingest_workers.lock().await;
            if workers.stopping {
                return Err(ApiError::Conflict("server shutting down".into()));
            }
            let job = state
                .ingest_jobs
                .admit(&metadata, creator, operation)
                .await?;
            workers.handles.retain(|_, task| !task.is_finished());
            if job.phase != JobPhase::Finished && !workers.handles.contains_key(&job.id) {
                state.spawn_ingest(&mut workers, &job)?;
            }
            Ok(job)
        })
        .await
        .map_err(|_| ApiError::Internal("job admission failed".into()))?
    }

    fn spawn_ingest(&self, workers: &mut Workers, job: &IngestControl) -> ApiResult<()> {
        let repo = self.repo(&job.dataset)?;
        let store = self.ingest_jobs.clone();
        let id = job.id;
        let run = store.run(id);
        let dataset = job.dataset.clone();
        tracing::info!(event = "ingest.started", job_id = %id, dataset_id = %dataset, mode = "background");
        workers.handles.insert(
            id,
            tokio::spawn(async move {
                let scan = tokio::spawn(async move { repo.scan_for_job(&run).await }).await;
                let (outcome, report) = match scan {
                    Ok(Ok(report)) => (JobOutcome::Completed, Some(report)),
                    Ok(Err(error)) => {
                        if !matches!(error, labello_storage::StorageError::AssignmentConflict(_)){
                            tracing::error!(event="ingest.failed", job_id=%id,dataset_id=%dataset,error_kind=error.kind());
                        }
                        (JobOutcome::Failed,None)
                    }
                    Err(_) => {
                        tracing::error!(event="ingest.failed",job_id=%id,dataset_id=%dataset,error_kind="background_task");
                        (JobOutcome::Failed,None)
                    }
                };
                if store.finish(id, outcome, report).await.is_err() {
                    tracing::error!(event="ingest.job.finish_failed",job_id=%id);
                } else if outcome == JobOutcome::Completed {
                    tracing::info!(event="ingest.completed",job_id=%id,dataset_id=%dataset,mode="background");
                }
            }),
        );
        Ok(())
    }

    pub async fn recover_ingests(&self) -> ApiResult<()> {
        let mut workers = self.ingest_workers.lock().await;
        for job in self.ingest_jobs.recover().await? {
            if workers.handles.contains_key(&job.id) {
                continue;
            }
            match job.phase {
                JobPhase::Queued | JobPhase::Scanning => self.spawn_ingest(&mut workers, &job)?,
                JobPhase::Publishing | JobPhase::CancelPending => {
                    self.ingest_jobs
                        .finish(job.id, JobOutcome::Interrupted, None)
                        .await?
                }
                JobPhase::Finished => (),
            }
        }
        Ok(())
    }
    pub async fn shutdown_ingests(&self) {
        let mut workers = self.ingest_workers.lock().await;
        workers.stopping = true;
        for (_, task) in workers.handles.drain() {
            let _ = task.await;
        }
    }
}

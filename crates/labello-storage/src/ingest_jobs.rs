//! Ingest control v1. Serialize state transitions across admission, cancellation and publication.
use crate::{
    IngestReport,
    changes::{Change, ChangeFeed},
    error::{PathIo, StorageError, StorageResult},
    fsjson,
};
use labello_contract::jobs::*;
use labello_domain::{DatasetId, DatasetMetadata, DatasetRole, UserId};
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Arc};
use tokio::sync::Mutex;
use uuid::Uuid;

#[derive(Clone)]
pub struct IngestJobs {
    root: PathBuf,
    gate: Arc<Mutex<()>>,
    feed: ChangeFeed,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct IngestControl {
    pub id: Uuid,
    pub dataset: DatasetId,
    pub creator: UserId,
    roots: Vec<String>,
    operation: Option<Uuid>,
    pub phase: JobPhase,
    pub progress: JobProgress,
    pub outcome: Option<JobOutcome>,
    expires_at: Option<std::time::SystemTime>,
    counts: IngestCounts,
    pub report: Option<IngestReport>,
}

fn count(n: usize) -> u32 {
    n.try_into().unwrap_or(u32::MAX)
}

impl IngestControl {
    pub fn resource(&self) -> JobResource {
        JobResource {
            created_at_ms: self
                .id
                .get_timestamp()
                .map(|t| t.to_unix().0 as i64 * 1000 + i64::from(t.to_unix().1 / 1_000_000)),
            id: self.id.to_string(),
            kind: JobKind::Ingest,
            dataset: Some(self.dataset.to_string()),
            creator: self.creator.to_string(),
            phase: self.phase,
            progress: self.progress,
            cancelable: matches!(self.phase, JobPhase::Scanning | JobPhase::Queued),
            outcome: self.outcome,
            diagnostics_link: format!("jobs/{}/diagnostics", self.id),
            recoverable_action: matches!(
                self.outcome,
                Some(JobOutcome::InputsChanged | JobOutcome::Interrupted | JobOutcome::Failed)
            )
            .then_some(RecoveryAction::StartNewScan),
            payload: JobPayload::Ingest(self.counts.clone()),
        }
    }
}

fn conflict(reason: &str) -> StorageError {
    StorageError::AssignmentConflict(reason.into())
}

impl IngestJobs {
    pub fn new(root: &std::path::Path, feed: ChangeFeed) -> Self {
        Self {
            root: root.join(".labello-server/jobs/v1/ingest"),
            gate: Default::default(),
            feed,
        }
    }
    fn path(&self, id: Uuid) -> PathBuf {
        self.root.join(format!("{id}.json"))
    }
    async fn save(&self, control: &IngestControl) -> StorageResult<()> {
        fsjson::write_json_with_notice(
            &self.path(control.id),
            control,
            Some((
                self.feed.clone(),
                Change::JobProgress(
                    control.dataset.clone(),
                    control.id,
                    control.phase,
                    control.progress,
                ),
            )),
        )
        .await
    }
    pub async fn get(&self, id: Uuid) -> StorageResult<IngestControl> {
        let path = self.path(id);
        let job: IngestControl = fsjson::read_json(&path).await?;
        if job
            .expires_at
            .is_some_and(|expiry| expiry <= std::time::SystemTime::now())
        {
            return Err(StorageError::NotFound(path));
        }
        Ok(job)
    }
    pub async fn list(&self) -> StorageResult<Vec<IngestControl>> {
        let _guard = self.gate.lock().await;
        self.list_locked(false).await
    }
    /// Discard unpublished controls before resuming workers from committed records.
    pub async fn recover(&self) -> StorageResult<Vec<IngestControl>> {
        let _guard = self.gate.lock().await;
        self.list_locked(true).await
    }
    async fn list_locked(&self, reclaim_staging: bool) -> StorageResult<Vec<IngestControl>> {
        let mut entries = match tokio::fs::read_dir(&self.root).await {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            result => result.with_path(&self.root)?,
        };
        let mut jobs = Vec::new();
        while let Some(entry) = entries.next_entry().await.with_path(&self.root)? {
            let path = entry.path();
            if reclaim_staging
                && path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .is_some_and(|s| Uuid::try_parse(s).is_ok())
                && path
                    .extension()
                    .and_then(|s| s.to_str())
                    .and_then(|s| s.strip_prefix("tmp-"))
                    .is_some_and(|s| s.len() == 32 && Uuid::try_parse(s).is_ok())
            {
                tokio::fs::remove_file(&path).await.with_path(&path)?;
                fsjson::sync_parent(&path).await?;
                continue;
            }
            if path.extension().is_some_and(|ext| ext == "json") {
                let mut job: IngestControl = fsjson::read_json(&path).await?;
                // Lists and admission need the summary, never legacy path details.
                job.report = None;
                if job
                    .expires_at
                    .is_some_and(|expiry| expiry <= std::time::SystemTime::now())
                {
                    tokio::fs::remove_file(&path).await.with_path(&path)?;
                } else {
                    jobs.push(job)
                }
            }
        }
        Ok(jobs)
    }
    pub async fn admit(
        &self,
        metadata: &DatasetMetadata,
        creator: UserId,
        operation: Option<Uuid>,
    ) -> StorageResult<IngestControl> {
        let _guard = self.gate.lock().await;
        let jobs = self.list_locked(false).await?;
        if operation.is_some()
            && let Some(job) = jobs
                .iter()
                .find(|j| j.operation == operation && j.creator == creator)
        {
            if job.dataset != metadata.dataset_id || job.roots != metadata.image_roots {
                return Err(conflict("operation inputs changed"));
            }
            return Ok(job.clone());
        }
        let active = jobs
            .into_iter()
            .filter(|j| j.phase != JobPhase::Finished)
            .collect::<Vec<_>>();
        if active.len() >= 4 || active.iter().any(|j| j.dataset == metadata.dataset_id) {
            return Err(conflict("ingest already active"));
        }
        let job = IngestControl {
            operation,
            id: Uuid::now_v7(),
            dataset: metadata.dataset_id.clone(),
            creator,
            roots: metadata.image_roots.clone(),
            phase: JobPhase::Queued,
            progress: Default::default(),
            outcome: None,
            expires_at: None,
            counts: Default::default(),
            report: None,
        };
        self.save(&job).await?;
        Ok(job)
    }
    pub async fn cancel(&self, id: Uuid) -> StorageResult<IngestControl> {
        // Keep the transition lock through rename even if the HTTP request disconnects.
        let store = self.clone();
        tokio::spawn(async move { store.request_cancel(id).await })
            .await
            .map_err(|_| StorageError::BackgroundTask("ingest cancellation".into()))?
    }

    async fn request_cancel(&self, id: Uuid) -> StorageResult<IngestControl> {
        let _guard = self.gate.lock().await;
        let mut job = self.get(id).await?;
        match job.phase {
            JobPhase::Queued | JobPhase::Scanning => {
                job.phase = JobPhase::CancelPending;
                self.save(&job).await?;
            }
            JobPhase::CancelPending => (),
            JobPhase::Finished if job.outcome == Some(JobOutcome::Cancelled) => (),
            _ => return Err(conflict("job cannot be cancelled")),
        }
        Ok(job)
    }
    pub fn run(&self, id: Uuid) -> IngestRun {
        IngestRun {
            store: self.clone(),
            id,
        }
    }
    pub async fn finish(
        &self,
        id: Uuid,
        outcome: JobOutcome,
        report: Option<IngestReport>,
    ) -> StorageResult<()> {
        let _guard = self.gate.lock().await;
        let mut job = self.get(id).await?;
        if job.phase == JobPhase::Finished {
            return Ok(());
        }
        job.outcome = Some(match (job.phase, outcome) {
            (JobPhase::CancelPending, _) => JobOutcome::Cancelled,
            // A failed directory sync can leave the new index visible.
            (JobPhase::Publishing, JobOutcome::Failed) => JobOutcome::Interrupted,
            _ => outcome,
        });
        job.phase = JobPhase::Finished;
        job.expires_at =
            Some(std::time::SystemTime::now() + std::time::Duration::from_secs(30 * 24 * 3600));
        if let Some(mut report) = report {
            job.counts = IngestCounts {
                new_images: count(report.new_images),
                duplicate_files: count(report.duplicate_files.len()),
                changed_paths: count(report.changed_paths.len()),
                unreadable: count(report.unreadable_files.len()),
                detached_images: count(report.detached_images),
                restored_images: count(report.restored_images),
            };
            report.duplicate_files.truncate(100);
            report.changed_paths.truncate(100);
            report.unreadable_files.truncate(100);
            job.report = Some(report);
        }
        self.save(&job).await
    }
}

pub struct IngestRun {
    store: IngestJobs,
    id: Uuid,
}
impl IngestRun {
    pub(crate) async fn validate_inputs(&self, metadata: &DatasetMetadata) -> StorageResult<()> {
        let job = self.store.get(self.id).await?;
        if !matches!(job.phase, JobPhase::Queued | JobPhase::Scanning) {
            return Err(conflict("scan stopped"));
        }
        labello_domain::require_role(
            &metadata.role_assignments,
            &metadata.dataset_id,
            &job.creator,
            DatasetRole::DataAdmin,
        )?;
        if metadata.image_roots != job.roots || metadata.dataset_id != job.dataset {
            self.store
                .finish(self.id, JobOutcome::InputsChanged, None)
                .await?;
            return Err(conflict("ingest inputs changed"));
        }
        Ok(())
    }
    pub(crate) async fn checkpoint(
        &self,
        processed: usize,
        total: usize,
        publishing: bool,
    ) -> StorageResult<()> {
        let _guard = self.store.gate.lock().await;
        let mut job = self.store.get(self.id).await?;
        if !matches!(job.phase, JobPhase::Queued | JobPhase::Scanning) {
            return Err(conflict("scan stopped"));
        }
        job.phase = if publishing {
            JobPhase::Publishing
        } else {
            JobPhase::Scanning
        };
        job.progress = JobProgress {
            processed: count(processed),
            total: Some(count(total)),
        };
        self.store.save(&job).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn recovery_discards_synced_unpublished_report_then_expires_committed_control() {
        let root = tempfile::tempdir().unwrap();
        let store = IngestJobs::new(root.path(), Default::default());
        let meta = DatasetMetadata::new("ds".into(), "test", labello_domain::now());
        let mut job = store.admit(&meta, "creator".into(), None).await.unwrap();
        store.run(job.id).checkpoint(3, 3, true).await.unwrap();
        job.phase = JobPhase::Finished;
        job.outcome = Some(JobOutcome::Completed);
        job.report = Some(IngestReport {
            new_images: 3,
            ..Default::default()
        });
        let path = store.path(job.id);
        let staged = fsjson::stage_bytes(&path, &serde_json::to_vec(&job).unwrap())
            .await
            .unwrap();
        drop(store);

        let restarted = IngestJobs::new(root.path(), Default::default());
        assert_eq!(
            restarted.recover().await.unwrap()[0].phase,
            JobPhase::Publishing
        );
        assert!(!staged.exists());
        restarted
            .finish(job.id, JobOutcome::Interrupted, None)
            .await
            .unwrap();
        let mut interrupted = restarted.get(job.id).await.unwrap();
        assert!(interrupted.report.is_none());
        interrupted.expires_at = Some(std::time::UNIX_EPOCH);
        restarted.save(&interrupted).await.unwrap();
        assert!(restarted.recover().await.unwrap().is_empty());
        assert_eq!(std::fs::read_dir(&restarted.root).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn ingest_activity_matches_web_contract_fixture() {
        let root = tempfile::tempdir().unwrap();
        let store = IngestJobs::new(root.path(), Default::default());
        let meta = DatasetMetadata::new("ds".into(), "test", labello_domain::now());
        let mut job = store.admit(&meta, "creator".into(), None).await.unwrap();
        store.run(job.id).checkpoint(2, 5, false).await.unwrap();
        job = store.get(job.id).await.unwrap();
        job.id = Uuid::nil();
        let event = labello_contract::SessionEvent::JobProgress {
            dataset_id: job.dataset.to_string(),
            job_id: job.id.to_string(),
            phase: job.phase,
            progress: job.progress,
        };
        let sample = serde_json::json!({"job": job.resource(), "event": event});
        let recorded: serde_json::Value = serde_json::from_str(include_str!(
            "../../labello-contract/fixtures/ingest-activity.json"
        ))
        .unwrap();
        assert_eq!(sample, recorded);
    }

    #[tokio::test]
    async fn admission_cancel_and_publish_are_serialized_across_retries() {
        let root = tempfile::tempdir().unwrap();
        let feed = ChangeFeed::default();
        let mut notices = feed.subscribe();
        let store = IngestJobs::new(root.path(), feed);
        let meta = DatasetMetadata::new("ds".into(), "test", labello_domain::now());
        let operation = Some(Uuid::new_v4());
        let (first, retry) = tokio::join!(
            store.admit(&meta, "a".into(), operation),
            store.admit(&meta, "a".into(), operation)
        );
        let id = first.unwrap().id;
        assert_eq!(retry.unwrap().id, id);
        assert!(store.admit(&meta, "b".into(), None).await.is_err());
        let run = store.run(id);
        run.checkpoint(32, 64, false).await.unwrap();
        let (publish, cancel) = tokio::join!(run.checkpoint(64, 64, true), store.cancel(id));
        assert_ne!(publish.is_ok(), cancel.is_ok());
        let (phase, outcome) = if publish.is_ok() {
            (JobPhase::Publishing, JobOutcome::Completed)
        } else {
            (JobPhase::CancelPending, JobOutcome::Cancelled)
        };
        store.finish(id, JobOutcome::Completed, None).await.unwrap();
        for expected in [
            JobPhase::Queued,
            JobPhase::Scanning,
            phase,
            JobPhase::Finished,
        ] {
            assert!(
                matches!(notices.recv().await.unwrap(),Change::JobProgress(_,job,actual,_) if id==job && actual==expected)
            );
        }
        let restarted = IngestJobs::new(root.path(), Default::default());
        let mut job = restarted.get(id).await.unwrap();
        assert_eq!(job.outcome, Some(outcome));
        job.expires_at = Some(std::time::UNIX_EPOCH);
        restarted.save(&job).await.unwrap();
        assert!(matches!(
            restarted.get(id).await,
            Err(StorageError::NotFound(_))
        ));
        assert!(restarted.list().await.unwrap().is_empty());
        assert!(!restarted.path(id).exists());
    }

    #[tokio::test]
    async fn pending_cancel_prevents_index_publication() {
        let root = tempfile::tempdir().unwrap();
        let store = IngestJobs::new(root.path(), Default::default());
        let meta = DatasetMetadata::new("ds".into(), "test", labello_domain::now());
        let id = store.admit(&meta, "a".into(), None).await.unwrap().id;
        assert_eq!(
            store.cancel(id).await.unwrap().phase,
            JobPhase::CancelPending
        );
        assert!(store.run(id).checkpoint(1, 1, true).await.is_err());
        store.finish(id, JobOutcome::Failed, None).await.unwrap();
        assert_eq!(
            store.cancel(id).await.unwrap().outcome,
            Some(JobOutcome::Cancelled)
        );
    }
}

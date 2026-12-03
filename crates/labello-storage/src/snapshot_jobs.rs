//! Version 1 snapshot controls bind one operation to one immutable destination.
use crate::{
    DatasetRepository, StorageError,
    changes::{Change, ChangeFeed},
    error::{PathIo, StorageResult},
    fsjson,
};
use labello_contract::jobs::*;
use labello_domain::{DatasetId, UserId};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::sync::Mutex;
use uuid::Uuid;

#[derive(Clone)]
pub struct SnapshotJobs {
    root: PathBuf,
    gate: Arc<Mutex<()>>,
    feed: ChangeFeed,
    workers: Arc<Mutex<Option<tokio::task::JoinSet<()>>>>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct SnapshotControl {
    pub id: Uuid,
    pub dataset: DatasetId,
    operation_digest: [u8; 32],
    pub resource: JobResource,
}
impl SnapshotJobs {
    pub fn new(root: &Path, feed: ChangeFeed) -> Self {
        Self {
            root: root.join(".labello-server/jobs/v1/snapshot"),
            gate: Default::default(),
            workers: Arc::new(Mutex::new(Some(tokio::task::JoinSet::new()))),
            feed,
        }
    }
    fn path(&self, id: Uuid) -> PathBuf {
        self.root.join(format!("{id}.json"))
    }
    pub async fn get(&self, id: Uuid) -> StorageResult<SnapshotControl> {
        fsjson::read_json(&self.path(id)).await
    }
    pub async fn list(&self) -> StorageResult<Vec<SnapshotControl>> {
        let mut entries = match tokio::fs::read_dir(&self.root).await {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            result => result.with_path(&self.root)?,
        };
        let mut jobs = Vec::new();
        while let Some(entry) = entries.next_entry().await.with_path(&self.root)? {
            if entry.path().extension().is_some_and(|x| x == "json") {
                jobs.push(fsjson::read_json(&entry.path()).await?);
            }
        }
        Ok(jobs)
    }
    async fn save(&self, job: &SnapshotControl) -> StorageResult<()> {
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
    pub async fn admit(
        &self,
        dataset: DatasetId,
        creator: UserId,
        key: Uuid,
        repo: Arc<DatasetRepository>,
    ) -> StorageResult<JobResource> {
        let store = self.clone();
        tokio::spawn(async move { store.admit_worker(dataset, creator, key, repo).await })
            .await
            .map_err(|_| StorageError::BackgroundTask("snapshot admission".into()))?
    }
    async fn admit_worker(
        &self,
        dataset: DatasetId,
        creator: UserId,
        key: Uuid,
        repo: Arc<DatasetRepository>,
    ) -> StorageResult<JobResource> {
        let _guard = self.gate.lock().await;
        let binding =
            serde_json::to_vec(&(&dataset, &creator, key)).expect("serializable identifiers");
        let hash = blake3::derive_key("labello snapshot operation v1", &binding);
        let jobs = self.list().await?;
        if let Some(job) = jobs.iter().find(|j| j.operation_digest == hash) {
            return Ok(job.resource.clone());
        }
        let id = Uuid::now_v7();
        let mut workers = self.workers.lock().await;
        let workers = workers
            .as_mut()
            .ok_or_else(|| StorageError::AssignmentConflict("server stopping".into()))?;
        while workers.try_join_next().is_some() {}
        if workers.len() >= 4 {
            return Err(StorageError::AssignmentConflict(
                "snapshot workers busy".into(),
            ));
        }
        if jobs
            .iter()
            .any(|j| j.dataset == dataset && j.resource.phase != JobPhase::Finished)
        {
            return Err(StorageError::AssignmentConflict("snapshot active".into()));
        }
        let job = SnapshotControl {
            operation_digest: hash,
            id,
            dataset: dataset.clone(),
            resource: JobResource {
                created_at_ms: Some(labello_domain::now().timestamp_millis()),
                id: id.to_string(),
                kind: JobKind::Snapshot,
                dataset: Some(dataset.to_string()),
                creator: creator.to_string(),
                phase: JobPhase::Queued,
                progress: Default::default(),
                cancelable: true,
                outcome: None,
                diagnostics_link: format!("jobs/{id}/diagnostics"),
                payload: JobPayload::Snapshot {
                    snapshot_id: id.to_string(),
                },
                recoverable_action: None,
            },
        };
        self.save(&job).await?;
        let store = self.clone();
        workers.spawn(async move {
            let result = repo.snapshot_for_job(id, &store).await;
            if store
                .finish(
                    id,
                    if result.is_ok() || repo.recover_snapshot(id).await.unwrap_or(false) {
                        JobOutcome::Completed
                    } else {
                        JobOutcome::Failed
                    },
                )
                .await
                .is_err()
            {
                tracing::error!(event="snapshot.finish_failed",job_id=%id);
            }
        });
        Ok(job.resource)
    }
    pub async fn shutdown(&self) {
        let workers = self.workers.lock().await.take();
        if let Some(mut workers) = workers {
            while workers.join_next().await.is_some() {}
        }
    }
    pub async fn cancel(&self, id: Uuid) -> StorageResult<SnapshotControl> {
        let _guard = self.gate.lock().await;
        let mut j = self.get(id).await?;
        match j.resource.phase {
            JobPhase::Scanning | JobPhase::Queued => {
                j.resource.phase = JobPhase::CancelPending;
                j.resource.cancelable = false;
                self.save(&j).await?;
            }
            JobPhase::CancelPending => (),
            JobPhase::Finished if j.resource.outcome == Some(JobOutcome::Cancelled) => (),
            _ => {
                return Err(StorageError::AssignmentConflict(
                    "snapshot publication already started".into(),
                ));
            }
        }
        Ok(j)
    }
    pub(crate) async fn checkpoint(
        &self,
        id: Uuid,
        processed: usize,
        total: usize,
        publishing: bool,
    ) -> StorageResult<()> {
        let _guard = self.gate.lock().await;
        let mut j = self.get(id).await?;
        if j.resource.phase == JobPhase::CancelPending {
            return Err(StorageError::AssignmentConflict(
                "snapshot cancelled".into(),
            ));
        }
        j.resource.phase = if publishing {
            JobPhase::Publishing
        } else {
            JobPhase::Scanning
        };
        j.resource.cancelable = !publishing;
        j.resource.progress = JobProgress {
            processed: processed.try_into().unwrap_or(u32::MAX),
            total: Some(total.try_into().unwrap_or(u32::MAX)),
        };
        self.save(&j).await
    }
    pub async fn finish(&self, id: Uuid, outcome: JobOutcome) -> StorageResult<()> {
        let _guard = self.gate.lock().await;
        let mut j = self.get(id).await?;
        j.resource.outcome = Some(if j.resource.phase == JobPhase::CancelPending {
            JobOutcome::Cancelled
        } else {
            outcome
        });
        j.resource.phase = JobPhase::Finished;
        j.resource.cancelable = false;
        self.save(&j).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn archive_contains_exact_manifest_members_and_recovery_recognizes_publication() {
        use std::io::Read;
        let root = tempfile::tempdir().unwrap();
        let repo = Arc::new(DatasetRepository::new(root.path().join("ds")));
        repo.initialize(labello_domain::DatasetMetadata::new(
            "ds".into(),
            "Dataset",
            labello_domain::now(),
        ))
        .await
        .unwrap();
        let jobs = SnapshotJobs::new(root.path(), Default::default());
        let key = Uuid::new_v4();
        let job = jobs
            .admit("ds".into(), "owner".into(), key, repo.clone())
            .await
            .unwrap();
        jobs.shutdown().await;
        let id = Uuid::parse_str(&job.id).unwrap();
        assert!(repo.recover_snapshot(id).await.unwrap());
        let restarted = SnapshotJobs::new(root.path(), Default::default());
        assert_eq!(
            restarted
                .admit("ds".into(), "owner".into(), key, repo.clone())
                .await
                .unwrap()
                .id,
            job.id
        );
        let manifest = repo.snapshot_manifest(&job.id).await.unwrap();
        let mut bytes = Vec::new();
        repo.write_snapshot_archive(&job.id, &manifest, &mut bytes)
            .unwrap();
        let mut archive = tar::Archive::new(bytes.as_slice());
        let mut seen = std::collections::BTreeSet::new();
        for entry in archive.entries().unwrap() {
            let mut entry = entry.unwrap();
            let name = entry.path().unwrap().to_str().unwrap().to_owned();
            let mut payload = Vec::new();
            entry.read_to_end(&mut payload).unwrap();
            assert_eq!(payload, repo.snapshot_file(&job.id, &name).await.unwrap());
            assert!(seen.insert(name));
        }
        assert_eq!(seen.len(), manifest.files.len() + 1);
        assert!(seen.contains("manifest.json"));
    }
}

#[cfg(test)]
mod cancellation {
    use super::*;
    #[tokio::test]
    async fn cancel_fences_directory_publication_and_retry_returns_terminal_job() {
        let root = tempfile::tempdir().unwrap();
        let repo = Arc::new(DatasetRepository::new(root.path().join("ds")));
        repo.initialize(labello_domain::DatasetMetadata::new(
            "ds".into(),
            "Dataset",
            labello_domain::now(),
        ))
        .await
        .unwrap();
        let jobs = SnapshotJobs::new(root.path(), Default::default());
        let lock = repo.review_config_lock.write().await;
        let key = Uuid::new_v4();
        let job = jobs
            .admit("ds".into(), "creator".into(), key, repo.clone())
            .await
            .unwrap();
        let id = Uuid::parse_str(&job.id).unwrap();
        assert_eq!(
            jobs.cancel(id).await.unwrap().resource.phase,
            JobPhase::CancelPending
        );
        drop(lock);
        jobs.shutdown().await;
        assert_eq!(
            jobs.get(id).await.unwrap().resource.outcome,
            Some(JobOutcome::Cancelled)
        );
        assert!(repo.list_snapshots().await.unwrap().is_empty());
        assert_eq!(
            jobs.admit("ds".into(), "creator".into(), key, repo.clone())
                .await
                .unwrap()
                .id,
            job.id
        );
    }
}

//! Model execution and private job control. Published workflow preparations are
//! durable events; retained inference results remain disposable accelerators.
use crate::{
    DatasetRepository,
    fsjson::{read_json, write_json_atomic},
};
use labello_domain::*;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
    sync::Arc,
};
use tokio::sync::{Mutex, OwnedMutexGuard, watch};

mod admission;
mod display;
mod files;
pub(crate) use display::DisplayControl;
mod predictions;
mod runs;
mod scope;
mod selection;
#[cfg(test)]
mod tests;
#[cfg(test)]
pub(crate) use tests::{prepared_command_dataset, signed_fixture_evidence};
mod workflow;
pub use predictions::AcceptanceGuard;

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum PrelabelFailure {
    #[error("dataset administration permission is required")]
    RoleDenied,
    #[error("invalid prelabel configuration or model contract")]
    Invalid,
    #[error("prelabel data is unavailable")]
    Storage,
    #[error("prelabel resource limit reached")]
    Limit,
    #[error("prelabel workers are busy; retry later")]
    Busy,
    #[error("prelabel generation was reset or its model/workflow changed; refresh hints")]
    Stale,
    #[error("prelabel generation is paused; a dataset administrator can resume it")]
    Paused,
    #[error("model execution failed or exceeded its resource limit")]
    Inference,
    #[error("model file is missing, unreadable, or outside the configured models directory")]
    ModelUnavailable,
    #[error("file is not a supported, self-contained ONNX model")]
    ModelInvalid,
    #[error("prelabel run is not ready for this action; check remaining workflows again")]
    NotReady,
    #[error("prelabel run was not found")]
    NotFound,
}
type Result<T> = std::result::Result<T, PrelabelFailure>;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct PrelabelLimits {
    pub max_concurrent_inferences: usize,
    pub max_work_items: usize,
    pub max_retained_runs: usize,
    pub max_retained_results: usize,
    pub max_result_bytes: usize,
    pub max_total_result_bytes: u64,
    pub retention_seconds: u64,
}
impl Default for PrelabelLimits {
    fn default() -> Self {
        Self {
            max_concurrent_inferences: 1,
            max_work_items: 100_000,
            max_retained_runs: 16,
            max_retained_results: 100_000,
            max_result_bytes: 8 * 1024 * 1024,
            max_total_result_bytes: 2 * 1024 * 1024 * 1024,
            retention_seconds: 7 * 24 * 3600,
        }
    }
}
impl PrelabelLimits {
    fn result_count_exceeded(&self, existing: usize, additional: usize) -> bool {
        additional > 0 && existing.saturating_add(additional) > self.max_retained_results
    }

    fn validate(&self) -> Result<()> {
        if self.max_concurrent_inferences == 0
            || self.max_concurrent_inferences > 8
            || self.max_work_items == 0
            || self.max_work_items > 1_000_000
            || self.max_retained_runs == 0
            || self.max_retained_runs > 64
            || self.max_retained_results == 0
            || self.max_retained_results > 1_000_000
            || self.max_result_bytes == 0
            || self.max_result_bytes > 32 * 1024 * 1024
            || self.max_total_result_bytes < self.max_result_bytes as u64
            || self.retention_seconds == 0
            || self.retention_seconds > 90 * 24 * 3600
        {
            return Err(PrelabelFailure::Invalid);
        }
        Ok(())
    }
}

pub type InferenceFuture = Pin<Box<dyn Future<Output = Result<PrelabelInferenceResult>> + Send>>;
pub type ModelInspectionFuture =
    Pin<Box<dyn Future<Output = Result<PrelabelModelInspection>> + Send>>;
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum InferenceOwner {
    Interactive { dataset: DatasetId, user: UserId },
    Batch { dataset: DatasetId, run: String },
}

pub trait PrelabelRunner: Send + Sync {
    fn inspect(&self, model: Vec<u8>) -> ModelInspectionFuture;
    fn release(&self, _owner: &InferenceOwner) {}
    fn shutdown(&self) {}
    /// Implementations must bound execution time/memory and terminate on future cancellation.
    fn infer(
        &self,
        owner: InferenceOwner,
        model: Vec<u8>,
        image: Vec<u8>,
        config: PrelabelConfig,
        task: TaskDefinition,
    ) -> InferenceFuture;
}

#[derive(Clone)]
pub struct PrelabelService {
    inner: Arc<Inner>,
}
struct Inner {
    feed: Arc<parking_lot::RwLock<Option<crate::changes::ChangeFeed>>>,
    _root: std::fs::File,
    path: PathBuf,
    models: std::fs::File,
    limits: PrelabelLimits,
    runner: Arc<dyn PrelabelRunner>,
    workers: admission::Admission,
    datasets: Mutex<BTreeMap<DatasetId, Arc<Mutex<Control>>>>,
    running: Mutex<BTreeMap<String, watch::Sender<bool>>>,
    managed_sync: Mutex<BTreeMap<DatasetId, (std::time::Instant, String)>>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Control {
    version: u32,
    key: [u8; 32],
    generation: u64,
    scopes: Vec<ScopeControl>,
    runs: Vec<Run>,
    results: BTreeMap<String, CachedResult>,
}
impl Default for Control {
    fn default() -> Self {
        let mut key = [0; 32];
        key[..16].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
        key[16..].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
        Self {
            version: 1,
            key,
            generation: 0,
            scopes: Vec::new(),
            runs: Vec::new(),
            results: BTreeMap::new(),
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct ScopeControl {
    #[serde(default)]
    updated_at: Option<Timestamp>,
    #[serde(default)]
    run_id: Option<String>,
    task_id: TaskId,
    config_id: PrelabelConfigId,
    generation: u64,
    paused: bool,
}
#[derive(Clone, Serialize, Deserialize)]
struct CachedResult {
    #[serde(default = "server_cpu")]
    execution: PrelabelExecutionKind,
    task_id: TaskId,
    config_id: PrelabelConfigId,
    created_at: Timestamp,
    bytes: u64,
    empty: bool,
}
#[derive(Clone, Serialize, Deserialize)]
struct Run {
    #[serde(default)]
    creator: Option<UserId>,
    summary: PrelabelRunSummary,
    items: Vec<WorkItem>,
    #[serde(default)]
    managed: bool,
}
#[derive(Clone, Serialize, Deserialize)]
struct WorkItem {
    image_id: ImageId,
    image_hash: String,
    task_id: TaskId,
    config_id: PrelabelConfigId,
    config_digest: String,
    model_digest: String,
    generation: PrelabelGeneration,
    outcome: PrelabelItemOutcome,
}

impl PrelabelService {
    pub fn with_change_feed(self, feed: crate::changes::ChangeFeed) -> Self {
        *self.inner.feed.write() = Some(feed);
        self
    }

    pub async fn new(
        root: &Path,
        models: &Path,
        limits: PrelabelLimits,
        runner: Arc<dyn PrelabelRunner>,
    ) -> Result<Self> {
        limits.validate()?;
        let (root, path) = files::private_root(root)?;
        let models = std::fs::File::open(models).map_err(|_| PrelabelFailure::Invalid)?;
        if !models
            .metadata()
            .map_err(|_| PrelabelFailure::Storage)?
            .is_dir()
        {
            return Err(PrelabelFailure::Invalid);
        }
        Ok(Self {
            inner: Arc::new(Inner {
                feed: Default::default(),
                _root: root,
                path,
                models,
                workers: admission::Admission::new(limits.max_concurrent_inferences),
                limits,
                runner,
                datasets: Mutex::new(BTreeMap::new()),
                running: Mutex::new(BTreeMap::new()),
                managed_sync: Mutex::new(BTreeMap::new()),
            }),
        })
    }

    fn directory(&self, dataset: &DatasetId) -> Result<PathBuf> {
        dataset
            .validate_path_segment()
            .map_err(|_| PrelabelFailure::Invalid)?;
        let directory = self.inner.path.join(dataset.as_str());
        files::ensure_private_directory(&directory)?;
        Ok(directory)
    }

    async fn lock(&self, dataset: &DatasetId) -> Result<OwnedMutexGuard<Control>> {
        let mut datasets = self.inner.datasets.lock().await;
        if !datasets.contains_key(dataset) {
            let directory = self.directory(dataset)?;
            let path = directory.join("control.json");
            let mut control = if path.try_exists().map_err(|_| PrelabelFailure::Storage)? {
                read_json::<Control>(&path)
                    .await
                    .map_err(|_| PrelabelFailure::Storage)?
            } else {
                Control::default()
            };
            if control.version != 1 {
                return Err(PrelabelFailure::Storage);
            }
            for run in &mut control.runs {
                if run.summary.phase == PrelabelRunPhase::Running {
                    run.summary.phase = PrelabelRunPhase::Interrupted;
                    run.summary.updated_at = now();
                }
            }
            self.publish_control(dataset, &mut control, None).await?;
            self.cleanup_files(dataset, &control).await?;
            datasets.insert(dataset.clone(), Arc::new(Mutex::new(control)));
        }
        let lock = Arc::clone(&datasets[dataset]);
        drop(datasets);
        Ok(lock.lock_owned().await)
    }

    async fn commit(&self, dataset: &DatasetId, guard: &mut Control, next: Control) -> Result<()> {
        self.publish_control(dataset, guard, Some(next)).await
    }

    async fn publish_control(
        &self,
        dataset: &DatasetId,
        current: &mut Control,
        replacement: Option<Control>,
    ) -> Result<()> {
        let directory = self.directory(dataset)?;
        let path = directory.join("control.json");
        let parent = tokio::fs::File::open(directory)
            .await
            .map_err(|_| PrelabelFailure::Storage)?
            .into_std()
            .await;
        let staged = crate::fsjson::stage_json(&path, replacement.as_ref().unwrap_or(current))
            .await
            .map_err(|_| PrelabelFailure::Storage)?;

        // The rename and installation must execute in one poll under the caller's
        // control lock (and assignment admission lock for a scope change). A
        // detached rename could otherwise outlive either guard on cancellation.
        std::fs::rename(staged, path).map_err(|_| PrelabelFailure::Storage)?;
        let previous = replacement.map(|next| std::mem::replace(current, next));
        if let Some(feed) = self.inner.feed.read().as_ref() {
            feed.publish(crate::changes::Change::DatasetJobs(dataset.clone()));
            if let Some(previous) = previous {
                for run in &current.runs {
                    if previous.runs.iter().any(|old| old.summary == run.summary) {
                        continue;
                    }
                    // Older managed IDs still receive the dataset-level notice.
                    if let Ok(id) = uuid::Uuid::parse_str(&run.summary.run_id) {
                        let job = run.resource(dataset);
                        feed.publish(crate::changes::Change::JobProgress(
                            dataset.clone(),
                            id,
                            job.phase,
                            job.progress,
                        ));
                    }
                }
            }
        }
        // Once visible, even an unsuccessful directory sync must leave the
        // cache on the new generation. Finish the sync if the waiter goes away.
        tokio::task::spawn_blocking(move || parent.sync_all())
            .await
            .map_err(|_| PrelabelFailure::Storage)?
            .map_err(|_| PrelabelFailure::Storage)
    }

    fn generation(
        control: &Control,
        task: &TaskId,
        config: &PrelabelConfigId,
    ) -> PrelabelGeneration {
        Self::scope_generation(control.generation, &control.scopes, task, config)
    }

    fn scope_generation(
        generation: u64,
        scopes: &[ScopeControl],
        task: &TaskId,
        config: &PrelabelConfigId,
    ) -> PrelabelGeneration {
        let scope = scopes
            .iter()
            .find(|s| &s.task_id == task && &s.config_id == config);
        PrelabelGeneration {
            generation,
            scope_generation: scope.map_or(0, |s| s.generation),
            paused: scope.is_some_and(|s| s.paused),
        }
    }

    async fn model(&self, config: &PrelabelConfig) -> Result<Vec<u8>> {
        if !matches!(config.execution, PrelabelExecution::ServerSide { .. }) {
            return Err(PrelabelFailure::ModelInvalid);
        }
        config.validate().map_err(|_| PrelabelFailure::Invalid)?;
        let model = self.model_file(&config.model.location)?;
        if config
            .yolo
            .as_ref()
            .and_then(|spec| spec.model_digest.as_ref())
            .is_some_and(|digest| blake3::hash(&model).to_hex().as_str() != digest)
        {
            return Err(PrelabelFailure::Stale);
        }
        Ok(model)
    }

    fn model_file(&self, location: &str) -> Result<Vec<u8>> {
        ModelSpec::validate_location(location).map_err(|_| PrelabelFailure::Invalid)?;
        files::read_beneath(&self.inner.models, Path::new(location), 256 * 1024 * 1024).map_err(
            |error| match error {
                PrelabelFailure::Limit => error,
                _ => PrelabelFailure::ModelUnavailable,
            },
        )
    }

    /// An unsaved filename can be checked before a class mapping or configuration exists.
    pub async fn inspect_model(&self, location: &str) -> Result<PrelabelModelInspection> {
        let _permit = self.inner.workers.interactive().await?;
        self.inner.runner.inspect(self.model_file(location)?).await
    }

    pub async fn shutdown(&self) {
        self.inner.runner.shutdown();
        for cancel in self.inner.running.lock().await.values() {
            let _ = cancel.send(true);
        }
    }

    async fn cleanup_files(&self, dataset: &DatasetId, control: &Control) -> Result<()> {
        let directory = self.directory(dataset)?;
        let mut entries = tokio::fs::read_dir(&directory)
            .await
            .map_err(|_| PrelabelFailure::Storage)?;
        while let Some(entry) = entries
            .next_entry()
            .await
            .map_err(|_| PrelabelFailure::Storage)?
        {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("result-")
                && !control
                    .results
                    .keys()
                    .any(|key| name == format!("result-{key}.json"))
            {
                tokio::fs::remove_file(entry.path())
                    .await
                    .map_err(|_| PrelabelFailure::Storage)?;
            }
        }
        Ok(())
    }

    async fn prune(&self, dataset: &DatasetId, control: &mut Control) -> Result<()> {
        let cutoff = now() - std::time::Duration::from_secs(self.inner.limits.retention_seconds);
        if !control
            .results
            .values()
            .any(|result| result.created_at < cutoff)
            && !control.runs.iter().any(|run| {
                run.summary.updated_at < cutoff && run.summary.phase != PrelabelRunPhase::Running
            })
        {
            return Ok(());
        }
        let mut next = control.clone();
        next.results.retain(|_, result| result.created_at >= cutoff);
        next.runs.retain(|run| {
            run.summary.updated_at >= cutoff || run.summary.phase == PrelabelRunPhase::Running
        });
        self.commit(dataset, control, next).await?;
        self.cleanup_files(dataset, control).await
    }
}

fn digest<T: Serialize>(value: &T) -> Result<String> {
    Ok(
        blake3::hash(&serde_json::to_vec(value).map_err(|_| PrelabelFailure::Invalid)?)
            .to_hex()
            .to_string(),
    )
}
fn configuration<'a>(
    metadata: &'a DatasetMetadata,
    task_id: &TaskId,
    config_id: &PrelabelConfigId,
) -> Result<(&'a TaskDefinition, &'a PrelabelConfig, String)> {
    let task = metadata.task(task_id).ok_or(PrelabelFailure::Invalid)?;
    let config = metadata
        .prelabel_configs
        .iter()
        .find(|c| &c.config_id == config_id)
        .ok_or(PrelabelFailure::Invalid)?;
    config
        .validate_for_task(task)
        .map_err(|_| PrelabelFailure::Invalid)?;
    Ok((
        task,
        config,
        prediction_configuration_digest(metadata, task, config),
    ))
}

fn server_cpu() -> PrelabelExecutionKind {
    PrelabelExecutionKind::ServerCpu
}

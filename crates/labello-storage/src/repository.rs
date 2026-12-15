use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Component, Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use labello_domain::{
    ARTIFACT_MIGRATION_JOURNAL_VERSION, ArtifactMigrationFile, ArtifactMigrationJournal,
    ArtifactMigrationKind, ArtifactMigrationPhase, DatasetConfig, DatasetMetadata, DatasetSnapshot,
    EventLogEntry, EventPayload, ImageId, ImageRecord, ImageState, ImagesIndex, ImportId,
    ImportManifest, KeybindingSet, LEGACY_SCHEMA_VERSION, MigrationRecord, SCHEMA_VERSION,
    SnapshotFileEntry, SnapshotImportEntry, TaskId, UserId, labello_schema_bundle, now,
    rebuild_state,
};
use parking_lot::Mutex;
#[cfg(test)]
use tokio::sync::Notify;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::{Mutex as AsyncMutex, RwLock as AsyncRwLock},
};

use crate::{
    completion_projection::TaskCompletionCache,
    error::{PathIo, PathJson, PathTomlEncode, StorageError, StorageResult},
    fsjson::{
        create_dir_all_synced, read_current_json, read_json, read_schema_version, write_json_atomic,
    },
    fstoml::{read_current_toml, read_toml, write_toml_atomic},
    paths,
    stats::StatsCache,
};

mod artifact_migration;
mod cache;
mod config;
mod events;
mod explorer;
mod export;
mod layout;
mod locks;
mod ordered;
mod snapshots;
mod timeline;
mod v4;
pub use v4::{PoseMappingChoice, ReplayReport};

use cache::AssignmentAvailabilityCache;
#[cfg(test)]
use config::extract_image_count_hint;
pub(crate) use events::stats_relevant_event;

#[cfg(test)]
type LastClaimedImages = BTreeMap<(UserId, TaskId, &'static str), ImageId>;

#[derive(Clone, Debug)]
pub struct DatasetRepository {
    publication: Option<(crate::changes::ChangeFeed, labello_domain::DatasetId)>,
    pub(crate) prediction_display: Arc<Mutex<Option<crate::prelabel::DisplayControl>>>,
    pub(crate) display_focuses: Arc<crate::assignment::DisplayFocuses>,
    pub(crate) progress: Arc<Mutex<crate::progress::Cache>>,
    root: Arc<PathBuf>,
    ordered: Arc<ordered::Cache>,
    explorer_cache: Arc<Mutex<BTreeMap<ImageId, explorer::ImageExplorerSummary>>>,
    pub(crate) review_history_cache: Arc<crate::review_history::ReviewHistoryCache>,
    locks: Arc<Mutex<BTreeMap<ImageId, Arc<AsyncMutex<()>>>>>,
    pub(crate) ingest_lock: Arc<AsyncMutex<()>>,
    migration_lock: Arc<AsyncMutex<()>>,
    pub(crate) review_config_lock: Arc<AsyncRwLock<()>>,
    migration_complete: Arc<AtomicBool>,
    v4_active: Arc<AtomicBool>,
    current_schema_published: Arc<AtomicBool>,
    pub(crate) images_index_cache: Arc<AsyncRwLock<Option<Arc<ImagesIndex>>>>,
    workflow_dataset: Arc<AsyncMutex<Option<config::WorkflowDataset>>>,
    pub(crate) polling_images:
        Arc<Mutex<BTreeMap<ImageId, Arc<crate::assignment::polling::PollingImage>>>>,
    pub(crate) presence_cache: Arc<AsyncMutex<Option<crate::assignment::presence::CachedPresence>>>,
    #[cfg(test)]
    pub(crate) last_claimed_images: Arc<Mutex<LastClaimedImages>>,
    pub(crate) queue_activity: Arc<Mutex<QueueActivity>>,
    pub(crate) scheduled_claims: Arc<AtomicU64>,
    pub(crate) assignment_claim_lock: Arc<AsyncMutex<()>>,
    pub(crate) stats_cache: Arc<StatsCache>,
    pub(crate) scoring: Arc<AsyncMutex<Option<crate::stats::focus::FocusHistory>>>,
    pub(crate) task_completion_cache: Arc<TaskCompletionCache>,
    pub(crate) assignment_availability_cache: Arc<AssignmentAvailabilityCache>,
    #[cfg(test)]
    pub(crate) migration_config_captured: Arc<Mutex<Option<Arc<Notify>>>>,
    #[cfg(test)]
    migration_failure: Arc<Mutex<Option<ArtifactMigrationPhase>>>,
    #[cfg(test)]
    image_state_loads: Arc<AtomicU64>,
    #[cfg(test)]
    event_loads: Arc<AtomicU64>,
    #[cfg(test)]
    images_index_loads: Arc<AtomicU64>,
    #[cfg(test)]
    pub(crate) completion_commit_pause: Arc<AsyncMutex<Option<Arc<CompletionCommitPause>>>>,
    #[cfg(test)]
    pub(crate) fail_state_cache_write_after_completion: Arc<AtomicBool>,
}

#[cfg(test)]
#[derive(Debug, Default)]
pub(crate) struct CompletionCommitPause {
    pub(crate) started: Notify,
    pub(crate) resume: Notify,
}

/// Session-level measurements are advisory and deliberately absent from event history.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct QueueActivity {
    pub followed: u32,
    pub stayed: u32,
    pub displaced: u32,
}

impl DatasetRepository {
    pub fn queue_activity(&self) -> QueueActivity {
        *self.queue_activity.lock()
    }

    pub fn record_suggestion_response(&self, followed: bool) {
        let mut activity = self.queue_activity.lock();
        let count = if followed {
            &mut activity.followed
        } else {
            &mut activity.stayed
        };
        *count = count.saturating_add(1);
    }

    pub fn with_change_feed(
        mut self,
        feed: crate::changes::ChangeFeed,
        dataset: labello_domain::DatasetId,
    ) -> Self {
        self.publication = Some((feed, dataset));
        self
    }

    pub(crate) fn defer_dataset_notice(&mut self) -> Option<crate::changes::BatchNotice> {
        let (feed, dataset) = self.publication.as_mut()?;
        Some(crate::changes::BatchNotice::collect(feed, dataset.clone()))
    }

    pub(crate) fn check_publication_identity(
        &self,
        dataset: &labello_domain::DatasetId,
    ) -> StorageResult<()> {
        if self
            .publication
            .as_ref()
            .is_some_and(|(_, id)| id != dataset)
        {
            return Err(StorageError::NotFound(self.dataset_path()));
        }
        Ok(())
    }

    pub(crate) fn notice(&self) -> crate::fsjson::Notice {
        self.publication.as_ref().map(|(feed, dataset)| {
            (
                feed.clone(),
                crate::changes::Change::Dataset(dataset.clone()),
            )
        })
    }

    pub(crate) fn progress_notice(
        &self,
        kind: crate::progress::Dirty,
    ) -> crate::fsjson::Publication {
        crate::fsjson::Publication {
            notice: self.notice(),
            progress: Some(crate::progress::Invalidation(self.progress.clone(), kind)),
        }
    }

    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            publication: None,
            prediction_display: Default::default(),
            display_focuses: Default::default(),
            progress: Default::default(),
            root: Arc::new(root.into()),
            ordered: Arc::default(),
            explorer_cache: Arc::default(),
            review_history_cache: Arc::default(),
            locks: Arc::new(Mutex::new(BTreeMap::new())),
            ingest_lock: Default::default(),
            migration_lock: Arc::new(AsyncMutex::new(())),
            review_config_lock: Arc::new(AsyncRwLock::new(())),
            migration_complete: Arc::new(AtomicBool::new(false)),
            v4_active: Arc::default(),
            current_schema_published: Arc::new(AtomicBool::new(false)),
            images_index_cache: Arc::new(AsyncRwLock::new(None)),
            presence_cache: Arc::default(),
            workflow_dataset: Arc::default(),
            polling_images: Arc::default(),
            #[cfg(test)]
            last_claimed_images: Default::default(),
            queue_activity: Default::default(),
            scheduled_claims: Default::default(),
            assignment_claim_lock: Arc::default(),
            stats_cache: Arc::new(StatsCache::default()),
            scoring: Arc::default(),
            task_completion_cache: Arc::new(TaskCompletionCache::default()),
            assignment_availability_cache: Arc::new(AssignmentAvailabilityCache::default()),
            #[cfg(test)]
            migration_config_captured: Arc::new(Mutex::new(None)),
            #[cfg(test)]
            migration_failure: Arc::new(Mutex::new(None)),
            #[cfg(test)]
            image_state_loads: Arc::new(AtomicU64::new(0)),
            #[cfg(test)]
            event_loads: Arc::new(AtomicU64::new(0)),
            #[cfg(test)]
            images_index_loads: Arc::new(AtomicU64::new(0)),
            #[cfg(test)]
            completion_commit_pause: Arc::new(AsyncMutex::new(None)),
            #[cfg(test)]
            fail_state_cache_write_after_completion: Arc::new(AtomicBool::new(false)),
        }
    }
}

#[cfg(test)]
mod tests;

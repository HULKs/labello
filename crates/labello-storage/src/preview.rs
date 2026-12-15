//! Disposable, authorized-by-caller image representations. Originals remain authoritative.

use crate::DatasetRepository;
use labello_domain::ImageRecord;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{Arc, Mutex, Weak},
};
use tokio::sync::{Mutex as AsyncMutex, OwnedSemaphorePermit, Semaphore};

mod codec;
mod disk;

pub const MAX_ENCODED_PREVIEW_BYTES: usize = 16 * 1024 * 1024;
const POLICY: &str = "preview-v1/triangle-native-depth-then-rgba8/no-orientation/no-color-conversion/first-frame/alpha-exact";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PreviewProfile {
    StandardV1,
    DataSaverV1,
    ThumbnailV1,
}

impl PreviewProfile {
    pub fn max_edge(self) -> u32 {
        match self {
            Self::StandardV1 => 1600,
            Self::DataSaverV1 => 1280,
            Self::ThumbnailV1 => 256,
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::StandardV1 => "standard_v1",
            Self::DataSaverV1 => "data_saver_v1",
            Self::ThumbnailV1 => "thumbnail_v1",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviewConfig {
    pub max_source_bytes: u64,
    pub max_pixels: u64,
    pub max_decoded_bytes: u64,
    pub workers: usize,
    pub cache_bytes: u64,
    pub cache_entries: usize,
}

impl Default for PreviewConfig {
    fn default() -> Self {
        Self {
            max_source_bytes: 64 * 1024 * 1024,
            max_pixels: 32_000_000,
            max_decoded_bytes: 256 * 1024 * 1024,
            workers: 2,
            cache_bytes: 2 * 1024 * 1024 * 1024,
            cache_entries: 4096,
        }
    }
}

impl PreviewConfig {
    pub fn validate(&self) -> Result<(), PreviewError> {
        if self.max_source_bytes == 0
            || self.max_source_bytes > 512 * 1024 * 1024
            || self.max_pixels == 0
            || self.max_pixels > 100_000_000
            || self.max_decoded_bytes == 0
            || self.max_decoded_bytes > 1024 * 1024 * 1024
            || !(1..=8).contains(&self.workers)
            || self.cache_bytes == 0
            || self.cache_bytes > 1024 * 1024 * 1024 * 1024
            || !(1..=16_384).contains(&self.cache_entries)
        {
            return Err(PreviewError::Configuration);
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum PreviewError {
    #[error("invalid preview limits")]
    Configuration,
    #[error("preview source exceeds configured limits")]
    SourceLimit,
    #[error("preview decoder exceeds configured limits")]
    DecoderLimit,
    #[error("preview workers are busy")]
    Busy,
    #[error("preview cache quota is exhausted")]
    Quota,
    #[error("preview source changed; reconcile the image index")]
    SourceChanged,
    #[error("preview source is unavailable or unsupported")]
    Source,
    #[error("preview cache is unavailable")]
    Cache,
    #[error("preview decoding failed")]
    Decode,
    #[error("preview encoding failed")]
    Encode,
}

#[derive(Clone, Debug)]
pub struct EncodedPreview {
    pub profile: PreviewProfile,
    pub width: u32,
    pub height: u32,
    pub original_width: u32,
    pub original_height: u32,
    pub webp: Vec<u8>,
}

#[derive(Clone, Debug)]
struct RgbaPreview {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

#[derive(Clone)]
pub struct PreviewCache {
    inner: Arc<Inner>,
}
struct Inner {
    root: PathBuf,
    config: PreviewConfig,
    workers: Arc<Semaphore>,
    thumbnail_workers: Arc<Semaphore>,
    foreground_requests: Arc<Semaphore>,
    thumbnail_requests: Arc<Semaphore>,
    flights: Mutex<BTreeMap<String, Weak<AsyncMutex<()>>>>,
    disk: Mutex<disk::CacheState>,
    hashes: parking_lot::Mutex<BTreeMap<String, Vec<u8>>>,
    #[cfg(test)]
    generations: std::sync::atomic::AtomicUsize,
}

impl Inner {
    fn remember_hash(&self, key: &str, image: image::DynamicImage) -> Vec<u8> {
        let small = image.thumbnail(32, 32).into_rgba8();
        let hash =
            thumbhash::rgba_to_thumb_hash(small.width() as usize, small.height() as usize, &small);
        let mut hashes = self.hashes.lock();
        // Keep compact hashes beyond the much larger WebP working set.
        if hashes.len() >= self.config.cache_entries * 4 {
            hashes.pop_first();
        }
        hashes.insert(key.to_owned(), hash.clone());
        hash
    }
}

impl PreviewCache {
    /// One cache root belongs to one live service. The process lock is acquired lazily.
    pub fn new(root: impl Into<PathBuf>, config: PreviewConfig) -> Result<Self, PreviewError> {
        config.validate()?;
        Ok(Self {
            inner: Arc::new(Inner {
                root: root.into(),
                workers: Arc::new(Semaphore::new(config.workers)),
                thumbnail_workers: Arc::new(Semaphore::new(
                    config.workers.saturating_sub(1).max(1),
                )),
                foreground_requests: Arc::new(Semaphore::new(config.workers * 16)),
                thumbnail_requests: Arc::new(Semaphore::new(config.workers * 16)),
                config,
                flights: Mutex::new(BTreeMap::new()),
                hashes: Default::default(),
                disk: Mutex::new(disk::CacheState::default()),
                #[cfg(test)]
                generations: std::sync::atomic::AtomicUsize::new(0),
            }),
        })
    }

    // Bound waiting callers separately so a gallery cannot consume foreground
    // admission. Permits stay with started blocking work even after cancellation.
    fn admit(&self, thumbnail: bool) -> Result<OwnedSemaphorePermit, PreviewError> {
        let requests = if thumbnail {
            &self.inner.thumbnail_requests
        } else {
            &self.inner.foreground_requests
        };
        requests
            .clone()
            .try_acquire_owned()
            .map_err(|_| PreviewError::Busy)
    }

    async fn worker(&self) -> Result<OwnedSemaphorePermit, PreviewError> {
        self.inner
            .workers
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| PreviewError::Busy)
    }

    pub async fn get(
        &self,
        repo: &DatasetRepository,
        record: &ImageRecord,
        profile: PreviewProfile,
    ) -> Result<EncodedPreview, PreviewError> {
        let thumbnail = profile == PreviewProfile::ThumbnailV1;
        let admission = self.admit(thumbnail)?;
        let key = cache_key(repo, record, profile);
        let flight = {
            let mut flights = self.inner.flights.lock().map_err(|_| PreviewError::Cache)?;
            flights.retain(|_, value| value.strong_count() != 0);
            if let Some(flight) = flights.get(&key).and_then(Weak::upgrade) {
                flight
            } else {
                let flight = Arc::new(AsyncMutex::new(()));
                flights.insert(key.clone(), Arc::downgrade(&flight));
                flight
            }
        };
        let guard = flight.lock_owned().await;
        let thumbnail_permit = if thumbnail {
            Some(
                self.inner
                    .thumbnail_workers
                    .clone()
                    .acquire_owned()
                    .await
                    .map_err(|_| PreviewError::Busy)?,
            )
        } else {
            None
        };
        let permit = self.worker().await?;
        let inner = self.inner.clone();
        let repo_root = repo.root().to_path_buf();
        let record = record.clone();
        // Once started, a cancelled caller leaves one bounded worker to finish or
        // clean up publication. Its flight and worker permits remain held.
        tokio::task::spawn_blocking(move || {
            let (_guard, _permit, _thumbnail, _admission) =
                (guard, permit, thumbnail_permit, admission);
            let source = codec::source_bytes(&repo_root, &record, &inner.config)?;
            let cached = {
                let mut disk = inner.disk.lock().map_err(|_| PreviewError::Cache)?;
                disk.initialize(&inner.root, &inner.config)?;
                disk.read(&inner.root, &key, profile, &record)?
            };
            let preview = if let Some(preview) = cached {
                if thumbnail
                    && !inner.hashes.lock().contains_key(&key)
                    && let Ok(image) =
                        image::load_from_memory_with_format(&preview.webp, image::ImageFormat::WebP)
                {
                    inner.remember_hash(&key, image);
                }
                preview
            } else {
                let rgba = codec::resize(&source, &record, profile.max_edge(), &inner.config)?;
                let webp = codec::encode(&rgba, profile)?;
                let preview = EncodedPreview {
                    profile,
                    width: rgba.width,
                    height: rgba.height,
                    original_width: record.width,
                    original_height: record.height,
                    webp,
                };
                if thumbnail
                    && !inner.hashes.lock().contains_key(&key)
                    && let Some(pixels) =
                        image::RgbaImage::from_raw(rgba.width, rgba.height, rgba.rgba)
                {
                    inner.remember_hash(&key, image::DynamicImage::ImageRgba8(pixels));
                }
                let mut disk = inner.disk.lock().map_err(|_| PreviewError::Cache)?;
                disk.publish(&inner.root, &inner.config, &key, &preview)?;
                #[cfg(test)]
                inner
                    .generations
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                preview
            };
            Ok(preview)
        })
        .await
        .map_err(|_| PreviewError::Encode)?
    }

    /// Populate one thumbnail and its hash using the same codec, source
    /// verification, single-flight and quota limits as a foreground request.
    /// Drop speculative work immediately if a gallery or editor needs capacity.
    pub async fn warm_thumbnail(&self, repo: &DatasetRepository, record: &ImageRecord) -> bool {
        let inner = &self.inner;
        if inner.workers.available_permits() < 2
            || inner.thumbnail_requests.available_permits() != inner.config.workers * 16
            || inner.thumbnail_workers.available_permits() == 0
        {
            return false;
        }
        let profile = PreviewProfile::ThumbnailV1;
        if !inner
            .hashes
            .lock()
            .contains_key(&cache_key(repo, record, profile))
        {
            let _ = self.get(repo, record, profile).await;
        }
        true
    }

    /// Fill a seek-bound page without encoding WebPs. Yield the thumbnail lane
    /// after every source so an editor or scrolling grid never waits for a page.
    pub async fn prepare_thumb_hashes(
        &self,
        repo: &DatasetRepository,
        records: Vec<ImageRecord>,
    ) -> BTreeMap<String, Vec<u8>> {
        let mut hashes = BTreeMap::new();
        for record in records.into_iter().take(100) {
            let Ok(admission) = self.admit(true) else {
                break;
            };
            let Ok(background) = self.inner.thumbnail_workers.clone().acquire_owned().await else {
                break;
            };
            let Ok(worker) = self.worker().await else {
                break;
            };
            let root = repo.root().to_path_buf();
            let profile = PreviewProfile::ThumbnailV1;
            let key = cache_key(repo, &record, profile);
            let inner = self.inner.clone();
            let hash = tokio::task::spawn_blocking(move || {
                let _permits = (admission, background, worker);
                let source = codec::source_bytes(&root, &record, &inner.config).ok()?;
                let hit = inner.hashes.lock().get(&key).cloned();
                let hash = hit.or_else(|| {
                    // After restart a verified disk thumbnail can spare a full source decode.
                    let cached = inner
                        .disk
                        .lock()
                        .ok()?
                        .read(&inner.root, &key, profile, &record)
                        .ok()
                        .flatten();
                    let image = cached
                        .and_then(|preview| {
                            image::load_from_memory_with_format(
                                &preview.webp,
                                image::ImageFormat::WebP,
                            )
                            .ok()
                        })
                        .or_else(|| {
                            let decoder = codec::decoder(&source, &record, &inner.config).ok()?;
                            image::DynamicImage::from_decoder(decoder).ok()
                        })?;
                    Some(inner.remember_hash(&key, image))
                })?;
                Some((record.image_id.to_string(), hash))
            })
            .await;
            if let Ok(Some((id, hash))) = hash {
                hashes.insert(id, hash);
            }
        }
        hashes
    }

    /// Never queue the catalog behind image decoding. Recheck source identity
    /// even for placeholders, with a separate per-page read budget.
    pub async fn cached_thumb_hashes(
        &self,
        repo: &DatasetRepository,
        records: &[ImageRecord],
    ) -> BTreeMap<String, Vec<u8>> {
        let mut budget = 16_u64 * 1024 * 1024;
        let mut hits = Vec::new();
        for record in records.iter().take(100) {
            if record.byte_size > budget {
                continue;
            }
            let key = cache_key(repo, record, PreviewProfile::ThumbnailV1);
            if let Some(hash) = self.inner.hashes.lock().get(&key).cloned() {
                budget -= record.byte_size;
                hits.push((record.clone(), hash));
            }
        }
        if hits.is_empty() {
            return BTreeMap::new();
        }
        let Ok(background) = self.inner.thumbnail_workers.clone().try_acquire_owned() else {
            return BTreeMap::new();
        };
        let Ok(worker) = self.inner.workers.clone().try_acquire_owned() else {
            return BTreeMap::new();
        };
        let root = repo.root().to_path_buf();
        let mut config = self.inner.config.clone();
        tokio::task::spawn_blocking(move || {
            let (_background, _worker) = (background, worker);
            let max = config.max_source_bytes;
            hits.into_iter()
                .filter_map(|(record, hash)| {
                    config.max_source_bytes = max.min(record.byte_size);
                    codec::source_bytes(&root, &record, &config).ok()?;
                    Some((record.image_id.to_string(), hash))
                })
                .collect()
        })
        .await
        .unwrap_or_default()
    }

    /// Explicit full-detail display only; downloads retain their separate contract.
    pub async fn original_detail(
        &self,
        repo: &DatasetRepository,
        record: &ImageRecord,
    ) -> Result<Vec<u8>, PreviewError> {
        let admission = self.admit(false)?;
        let permit = self.worker().await?;
        let inner = self.inner.clone();
        let root = repo.root().to_path_buf();
        let record = record.clone();
        tokio::task::spawn_blocking(move || {
            let (_permit, _admission) = (permit, admission);
            let source = codec::source_bytes(&root, &record, &inner.config)?;
            // Validate decoder headers and configured allocation/pixel bounds before transfer.
            drop(codec::decoder(&source, &record, &inner.config)?);
            Ok(source)
        })
        .await
        .map_err(|_| PreviewError::Decode)?
    }
}

fn cache_key(repo: &DatasetRepository, record: &ImageRecord, profile: PreviewProfile) -> String {
    let mut hash = blake3::Hasher::new();
    let format = image::ImageFormat::from_path(&record.canonical_path)
        .map(|format| format.to_mime_type())
        .unwrap_or("unsupported");
    for value in [
        POLICY.as_bytes(),
        format.as_bytes(),
        env!("LABELLO_PREVIEW_DEPENDENCIES").as_bytes(),
        repo.root().as_os_str().as_encoded_bytes(),
        record.image_id.as_str().as_bytes(),
        record.blake3.as_bytes(),
        profile.name().as_bytes(),
    ] {
        hash.update(&(value.len() as u64).to_le_bytes());
        hash.update(value);
    }
    hash.finalize().to_hex().to_string()
}

#[cfg(test)]
mod tests;

use super::*;
use image::{ImageBuffer, Rgba};
use std::{fs, sync::atomic::Ordering};

struct Fixture {
    _root: tempfile::TempDir,
    repo: DatasetRepository,
    cache: PreviewCache,
    record: ImageRecord,
}
impl Fixture {
    fn new(width: u32, height: u32, config: PreviewConfig) -> Self {
        let root = tempfile::tempdir().unwrap();
        let repo = DatasetRepository::new(root.path().join("dataset"));
        fs::create_dir_all(repo.root()).unwrap();
        let pixels = ImageBuffer::from_fn(width, height, |x, y| {
            Rgba([
                (x % 251) as u8,
                (y % 241) as u8,
                ((x + y) % 239) as u8,
                if x % 5 == 0 { 0 } else { 255 },
            ])
        });
        pixels.save(repo.root().join("source.png")).unwrap();
        let bytes = fs::read(repo.root().join("source.png")).unwrap();
        let record = ImageRecord {
            image_id: "image".into(),
            blake3: blake3::hash(&bytes).to_hex().to_string(),
            canonical_path: "source.png".into(),
            known_paths: vec!["source.png".into()],
            duplicate_paths: vec![],
            file_name: "source.png".into(),
            byte_size: bytes.len() as u64,
            width,
            height,
            media_type: "image/png".into(),
            source_memberships: None,
        };
        let cache = PreviewCache::new(root.path().join("cache"), config).unwrap();
        Self {
            _root: root,
            repo,
            cache,
            record,
        }
    }
    async fn get(&self, profile: PreviewProfile) -> Result<EncodedPreview, PreviewError> {
        self.cache.get(&self.repo, &self.record, profile).await
    }
    fn generations(&self) -> usize {
        self.cache.inner.generations.load(Ordering::SeqCst)
    }
    fn cache_files(&self) -> Vec<PathBuf> {
        fs::read_dir(&self.cache.inner.root)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.extension().is_some_and(|ext| ext == "preview"))
            .collect()
    }
}

#[tokio::test]
async fn standard_is_exact_legacy_rgba_for_small_portrait_landscape_and_transparent_pixels() {
    for (width, height) in [(19, 11), (17, 1701), (1701, 17)] {
        let fixture = Fixture::new(width, height, PreviewConfig::default());
        let encoded = fixture.get(PreviewProfile::StandardV1).await.unwrap();
        let old = image::open(fixture.repo.root().join("source.png")).unwrap();
        let old = if width.max(height) > 1600 {
            old.resize(1600, 1600, image::imageops::FilterType::Triangle)
        } else {
            old
        };
        let actual = image::load_from_memory_with_format(&encoded.webp, image::ImageFormat::WebP)
            .unwrap()
            .to_rgba8();
        assert_eq!(actual, old.to_rgba8());
        assert_eq!(
            (encoded.original_width, encoded.original_height),
            (width, height)
        );
        assert_eq!((encoded.width, encoded.height), actual.dimensions());
        assert_eq!(
            fixture.get(PreviewProfile::StandardV1).await.unwrap().webp,
            encoded.webp
        );
        assert_eq!(fixture.generations(), 1);
        let saver = fixture.get(PreviewProfile::DataSaverV1).await.unwrap();
        assert!(saver.width.max(saver.height) <= 1280);
        assert!(saver.width <= width && saver.height <= height);
        assert_eq!(
            saver.webp,
            codec::encode(
                &codec::resize(
                    &fs::read(fixture.repo.root().join("source.png")).unwrap(),
                    &fixture.record,
                    1280,
                    &PreviewConfig::default()
                )
                .unwrap(),
                PreviewProfile::DataSaverV1
            )
            .unwrap()
        );
        assert_eq!(fixture.generations(), 2);
    }
}

#[tokio::test]
async fn corruption_regenerates_and_restart_reuses_only_complete_entries() {
    let fixture = Fixture::new(19, 11, PreviewConfig::default());
    let original = fixture.get(PreviewProfile::StandardV1).await.unwrap();
    fs::write(&fixture.cache_files()[0], b"interrupted or corrupt").unwrap();
    assert_eq!(
        fixture.get(PreviewProfile::StandardV1).await.unwrap().webp,
        original.webp
    );
    assert_eq!(fixture.generations(), 2);
    let root = fixture.cache.inner.root.clone();
    let competing = PreviewCache::new(&root, PreviewConfig::default()).unwrap();
    assert_eq!(
        competing
            .get(&fixture.repo, &fixture.record, PreviewProfile::StandardV1)
            .await
            .unwrap_err(),
        PreviewError::Busy
    );
    drop(competing);
    drop(fixture.cache);
    let temporary = root.join(format!(".preview-{}.tmp", uuid::Uuid::new_v4()));
    fs::write(&temporary, b"partial").unwrap();
    let restarted = PreviewCache::new(&root, PreviewConfig::default()).unwrap();
    assert_eq!(
        restarted
            .get(&fixture.repo, &fixture.record, PreviewProfile::StandardV1)
            .await
            .unwrap()
            .webp,
        original.webp
    );
    assert_eq!(restarted.inner.generations.load(Ordering::SeqCst), 0);
    assert!(!temporary.exists());
}

#[tokio::test]
async fn configured_quotas_evict_and_oversized_entry_never_publishes() {
    let fixture = Fixture::new(
        19,
        11,
        PreviewConfig {
            cache_entries: 1,
            ..PreviewConfig::default()
        },
    );
    fixture.get(PreviewProfile::StandardV1).await.unwrap();
    let first = fixture.cache_files()[0].clone();
    fixture.get(PreviewProfile::DataSaverV1).await.unwrap();
    assert!(!first.exists());
    assert_eq!(fixture.cache_files().len(), 1);
    fixture.get(PreviewProfile::StandardV1).await.unwrap();
    assert_eq!(fixture.generations(), 3);
    let tiny = Fixture::new(
        19,
        11,
        PreviewConfig {
            cache_bytes: 1,
            ..PreviewConfig::default()
        },
    );
    assert_eq!(
        tiny.get(PreviewProfile::StandardV1).await.unwrap_err(),
        PreviewError::Quota
    );
    assert!(tiny.cache_files().is_empty());
    assert_eq!(fs::read_dir(&tiny.cache.inner.root).unwrap().count(), 1);
}

#[tokio::test]
async fn cache_hits_revalidate_original_and_dataset_identity() {
    let mut fixture = Fixture::new(19, 11, PreviewConfig::default());
    fixture.get(PreviewProfile::StandardV1).await.unwrap();
    let key = cache_key(&fixture.repo, &fixture.record, PreviewProfile::StandardV1);
    assert_ne!(
        key,
        cache_key(
            &DatasetRepository::new(fixture.repo.root().join("other")),
            &fixture.record,
            PreviewProfile::StandardV1
        )
    );
    fs::write(fixture.repo.root().join("source.png"), b"replaced").unwrap();
    assert_eq!(
        fixture.get(PreviewProfile::StandardV1).await.unwrap_err(),
        PreviewError::SourceChanged
    );
    fs::remove_file(fixture.repo.root().join("source.png")).unwrap();
    assert_eq!(
        fixture.get(PreviewProfile::StandardV1).await.unwrap_err(),
        PreviewError::Source
    );
    fixture.record.canonical_path = "../outside.png".into();
    assert_eq!(
        fixture.get(PreviewProfile::StandardV1).await.unwrap_err(),
        PreviewError::Source
    );
    assert_eq!(fixture.generations(), 1);
}

#[tokio::test]
async fn source_pixel_decoder_and_worker_limits_cover_encoded_and_legacy_paths() {
    for (config, expected) in [
        (
            PreviewConfig {
                max_source_bytes: 1,
                ..PreviewConfig::default()
            },
            PreviewError::SourceLimit,
        ),
        (
            PreviewConfig {
                max_pixels: 1,
                ..PreviewConfig::default()
            },
            PreviewError::SourceLimit,
        ),
        (
            PreviewConfig {
                max_decoded_bytes: 1,
                ..PreviewConfig::default()
            },
            PreviewError::DecoderLimit,
        ),
    ] {
        let fixture = Fixture::new(19, 11, config);
        assert_eq!(
            fixture.get(PreviewProfile::StandardV1).await.unwrap_err(),
            expected
        );
        assert_eq!(fixture.generations(), 0);
    }
    let fixture = Fixture::new(
        19,
        11,
        PreviewConfig {
            workers: 1,
            ..PreviewConfig::default()
        },
    );
    let permit = fixture
        .cache
        .inner
        .foreground_requests
        .clone()
        .acquire_many_owned(16)
        .await
        .unwrap();
    assert_eq!(
        fixture.get(PreviewProfile::StandardV1).await.unwrap_err(),
        PreviewError::Busy
    );
    drop(permit);
    fixture.get(PreviewProfile::StandardV1).await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn simultaneous_identical_requests_coalesce_and_cancelled_waiter_does_not_publish() {
    let fixture = Arc::new(Fixture::new(
        73,
        47,
        PreviewConfig {
            workers: 1,
            ..PreviewConfig::default()
        },
    ));
    let mut tasks = Vec::new();
    for _ in 0..12 {
        let fixture = fixture.clone();
        tasks.push(tokio::spawn(async move {
            fixture.get(PreviewProfile::StandardV1).await.unwrap().webp
        }));
    }
    let expected = tasks.remove(0).await.unwrap();
    for task in tasks {
        assert_eq!(task.await.unwrap(), expected);
    }
    assert_eq!(fixture.generations(), 1);
    let key = cache_key(&fixture.repo, &fixture.record, PreviewProfile::DataSaverV1);
    let flight = Arc::new(AsyncMutex::new(()));
    fixture
        .cache
        .inner
        .flights
        .lock()
        .unwrap()
        .insert(key, Arc::downgrade(&flight));
    let guard = flight.lock().await;
    let waiter_fixture = fixture.clone();
    let waiter = tokio::spawn(async move { waiter_fixture.get(PreviewProfile::DataSaverV1).await });
    tokio::task::yield_now().await;
    waiter.abort();
    assert!(waiter.await.unwrap_err().is_cancelled());
    drop(guard);
    assert_eq!(fixture.generations(), 1);
    fixture.get(PreviewProfile::DataSaverV1).await.unwrap();
    assert_eq!(fixture.generations(), 2);
}

#[cfg(unix)]
#[tokio::test]
async fn source_and_cache_symlinks_are_never_followed() {
    use std::os::unix::fs::symlink;
    let mut fixture = Fixture::new(19, 11, PreviewConfig::default());
    symlink(
        fixture.repo.root().join("source.png"),
        fixture.repo.root().join("alias.png"),
    )
    .unwrap();
    fixture.record.canonical_path = "alias.png".into();
    assert_eq!(
        fixture.get(PreviewProfile::StandardV1).await.unwrap_err(),
        PreviewError::Source
    );
    fixture.record.canonical_path = "source.png".into();
    let outside = fixture._root.path().join("untouched");
    fs::write(&outside, b"private").unwrap();
    fs::create_dir(&fixture.cache.inner.root).unwrap();
    symlink(&outside, fixture.cache.inner.root.join("cache.lock")).unwrap();
    assert_eq!(
        fixture.get(PreviewProfile::StandardV1).await.unwrap_err(),
        PreviewError::Cache
    );
    assert_eq!(fs::read(outside).unwrap(), b"private");
}

#[tokio::test]
async fn unsupported_sources_and_failed_cache_initialization_leave_no_published_entry() {
    let mut fixture = Fixture::new(19, 11, PreviewConfig::default());
    fixture.record.canonical_path = "source.unknown".into();
    fs::rename(
        fixture.repo.root().join("source.png"),
        fixture.repo.root().join("source.unknown"),
    )
    .unwrap();
    assert_eq!(
        fixture.get(PreviewProfile::StandardV1).await.unwrap_err(),
        PreviewError::Source
    );
    assert!(fixture.cache_files().is_empty());
    let fixture = Fixture::new(19, 11, PreviewConfig::default());
    fs::write(&fixture.cache.inner.root, b"unavailable").unwrap();
    assert_eq!(
        fixture.get(PreviewProfile::StandardV1).await.unwrap_err(),
        PreviewError::Cache
    );
    assert_eq!(fs::read(&fixture.cache.inner.root).unwrap(), b"unavailable");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelled_started_worker_retains_permits_and_publishes_atomically() {
    let fixture = Arc::new(Fixture::new(
        73,
        47,
        PreviewConfig {
            workers: 1,
            ..Default::default()
        },
    ));
    // Holding the disk gate lets the real worker finish source validation, then
    // blocks publication while the caller disconnects.
    let disk = fixture.cache.inner.disk.lock().unwrap();
    let worker_fixture = fixture.clone();
    let caller = tokio::spawn(async move { worker_fixture.get(PreviewProfile::ThumbnailV1).await });
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while fixture.cache.inner.workers.available_permits() != 0 {
        assert!(std::time::Instant::now() < deadline);
        std::thread::yield_now();
    }
    caller.abort();
    assert_eq!(fixture.cache.inner.workers.available_permits(), 0);
    assert_eq!(fixture.cache.inner.thumbnail_workers.available_permits(), 0);
    // Opening a different representation while the cancelled worker still owns
    // the only slot must wait, rather than surface a conflict to the browser.
    let mut foreground = Box::pin(fixture.get(PreviewProfile::DataSaverV1));
    assert!(
        std::future::Future::poll(
            foreground.as_mut(),
            &mut std::task::Context::from_waker(std::task::Waker::noop()),
        )
        .is_pending()
    );
    drop(disk);
    assert!(!foreground.await.unwrap().webp.is_empty());
    assert!(caller.await.unwrap_err().is_cancelled());
    let result = fixture.get(PreviewProfile::ThumbnailV1).await.unwrap();
    assert!(!result.webp.is_empty());
    assert_eq!(fixture.generations(), 2);
    assert_eq!(fixture.cache_files().len(), 2);
    assert_eq!(fs::read_dir(&fixture.cache.inner.root).unwrap().count(), 3);
}

#[tokio::test]
async fn standard_preserves_native_sixteen_bit_resize_before_rgba_conversion() {
    let mut fixture = Fixture::new(11, 1701, PreviewConfig::default());
    let pixels = image::ImageBuffer::from_fn(11, 1701, |x, y| {
        image::Luma([((x * 71 + y * 39) % 65536) as u16])
    });
    let path = fixture.repo.root().join("source.png");
    pixels.save(&path).unwrap();
    fixture.record.blake3 = blake3::hash(&fs::read(&path).unwrap()).to_hex().to_string();
    let expected = image::open(path)
        .unwrap()
        .resize(1600, 1600, image::imageops::FilterType::Triangle)
        .to_rgba8();
    let encoded = fixture.get(PreviewProfile::StandardV1).await.unwrap();
    let actual = image::load_from_memory_with_format(&encoded.webp, image::ImageFormat::WebP)
        .unwrap()
        .to_rgba8();
    assert_eq!(actual, expected);
}

#[tokio::test]
async fn standard_preserves_existing_jpeg_orientation_policy() {
    use image::codecs::jpeg::JpegEncoder;
    let mut fixture = Fixture::new(37, 19, PreviewConfig::default());
    let rgb = image::ImageBuffer::from_fn(37, 19, |x, y| {
        image::Rgb([(x * 6) as u8, (y * 11) as u8, 83])
    });
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, 90)
        .encode_image(&rgb)
        .unwrap();
    // Valid EXIF orientation 6 (90 degrees clockwise), which image::open does
    // not apply. Keep the same unrotated coordinate system as stored annotations.
    let exif = b"Exif\0\0II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
    let mut oriented = jpeg[..2].to_vec();
    oriented.extend_from_slice(&[0xff, 0xe1]);
    oriented.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
    oriented.extend_from_slice(exif);
    oriented.extend_from_slice(&jpeg[2..]);
    let source = fixture.repo.root().join("oriented.jpg");
    fs::write(&source, &oriented).unwrap();
    fixture.record.canonical_path = "oriented.jpg".into();
    fixture.record.blake3 = blake3::hash(&oriented).to_hex().to_string();
    let expected = image::open(&source).unwrap().to_rgba8();
    let encoded = fixture.get(PreviewProfile::StandardV1).await.unwrap();
    assert_eq!((encoded.width, encoded.height), (37, 19));
    assert_eq!(
        image::load_from_memory_with_format(&encoded.webp, image::ImageFormat::WebP)
            .unwrap()
            .to_rgba8(),
        expected
    );
}

#[tokio::test]
async fn failed_publication_cleans_temporary_data_and_can_retry() {
    let fixture = Fixture::new(73, 47, PreviewConfig::default());
    fixture.get(PreviewProfile::StandardV1).await.unwrap();
    let blocked = fixture.cache.inner.root.join(format!(
        "{}.preview",
        cache_key(&fixture.repo, &fixture.record, PreviewProfile::DataSaverV1)
    ));
    fs::create_dir(&blocked).unwrap();
    assert_eq!(
        fixture.get(PreviewProfile::DataSaverV1).await.unwrap_err(),
        PreviewError::Cache
    );
    assert!(
        fs::read_dir(&fixture.cache.inner.root)
            .unwrap()
            .all(|entry| !entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .ends_with(".tmp"))
    );
    fs::remove_dir(blocked).unwrap();
    fixture.get(PreviewProfile::DataSaverV1).await.unwrap();
    assert_eq!(fixture.generations(), 2);
}

#[tokio::test]
async fn original_detail_keeps_source_bytes_and_reuses_all_source_and_worker_bounds() {
    let fixture = Fixture::new(19, 11, PreviewConfig::default());
    let source = fs::read(fixture.repo.root().join("source.png")).unwrap();
    assert_eq!(
        fixture
            .cache
            .original_detail(&fixture.repo, &fixture.record)
            .await
            .unwrap(),
        source
    );
    assert!(!fixture.cache.inner.root.exists());
    for config in [
        PreviewConfig {
            max_source_bytes: 1,
            ..Default::default()
        },
        PreviewConfig {
            max_pixels: 1,
            ..Default::default()
        },
        PreviewConfig {
            max_decoded_bytes: 1,
            ..Default::default()
        },
    ] {
        let fixture = Fixture::new(19, 11, config);
        assert!(
            fixture
                .cache
                .original_detail(&fixture.repo, &fixture.record)
                .await
                .is_err()
        );
    }
}

#[tokio::test]
async fn thumbnail_proxy_is_bounded_and_reused_after_restart() {
    let fixture = Fixture::new(1024, 768, PreviewConfig::default());
    let first = fixture.get(PreviewProfile::ThumbnailV1).await.unwrap();
    assert_eq!((first.width, first.height), (256, 192));
    assert_eq!((first.original_width, first.original_height), (1024, 768));
    let pixels =
        image::load_from_memory_with_format(&first.webp, image::ImageFormat::WebP).unwrap();
    assert_eq!((pixels.width(), pixels.height()), (256, 192));
    assert!(first.webp.len() < 256 * 192 * 4);
    assert_eq!(
        fixture.get(PreviewProfile::ThumbnailV1).await.unwrap().webp,
        first.webp
    );
    assert_eq!(fixture.generations(), 1);
    let root = fixture.cache.inner.root.clone();
    drop(fixture.cache);
    let cache = PreviewCache::new(root, PreviewConfig::default()).unwrap();
    assert_eq!(
        cache
            .get(&fixture.repo, &fixture.record, PreviewProfile::ThumbnailV1)
            .await
            .unwrap()
            .webp,
        first.webp
    );
    assert_eq!(cache.inner.generations.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn thumbnail_queue_cannot_block_foreground_admission_or_reserved_worker() {
    let fixture = Fixture::new(73, 47, PreviewConfig::default());
    assert_eq!(fixture.cache.inner.thumbnail_workers.available_permits(), 1);
    let lane = fixture
        .cache
        .inner
        .thumbnail_workers
        .clone()
        .acquire_owned()
        .await
        .unwrap();
    let mut thumbnail = Box::pin(fixture.get(PreviewProfile::ThumbnailV1));
    assert!(
        std::future::Future::poll(
            thumbnail.as_mut(),
            &mut std::task::Context::from_waker(std::task::Waker::noop())
        )
        .is_pending()
    );
    let admission = fixture
        .cache
        .inner
        .thumbnail_requests
        .clone()
        .acquire_many_owned(31)
        .await
        .unwrap();
    assert_eq!(
        fixture.get(PreviewProfile::ThumbnailV1).await.unwrap_err(),
        PreviewError::Busy
    );
    // The saturated background queue does not reject any foreground route.
    fixture.get(PreviewProfile::StandardV1).await.unwrap();
    fixture
        .cache
        .original_detail(&fixture.repo, &fixture.record)
        .await
        .unwrap();
    drop(thumbnail);
    assert_eq!(
        fixture.cache.inner.thumbnail_requests.available_permits(),
        1
    );
    assert_eq!(fixture.generations(), 1);
    drop((lane, admission));
    fixture.get(PreviewProfile::ThumbnailV1).await.unwrap();
    assert_eq!(fixture.generations(), 2);
}

#[tokio::test]
async fn gallery_hash_is_decodable_and_never_served_after_source_replacement() {
    let fixture = Fixture::new(340, 255, PreviewConfig::default());
    let hashes = async || {
        fixture
            .cache
            .cached_thumb_hashes(&fixture.repo, std::slice::from_ref(&fixture.record))
            .await
    };
    assert!(hashes().await.is_empty());
    fixture.get(PreviewProfile::ThumbnailV1).await.unwrap();
    let result = hashes().await;
    let (width, height, rgba) = thumbhash::thumb_hash_to_rgba(&result["image"]).unwrap();
    assert!(width > height);
    assert_eq!(width * height * 4, rgba.len());
    fs::write(fixture.repo.root().join("source.png"), b"replaced").unwrap();
    assert!(hashes().await.is_empty());
}

#[tokio::test]
async fn warming_populates_verified_hashes_and_reserves_foreground_capacity() {
    let f = Fixture::new(12, 8, PreviewConfig::default());
    assert!(f.cache.warm_thumbnail(&f.repo, &f.record).await);
    let hashes = f
        .cache
        .cached_thumb_hashes(&f.repo, std::slice::from_ref(&f.record))
        .await;
    assert!(hashes.contains_key("image"));
    f.get(PreviewProfile::ThumbnailV1).await.unwrap();
    assert_eq!(f.generations(), 1);
    let single = Fixture::new(
        12,
        8,
        PreviewConfig {
            workers: 1,
            ..Default::default()
        },
    );
    assert!(
        !single
            .cache
            .warm_thumbnail(&single.repo, &single.record)
            .await
    );
    assert_eq!(single.generations(), 0);
}

#[tokio::test]
async fn cold_grid_hashes_wait_for_a_busy_thumbnail_and_verify_even_memory_hits() {
    let f = Fixture::new(340, 255, PreviewConfig::default());
    let lane = f
        .cache
        .inner
        .thumbnail_workers
        .clone()
        .acquire_owned()
        .await
        .unwrap();
    let prepare = async || {
        f.cache
            .prepare_thumb_hashes(&f.repo, vec![f.record.clone()])
            .await
    };
    let pending = prepare();
    tokio::pin!(pending);
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(10), &mut pending)
            .await
            .is_err()
    );
    drop(lane);
    let hashes = pending.await;
    assert!(thumbhash::thumb_hash_to_rgba(&hashes["image"]).is_ok());
    assert_eq!(f.generations(), 0);
    assert_eq!(prepare().await, hashes);
    let source = f.repo.root().join("source.png");
    let mut bytes = fs::read(&source).unwrap();
    bytes[10] ^= 1;
    fs::write(source, bytes).unwrap();
    assert!(prepare().await.is_empty());
}

use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Component, Path, PathBuf},
};

use labello_domain::{DatasetMetadata, ImageId, ImageRecord, ImagesIndex};
use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use crate::{
    DatasetRepository,
    error::{PathIo, StorageError, StorageResult},
    paths,
};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestReport {
    pub discovered_files: usize,
    pub new_images: usize,
    pub duplicate_files: Vec<DuplicateImage>,
    pub changed_paths: Vec<ChangedPath>,
    pub unreadable_files: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateImage {
    pub image_id: ImageId,
    pub canonical_path: String,
    pub duplicate_path: String,
    pub blake3: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedPath {
    pub relative_path: String,
    pub previous_blake3: String,
    pub current_blake3: String,
}

impl DatasetRepository {
    pub async fn ingest_images(&self) -> StorageResult<IngestReport> {
        let _guard = self.ingest_lock.lock().await;
        self.ensure_layout().await?;
        self.scan_images(
            self.load_dataset_config().await?,
            self.load_images_index().await?,
            IngestReport::default(),
        )
        .await
    }

    async fn scan_images(
        &self,
        mut metadata: DatasetMetadata,
        mut index: ImagesIndex,
        mut report: IngestReport,
    ) -> StorageResult<IngestReport> {
        let path_to_hash = path_to_hash(index.images_by_hash.values());
        let mut seen_by_hash: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        let mut reconciled_roots = Vec::new();
        let mut preserve_paths = BTreeSet::new();

        for scan_root in self.scan_roots(&metadata).await? {
            if !tokio::fs::try_exists(&scan_root)
                .await
                .with_path(&scan_root)?
            {
                tracing::warn!(
                    event = "ingest.root.unreadable",
                    "configured image root does not exist"
                );
                report
                    .unreadable_files
                    .push(self.relative_path_lossy(&scan_root));
                continue;
            }
            reconciled_roots.push(self.relative_path(&scan_root)?);

            for entry in WalkDir::new(&scan_root)
                .into_iter()
                .filter_map(|entry| {
                    entry
                        .inspect_err(|_| {
                            tracing::warn!(
                                event = "ingest.traversal.failed",
                                "could not traverse an image directory entry"
                            );
                        })
                        .ok()
                })
                .filter(|e| e.file_type().is_file())
            {
                let path = entry.path().to_path_buf();
                let Ok(relative_path) = self.relative_path(&path) else {
                    report.unreadable_files.push(path.display().to_string());
                    continue;
                };
                if !looks_like_image(&path) {
                    continue;
                }
                report.discovered_files += 1;
                match read_image_record(&path, &relative_path).await {
                    Ok((hash, partial)) => {
                        if let Some(previous_hash) = path_to_hash.get(&relative_path)
                            && previous_hash != &hash
                        {
                            report.changed_paths.push(ChangedPath {
                                relative_path: relative_path.clone(),
                                previous_blake3: previous_hash.clone(),
                                current_blake3: hash.clone(),
                            });
                        }
                        seen_by_hash
                            .entry(hash.clone())
                            .or_default()
                            .insert(relative_path.clone());
                        record_discovery(&mut index, partial, &mut report);
                    }
                    Err(error) => {
                        tracing::warn!(
                            event = "ingest.image.unreadable",
                            error_kind = error.kind(),
                            "could not read image"
                        );
                        preserve_paths.insert(relative_path.clone());
                        report.unreadable_files.push(relative_path);
                    }
                }
            }
        }

        for (hash, record) in &mut index.images_by_hash {
            let paths_seen = seen_by_hash.get(hash);
            record.known_paths.retain(|path| {
                !path_in_roots(path, &reconciled_roots)
                    || paths_seen.is_some_and(|paths| paths.contains(path))
                    || preserve_paths.contains(path)
            });
            reconcile_paths(record);
        }
        index
            .images_by_hash
            .retain(|_, record| !record.known_paths.is_empty());

        metadata.images = index
            .images_by_hash
            .values()
            .map(|record| (record.image_id.clone(), record.clone()))
            .collect();
        metadata.updated_at = labello_domain::now();
        self.save_images_index(&index).await?;
        self.save_dataset(&metadata).await?;
        Ok(report)
    }

    async fn checked_upload_path(&self, relative: &str) -> StorageResult<String> {
        let path = self.image_path(relative)?;
        let relative = self.relative_path(&path)?;
        let first = relative.split('/').next().unwrap_or_default();
        if matches!(
            first,
            paths::ANNOTATIONS_DIR
                | paths::USERS_DIR
                | ".labello"
                | paths::DATASET_FILE
                | paths::SCHEMA_FILE
                | paths::IMAGES_INDEX_FILE
        ) {
            return Err(StorageError::OutsideDatasetRoot(path));
        }
        for parent in path
            .ancestors()
            .skip(1)
            .take_while(|parent| *parent != self.root())
        {
            match tokio::fs::symlink_metadata(parent).await {
                Ok(metadata) if metadata.is_symlink() => {
                    return Err(StorageError::OutsideDatasetRoot(path));
                }
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                    return Err(StorageError::Io {
                        path: parent.to_owned(),
                        source: error,
                    });
                }
                _ => {}
            }
        }
        Ok(relative)
    }

    pub async fn publish_uploads<B: AsRef<[u8]> + Send + 'static>(
        &self,
        root: String,
        uploads: Vec<(String, B)>,
        ingest: bool,
    ) -> StorageResult<IngestReport> {
        let mut repo = self.clone();
        tokio::spawn(async move {
            let lock = repo.ingest_lock.clone();
            let _guard = lock.lock().await;
            // Collect commit notices locally until all writes, including the optional
            // scan, finish. A failed directory sync can still make a rename visible.
            let batch = repo.defer_dataset_notice();
            let result = repo.publish_uploads_locked(root, uploads, ingest).await;
            if let Some(batch) = batch {
                batch.finish();
            }
            result
        })
        .await
        .map_err(|error| StorageError::Io {
            path: self.root().to_owned(),
            source: std::io::Error::other(error),
        })?
    }

    async fn publish_uploads_locked<B: AsRef<[u8]>>(
        &self,
        root: String,
        uploads: Vec<(String, B)>,
        ingest: bool,
    ) -> StorageResult<IngestReport> {
        self.safe_relative_root(&root)?;
        let mut files = BTreeMap::new();
        for (path, bytes) in uploads {
            files.insert(self.checked_upload_path(&path).await?, bytes);
        }
        let mut index = self.load_images_index().await?;
        let previous = path_to_hash(index.images_by_hash.values());
        let final_hashes: BTreeMap<_, _> = files
            .iter()
            .map(|(path, bytes)| {
                (
                    path.clone(),
                    blake3::hash(bytes.as_ref()).to_hex().to_string(),
                )
            })
            .collect();
        // Detach changed paths but keep their records available until every
        // destination is known. Even a digest with zero paths here can survive.
        let mut displaced = BTreeSet::new();
        for (hash, record) in &mut index.images_by_hash {
            record
                .known_paths
                .retain(|path| final_hashes.get(path).is_none_or(|next| next == hash));
            reconcile_paths(record);
            if record.known_paths.is_empty() {
                displaced.insert(hash.clone());
            }
        }
        let mut report = IngestReport::default();
        for (relative, bytes) in &files {
            let bytes = bytes.as_ref();
            let hash = &final_hashes[relative];
            let old = previous.get(relative);
            // A known digest can move to a previously unindexed path in this
            // request, even when discovery of entirely new images is deferred.
            if old.is_none() && !displaced.contains(hash) {
                continue;
            }
            if old == Some(hash) {
                continue;
            }
            let path = self.image_path(relative)?;
            let format =
                image::ImageFormat::from_path(&path).map_err(|source| StorageError::Image {
                    path: path.clone(),
                    source,
                })?;
            let dimensions = image::ImageReader::with_format(std::io::Cursor::new(bytes), format)
                .into_dimensions()
                .map_err(|source| StorageError::Image {
                    path: path.clone(),
                    source,
                })?;
            if let Some(previous_blake3) = old {
                report.changed_paths.push(ChangedPath {
                    relative_path: relative.clone(),
                    previous_blake3: previous_blake3.clone(),
                    current_blake3: hash.clone(),
                });
            }
            let record = make_record(&path, relative.clone(), bytes, hash.clone(), dimensions);
            record_discovery(&mut index, record, &mut report);
        }

        self.publish_files(files, &previous).await?;
        let mut metadata = self.load_dataset_config().await?;
        if !metadata.image_roots.contains(&root) {
            metadata.image_roots.push(root);
            metadata.updated_at = labello_domain::now();
            self.save_dataset(&metadata).await?;
        }
        if ingest {
            // The scan can still find a displaced digest at an unreported path.
            return self.scan_images(metadata, index, report).await;
        }
        if !report.changed_paths.is_empty() {
            index
                .images_by_hash
                .retain(|_, record| !record.known_paths.is_empty());
            self.save_images_index(&index).await?;
        }
        Ok(report)
    }

    async fn publish_files<B: AsRef<[u8]>>(
        &self,
        files: BTreeMap<String, B>,
        previous: &BTreeMap<String, String>,
    ) -> StorageResult<()> {
        let mut staged = Vec::with_capacity(files.len());
        let publication = async {
            for (relative, bytes) in files {
                let path = self.image_path(&relative)?;
                let temporary = crate::fsjson::stage_bytes(&path, bytes.as_ref()).await?;
                staged.push((temporary, path, previous.contains_key(&relative)));
            }
            for (temporary, path, indexed) in &staged {
                let notice = if *indexed { self.notice() } else { None };
                crate::fsjson::publish_file(temporary.clone(), path, notice).await?;
            }
            Ok::<_, StorageError>(())
        }
        .await;
        if let Err(error) = publication {
            for (temporary, _, _) in staged {
                let _ = tokio::fs::remove_file(temporary).await;
            }
            return Err(error);
        }
        Ok(())
    }

    async fn scan_roots(
        &self,
        metadata: &labello_domain::DatasetMetadata,
    ) -> StorageResult<Vec<PathBuf>> {
        let roots = if metadata.image_roots.is_empty() {
            vec![paths::IMAGES_DIR.to_string()]
        } else {
            metadata.image_roots.clone()
        };
        roots
            .into_iter()
            .map(|root| self.safe_relative_root(&root))
            .collect()
    }

    pub fn safe_relative_root(&self, relative_root: &str) -> StorageResult<PathBuf> {
        let path = Path::new(relative_root);
        if relative_root.trim().is_empty()
            || path.is_absolute()
            || path.components().any(|component| {
                matches!(
                    component,
                    Component::ParentDir | Component::RootDir | Component::Prefix(_)
                )
            })
        {
            return Err(StorageError::OutsideDatasetRoot(path.to_path_buf()));
        }
        Ok(self.root().join(path))
    }

    fn relative_path(&self, path: &Path) -> StorageResult<String> {
        let relative = path
            .strip_prefix(self.root())
            .map_err(|_| StorageError::OutsideDatasetRoot(path.to_path_buf()))?;
        Ok(relative
            .components()
            .map(|component| component.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/"))
    }

    fn relative_path_lossy(&self, path: &Path) -> String {
        self.relative_path(path)
            .unwrap_or_else(|_| path.display().to_string())
    }
}

fn record_discovery(
    index: &mut labello_domain::ImagesIndex,
    record: ImageRecord,
    report: &mut IngestReport,
) {
    let hash = record.blake3.clone();
    let relative_path = record.canonical_path.clone();
    if let Some(existing) = index.images_by_hash.get_mut(&hash) {
        if existing.known_paths.is_empty() {
            existing.canonical_path.clone_from(&relative_path);
        }
        let newly_discovered = !existing.known_paths.contains(&relative_path);
        if newly_discovered {
            existing.known_paths.push(relative_path.clone());
        }
        if relative_path != existing.canonical_path
            && !existing.duplicate_paths.contains(&relative_path)
        {
            existing.duplicate_paths.push(relative_path.clone());
        }
        if newly_discovered && relative_path != existing.canonical_path {
            report.duplicate_files.push(DuplicateImage {
                image_id: existing.image_id.clone(),
                canonical_path: existing.canonical_path.clone(),
                duplicate_path: relative_path,
                blake3: hash,
            });
        }
    } else {
        index.images_by_hash.insert(hash, record);
        report.new_images += 1;
    }
}

fn reconcile_paths(record: &mut ImageRecord) {
    if !record.known_paths.contains(&record.canonical_path)
        && let Some(new_canonical) = record.known_paths.first()
    {
        record.canonical_path = new_canonical.clone();
    }
    record
        .duplicate_paths
        .retain(|path| record.known_paths.contains(path) && path != &record.canonical_path);
}

async fn read_image_record(
    path: &Path,
    relative_path: &str,
) -> StorageResult<(String, ImageRecord)> {
    let path = path.to_path_buf();
    let relative_path = relative_path.to_string();
    tokio::task::spawn_blocking(move || read_image_record_blocking(path, relative_path))
        .await
        .map_err(|error| StorageError::Io {
            path: PathBuf::from("ingest-image-worker"),
            source: std::io::Error::other(error.to_string()),
        })?
}

fn read_image_record_blocking(
    path: PathBuf,
    relative_path: String,
) -> StorageResult<(String, ImageRecord)> {
    let bytes = std::fs::read(&path).with_path(&path)?;
    let hash = blake3::hash(&bytes).to_hex().to_string();
    let (width, height) = image::image_dimensions(&path).map_err(|source| StorageError::Image {
        path: path.clone(),
        source,
    })?;
    let record = make_record(&path, relative_path, &bytes, hash.clone(), (width, height));
    Ok((hash, record))
}

fn make_record(
    path: &Path,
    relative_path: String,
    bytes: &[u8],
    hash: String,
    (width, height): (u32, u32),
) -> ImageRecord {
    let media_type = infer::get(bytes)
        .map(|kind| kind.mime_type().to_string())
        .unwrap_or_else(|| {
            mime_guess::from_path(path)
                .first_or_octet_stream()
                .essence_str()
                .to_string()
        });
    let image_id = ImageId::from_blake3_hex(&hash);
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(&relative_path)
        .to_string();
    ImageRecord {
        image_id,
        blake3: hash.clone(),
        canonical_path: relative_path.clone(),
        known_paths: vec![relative_path],
        duplicate_paths: Vec::new(),
        file_name,
        byte_size: bytes.len() as u64,
        width,
        height,
        media_type,
        source_memberships: None,
    }
}

fn looks_like_image(path: &Path) -> bool {
    mime_guess::from_path(path)
        .first()
        .is_some_and(|mime| mime.type_() == "image")
}

fn path_to_hash<'a>(images: impl Iterator<Item = &'a ImageRecord>) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for record in images {
        for path in &record.known_paths {
            map.insert(path.clone(), record.blake3.clone());
        }
    }
    map
}

fn path_in_roots(path: &str, roots: &[String]) -> bool {
    roots
        .iter()
        .any(|root| path == root || path.starts_with(&format!("{root}/")))
}

#[cfg(test)]
mod tests {
    use image::{ImageBuffer, Rgba};
    use labello_domain::{DatasetId, DatasetMetadata, now};

    use super::*;

    #[tokio::test]
    async fn deduplicates_images_by_blake3() {
        let temp = tempfile::tempdir().unwrap();
        let repo = DatasetRepository::new(temp.path());
        repo.initialize(DatasetMetadata::new(
            DatasetId::from("ds"),
            "Dataset",
            now(),
        ))
        .await
        .unwrap();
        let images = temp.path().join(paths::IMAGES_DIR);
        tokio::fs::create_dir_all(images.join("dupes"))
            .await
            .unwrap();
        write_png(&images.join("a.png"));
        std::fs::copy(images.join("a.png"), images.join("dupes/a-copy.png")).unwrap();

        let report = repo.ingest_images().await.unwrap();
        let metadata = repo.load_dataset().await.unwrap();
        assert_eq!(report.new_images, 1);
        assert_eq!(report.duplicate_files.len(), 1);
        assert_eq!(metadata.images.len(), 1);
        let image = metadata.images.values().next().unwrap();
        assert_eq!(image.width, 2);
        assert_eq!(image.height, 2);
        assert_eq!(image.duplicate_paths.len(), 1);

        let repeated = repo.ingest_images().await.unwrap();
        assert!(repeated.duplicate_files.is_empty());
    }

    #[tokio::test]
    async fn replacement_preserves_other_paths_and_reuses_existing_image() {
        let root = tempfile::tempdir().unwrap();
        let repo = DatasetRepository::new(root.path());
        repo.initialize(DatasetMetadata::new(
            DatasetId::from("ds"),
            "Dataset",
            now(),
        ))
        .await
        .unwrap();
        let images = root.path().join("images");
        write_png(&images.join("first.png"));
        std::fs::copy(images.join("first.png"), images.join("copy.png")).unwrap();
        write_png_color(&images.join("second.png"), [9, 8, 7, 255]);
        repo.ingest_images().await.unwrap();
        let bytes = std::fs::read(images.join("second.png")).unwrap();
        let new_hash = blake3::hash(&bytes).to_hex().to_string();
        let old_hash = blake3::hash(&std::fs::read(images.join("first.png")).unwrap())
            .to_hex()
            .to_string();
        let before = repo.load_images_index().await.unwrap();
        let path = before.images_by_hash[&old_hash].canonical_path.clone();
        assert!(
            repo.publish_uploads("images".into(), vec![(path.clone(), vec![1])], false)
                .await
                .is_err()
        );
        assert_eq!(before, repo.load_images_index().await.unwrap());
        let report = repo
            .publish_uploads("images".into(), vec![(path.clone(), bytes)], false)
            .await
            .unwrap();
        assert_eq!(report.new_images, 0);
        assert_eq!(report.duplicate_files.len(), 1);
        let reopened = DatasetRepository::new(root.path())
            .load_images_index()
            .await
            .unwrap();
        let old = &reopened.images_by_hash[&old_hash];
        assert_eq!(old.known_paths, vec![old.canonical_path.clone()]);
        assert!(old.duplicate_paths.is_empty());
        let new = &reopened.images_by_hash[&new_hash];
        assert_eq!(new.canonical_path, "images/second.png");
        assert_eq!(new.duplicate_paths, vec![path]);
    }

    #[tokio::test]
    async fn rotation_and_last_path_removal_preserve_surviving_records() {
        let root = tempfile::tempdir().unwrap();
        let repo = DatasetRepository::new(root.path());
        repo.initialize(DatasetMetadata::new("ds".into(), "Dataset", now()))
            .await
            .unwrap();
        let paths = ["images/a.png", "images/b.png", "images/c.png"];
        for (i, path) in paths.iter().enumerate() {
            write_png_color(&root.path().join(path), [i as u8, 2, 3, 255]);
        }
        repo.ingest_images().await.unwrap();
        let bytes = paths.map(|p| std::fs::read(root.path().join(p)).unwrap());
        let hashes = bytes
            .each_ref()
            .map(|b| blake3::hash(b).to_hex().to_string());
        let mut expected = repo.load_images_index().await.unwrap();
        for record in expected.images_by_hash.values_mut() {
            record.source_memberships = Some(vec!["val".into()]);
            record.file_name = format!("imported-{}", record.file_name);
        }
        repo.save_images_index(&expected).await.unwrap();
        for mapping in [[1, 2, 0], [2, 1, 2]] {
            let uploads = paths
                .iter()
                .zip(mapping)
                .map(|(path, src)| (path.to_string(), bytes[src].clone()))
                .collect();
            repo.publish_uploads("images".into(), uploads, false)
                .await
                .unwrap();
            let actual = DatasetRepository::new(root.path())
                .load_images_index()
                .await
                .unwrap();
            assert_eq!(
                actual.images_by_hash.len(),
                mapping.into_iter().collect::<BTreeSet<_>>().len()
            );
            for (src, hash) in hashes.iter().enumerate() {
                let destinations: Vec<_> = paths
                    .iter()
                    .zip(mapping)
                    .filter(|(_, i)| *i == src)
                    .map(|(p, _)| p.to_string())
                    .collect();
                if destinations.is_empty() {
                    assert!(!actual.images_by_hash.contains_key(hash));
                    continue;
                }
                let mut record = expected.images_by_hash[hash].clone();
                record.canonical_path = destinations[0].clone();
                record.duplicate_paths = destinations[1..].to_vec();
                record.known_paths = destinations;
                assert_eq!(actual.images_by_hash[hash], record);
            }
        }
    }

    #[tokio::test]
    async fn scans_configured_image_roots() {
        let temp = tempfile::tempdir().unwrap();
        let repo = DatasetRepository::new(temp.path());
        let mut metadata = DatasetMetadata::new(DatasetId::from("ds"), "Dataset", now());
        metadata.image_roots = vec!["images".to_string(), "imports/batch-1".to_string()];
        repo.initialize(metadata).await.unwrap();
        tokio::fs::create_dir_all(temp.path().join("imports/batch-1"))
            .await
            .unwrap();
        write_png(&temp.path().join("imports/batch-1/a.png"));

        let report = repo.ingest_images().await.unwrap();
        let metadata = repo.load_dataset().await.unwrap();
        assert_eq!(report.new_images, 1);
        let image = metadata.images.values().next().unwrap();
        assert_eq!(image.canonical_path, "imports/batch-1/a.png");
    }

    #[tokio::test]
    async fn rejects_unsafe_image_roots() {
        let temp = tempfile::tempdir().unwrap();
        let repo = DatasetRepository::new(temp.path());
        assert!(repo.safe_relative_root("../outside").is_err());
        assert!(repo.safe_relative_root("/tmp/images").is_err());
    }

    #[tokio::test]
    async fn reconciles_changed_and_removed_paths_without_stale_images() {
        let temp = tempfile::tempdir().unwrap();
        let repo = DatasetRepository::new(temp.path());
        repo.initialize(DatasetMetadata::new(
            DatasetId::from("ds"),
            "Dataset",
            now(),
        ))
        .await
        .unwrap();
        let image_path = temp.path().join(paths::IMAGES_DIR).join("a.png");
        write_png_color(&image_path, [1, 2, 3, 255]);
        repo.ingest_images().await.unwrap();
        let original_id = repo
            .load_dataset()
            .await
            .unwrap()
            .images
            .into_keys()
            .next()
            .unwrap();

        write_png_color(&image_path, [9, 8, 7, 255]);
        let changed = repo.ingest_images().await.unwrap();
        let metadata = repo.load_dataset().await.unwrap();
        assert_eq!(changed.changed_paths.len(), 1);
        assert_eq!(metadata.images.len(), 1);
        assert!(!metadata.images.contains_key(&original_id));

        std::fs::remove_file(image_path).unwrap();
        repo.ingest_images().await.unwrap();
        assert!(repo.load_dataset().await.unwrap().images.is_empty());
    }

    fn write_png(path: &Path) {
        write_png_color(path, [1, 2, 3, 255]);
    }

    fn write_png_color(path: &Path, color: [u8; 4]) {
        let image: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_pixel(2, 2, Rgba(color));
        image.save(path).unwrap();
    }
}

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
    pub detached_images: usize,
    pub restored_images: usize,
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
            None,
        )
        .await
    }

    pub async fn scan_for_job(
        &self,
        job: &crate::ingest_jobs::IngestRun,
    ) -> StorageResult<IngestReport> {
        let _guard = self.ingest_lock.lock().await;
        let metadata = self.load_dataset_config().await?;
        job.validate_inputs(&metadata).await?;
        self.scan_images(
            metadata,
            self.load_images_index().await?,
            Default::default(),
            Some(job),
        )
        .await
    }

    async fn scan_images(
        &self,
        metadata: DatasetMetadata,
        mut index: ImagesIndex,
        mut report: IngestReport,
        job: Option<&crate::ingest_jobs::IngestRun>,
    ) -> StorageResult<IngestReport> {
        let path_to_hash = path_to_hash(index.images_by_hash.values());
        let mut seen_by_hash: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        let mut reconciled_roots = Vec::new();
        let mut preserve_paths: BTreeSet<PathBuf> = BTreeSet::new();

        let mut returning = Vec::new();
        let mut candidates = BTreeSet::new();
        for scan_root in self.scan_roots(&metadata).await? {
            reconciled_roots.push(self.relative_path(&scan_root)?);

            for entry in WalkDir::new(&scan_root) {
                let entry = match entry {
                    Ok(entry) if entry.file_type().is_file() => entry,
                    Ok(_) => continue,
                    Err(error)
                        if error
                            .io_error()
                            .is_some_and(|io| io.kind() == std::io::ErrorKind::NotFound) =>
                    {
                        continue;
                    }
                    Err(error) => {
                        tracing::warn!(
                            event = "ingest.traversal.failed",
                            "could not traverse an image directory entry"
                        );
                        let subtree = self.relative_path(error.path().unwrap_or(&scan_root))?;
                        preserve_paths.insert(subtree.into());
                        report.unreadable_files.push("unreadable directory".into());
                        continue;
                    }
                };
                if looks_like_image(entry.path()) {
                    candidates.insert(entry.into_path());
                }
            }
        }

        let total = candidates.len();
        for (position, path) in candidates.into_iter().enumerate() {
            if position % 32 == 0
                && let Some(job) = job
            {
                job.checkpoint(position, total, false).await?;
            }
            let relative_path = self.relative_path(&path)?;
            if beneath_preserved_path(&relative_path, &preserve_paths) {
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
                    if index.detached_by_hash.contains_key(&hash) {
                        returning.push(partial);
                    } else {
                        record_discovery(&mut index, partial, &mut report);
                    }
                }
                Err(
                    StorageError::Io { source, .. }
                    | StorageError::Image {
                        source: image::ImageError::IoError(source),
                        ..
                    },
                ) if source.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => {
                    tracing::warn!(
                        event = "ingest.image.unreadable",
                        error_kind = error.kind(),
                        "could not read image"
                    );
                    preserve_paths.insert(PathBuf::from(&relative_path));
                    report.unreadable_files.push("unreadable image".into());
                }
            }
        }

        for record in returning {
            report.restored_images +=
                usize::from(index.detached_by_hash.contains_key(&record.blake3));
            restore_observed_record(&mut index, &record.blake3, |path| {
                seen_by_hash[&record.blake3].contains(path)
            });
            record_discovery(&mut index, record, &mut report);
        }

        let before = index.detached_by_hash.len();
        retain_observed_paths(&mut index, |hash, path| {
            !path_in_roots(path, &reconciled_roots)
                || seen_by_hash
                    .get(hash)
                    .is_some_and(|paths| paths.contains(path))
                || beneath_preserved_path(path, &preserve_paths)
        });

        report.detached_images = index.detached_by_hash.len() - before;
        if let Some(job) = job {
            job.checkpoint(total, total, true).await?;
        }
        self.save_images_index(&index).await?;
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
        user_id: labello_domain::UserId,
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
            let result = repo
                .publish_uploads_locked(user_id, root, uploads, ingest)
                .await;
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
        user_id: labello_domain::UserId,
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
        retain_observed_paths(&mut index, |hash, path| {
            final_hashes.get(path).is_none_or(|next| next == hash)
        });
        // A replacement at an indexed path introduces its digest even in a
        // deferred batch. Include every copy, independent of destination order.
        let tracked_hashes: BTreeSet<_> = final_hashes
            .iter()
            .filter(|(path, hash)| {
                previous.contains_key(*path)
                    || index.images_by_hash.contains_key(*hash)
                    || index.detached_by_hash.contains_key(*hash)
            })
            .map(|(_, hash)| hash)
            .collect();
        let mut index_changed = false;
        let mut report = IngestReport::default();
        for (relative, bytes) in &files {
            let bytes = bytes.as_ref();
            let hash = &final_hashes[relative];
            let old = previous.get(relative);
            if old == Some(hash) || !tracked_hashes.contains(hash) {
                continue;
            }
            index_changed = true;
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
            restore_observed_record(&mut index, hash, |path| {
                final_hashes.get(path) == Some(hash)
            });
            let record = make_record(&path, relative.clone(), bytes, hash.clone(), dimensions);
            record_discovery(&mut index, record, &mut report);
        }

        let (writer, mut metadata) = self.config_writer().await?;
        labello_domain::require_role(
            &metadata.role_assignments,
            &metadata.dataset_id,
            &user_id,
            labello_domain::DatasetRole::DataAdmin,
        )?;
        self.publish_files(files, &previous).await?;
        if !metadata.image_roots.contains(&root) {
            metadata.image_roots.push(root);
            metadata.updated_at = labello_domain::now();
            writer.commit(&metadata).await?;
        } else {
            drop(writer);
        }
        if ingest {
            // The scan can still find a displaced digest at an unreported path.
            return self.scan_images(metadata, index, report, None).await;
        }
        if index_changed {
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
}

fn beneath_preserved_path(path: &str, preserved: &BTreeSet<PathBuf>) -> bool {
    Path::new(path)
        .ancestors()
        .any(|ancestor| preserved.contains(ancestor))
}

// Preserve the previous canonical path and duplicate ordering when the same
// copies return. Only confirmed destinations may become active again.
fn restore_observed_record(index: &mut ImagesIndex, hash: &str, observed: impl Fn(&str) -> bool) {
    if let Some(mut record) = index.detached_by_hash.remove(hash) {
        record.known_paths.retain(|path| observed(path));
        reconcile_paths(&mut record);
        index.images_by_hash.insert(hash.to_owned(), record);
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

// Keep the last complete record while its digest has no current location.
fn retain_observed_paths(index: &mut ImagesIndex, keep: impl Fn(&str, &str) -> bool) {
    let detached = index.images_by_hash.extract_if(.., |hash, record| {
        if !record.known_paths.iter().any(|path| keep(hash, path)) {
            return true;
        }
        record.known_paths.retain(|path| keep(hash, path));
        reconcile_paths(record);
        false
    });
    index.detached_by_hash.extend(detached);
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
pub(crate) fn upload_test_dataset(id: &str, name: &str) -> DatasetMetadata {
    let mut metadata = DatasetMetadata::new(id.into(), name, labello_domain::now());
    metadata
        .role_assignments
        .push(labello_domain::DatasetRoleAssignment {
            dataset_id: id.into(),
            user_id: "admin".into(),
            roles: [labello_domain::DatasetRole::DataAdmin].into(),
            assigned_at: labello_domain::now(),
            assigned_by: None,
        });
    metadata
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
        repo.initialize(upload_test_dataset("ds", "Dataset"))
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
            repo.publish_uploads(
                "admin".into(),
                "images".into(),
                vec![(path.clone(), vec![1])],
                false
            )
            .await
            .is_err()
        );
        assert_eq!(before, repo.load_images_index().await.unwrap());
        let report = repo
            .publish_uploads(
                "admin".into(),
                "images".into(),
                vec![(path.clone(), bytes)],
                false,
            )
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
        repo.initialize(upload_test_dataset("ds", "Dataset"))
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
            repo.publish_uploads("admin".into(), "images".into(), uploads, false)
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

    #[tokio::test]
    async fn detached_record_survives_restart_snapshot_and_rediscovery() {
        let temp = tempfile::tempdir().unwrap();
        let repo = DatasetRepository::new(temp.path());
        repo.initialize(upload_test_dataset("ds", "Dataset"))
            .await
            .unwrap();
        let first = temp.path().join("images/first.png");
        write_png(&first);
        let bytes = std::fs::read(&first).unwrap();
        std::fs::copy(&first, temp.path().join("images/copy.png")).unwrap();
        repo.ingest_images().await.unwrap();
        let mut index = repo.load_images_index().await.unwrap();
        let original = index.images_by_hash.values_mut().next().unwrap();
        original.source_memberships = Some(vec!["test".into()]);
        original.file_name = "original.png".into();
        original.canonical_path = "images/first.png".into();
        original.known_paths = vec!["images/first.png".into(), "images/copy.png".into()];
        original.duplicate_paths = vec!["images/copy.png".into()];
        let mut expected = original.clone();
        repo.save_images_index(&index).await.unwrap();
        std::fs::remove_file(first).unwrap();
        std::fs::remove_file(temp.path().join("images/copy.png")).unwrap();
        assert_eq!(repo.ingest_images().await.unwrap().detached_images, 1);
        let repo = DatasetRepository::new(temp.path());
        let index = repo.load_images_index().await.unwrap();
        assert_eq!(index.image_count, 0);
        assert_eq!(index.detached_by_hash[&expected.blake3], expected);
        let snapshot = repo.create_snapshot().await.unwrap();
        assert!(
            snapshot
                .files
                .iter()
                .any(|f| f.path == format!("annotations/{}/events.jsonl", expected.image_id))
        );
        for path in &expected.known_paths {
            std::fs::write(temp.path().join(path), &bytes).unwrap();
        }
        assert_eq!(repo.ingest_images().await.unwrap().restored_images, 1);
        assert_eq!(
            repo.load_images_index().await.unwrap().images_by_hash[&expected.blake3],
            expected
        );
        for path in &expected.known_paths {
            std::fs::remove_file(temp.path().join(path)).unwrap();
        }
        repo.ingest_images().await.unwrap();
        let new_path = "images/reappeared.png";
        repo.publish_uploads(
            "admin".into(),
            "images".into(),
            vec![(new_path.into(), bytes)],
            false,
        )
        .await
        .unwrap();
        expected.canonical_path = new_path.into();
        expected.known_paths = vec![new_path.into()];
        expected.duplicate_paths.clear();
        let restored = DatasetRepository::new(temp.path())
            .load_images_index()
            .await
            .unwrap();
        assert_eq!(restored.images_by_hash[&expected.blake3], expected);
        assert!(restored.detached_by_hash.is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn unreadable_subtree_preserves_indexed_records() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let repo = DatasetRepository::new(temp.path());
        let mut metadata = DatasetMetadata::new("ds".into(), "Dataset", now());
        metadata.image_roots = vec!["images".into(), "images/nested".into()];
        repo.initialize(metadata).await.unwrap();
        let nested = temp.path().join("images/nested");
        std::fs::create_dir(&nested).unwrap();
        write_png(&nested.join("inside.png"));
        repo.ingest_images().await.unwrap();
        let mut expected = repo.load_images_index().await.unwrap();
        expected
            .images_by_hash
            .values_mut()
            .next()
            .unwrap()
            .source_memberships = Some(vec!["val".into()]);
        repo.save_images_index(&expected).await.unwrap();
        let permissions = std::fs::metadata(&nested).unwrap().permissions();
        std::fs::set_permissions(&nested, std::fs::Permissions::from_mode(0o000)).unwrap();
        let denied = std::fs::read_dir(&nested).is_err();
        let report = repo.ingest_images().await.unwrap();
        std::fs::set_permissions(&nested, permissions).unwrap();
        // Privileged test runners can traverse mode-000 directories.
        assert_eq!(report.unreadable_files.len(), if denied { 2 } else { 0 });
        assert_eq!(repo.load_images_index().await.unwrap(), expected);
        repo.ingest_images().await.unwrap();
        assert_eq!(repo.load_images_index().await.unwrap(), expected);
    }

    fn write_png(path: &Path) {
        write_png_color(path, [1, 2, 3, 255]);
    }

    fn write_png_color(path: &Path, color: [u8; 4]) {
        let image: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_pixel(2, 2, Rgba(color));
        image.save(path).unwrap();
    }
}

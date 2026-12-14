use super::*;

#[cfg(test)]
tokio::task_local! {
    pub(super) static EVENT_CUT: (Arc<Notify>, Arc<Notify>);
}

impl DatasetRepository {
    pub async fn create_snapshot(&self) -> StorageResult<DatasetSnapshot> {
        let snapshot_id = format!(
            "{}-{}",
            now().format("%Y%m%dT%H%M%S%.3fZ"),
            uuid::Uuid::new_v4().simple()
        );
        self.build_snapshot(snapshot_id, None).await
    }

    pub(crate) async fn snapshot_for_job(
        &self,
        id: uuid::Uuid,
        store: &crate::snapshot_jobs::SnapshotJobs,
    ) -> StorageResult<DatasetSnapshot> {
        self.build_snapshot(id.to_string(), Some((id, store))).await
    }

    pub async fn recover_snapshot(&self, id: uuid::Uuid) -> StorageResult<bool> {
        let root = self.snapshots_dir();
        let stage = root.join(format!(".{id}.tmp"));
        if tokio::fs::try_exists(&stage).await.with_path(&stage)? {
            tokio::fs::remove_dir_all(&stage).await.with_path(&stage)?;
        }
        match self.snapshot_manifest(&id.to_string()).await {
            Ok(manifest) => Ok(manifest.snapshot_id == id.to_string()),
            Err(StorageError::NotFound(_)) => Ok(false),
            Err(e) => Err(e),
        }
    }

    pub async fn snapshot_manifest(&self, id: &str) -> StorageResult<DatasetSnapshot> {
        validate_snapshot_segment(id)?;
        read_current_json(
            &self
                .snapshots_dir()
                .join(id)
                .join(paths::SNAPSHOT_MANIFEST_FILE),
        )
        .await
    }

    async fn build_snapshot(
        &self,
        snapshot_id: String,
        job: Option<(uuid::Uuid, &crate::snapshot_jobs::SnapshotJobs)>,
    ) -> StorageResult<DatasetSnapshot> {
        self.ensure_artifact_migration().await?;
        let snapshots_dir = self.snapshots_dir();
        let temporary = snapshots_dir.join(format!(".{snapshot_id}.tmp"));
        let destination = snapshots_dir.join(&snapshot_id);
        crate::fsjson::create_dir_all_synced(&temporary).await?;

        let result = async {
            let mut files = Vec::new();
            let (config, index) = {
                let _configuration = self.review_config_lock.read().await;
                let _index = self.images_index_cache.read().await;
                let config = self.load_dataset_config().await?;
                self.snapshot_copy_file(paths::DATASET_FILE, &temporary, &mut files)
                    .await?;
                self.snapshot_copy_file(paths::IMAGES_INDEX_FILE, &temporary, &mut files)
                    .await?;
                if tokio::fs::try_exists(self.schema_path())
                    .await
                    .with_path(self.schema_path())?
                {
                    self.snapshot_copy_file(paths::SCHEMA_FILE, &temporary, &mut files)
                        .await?;
                }
                let index: ImagesIndex = self
                    .read_index(&temporary.join(paths::IMAGES_INDEX_FILE))
                    .await?;
                (config, index)
            };
            let imports = self
                .snapshot_import_records(&config.dataset_id, &temporary, &mut files)
                .await?;
            let total = index.images_by_hash.len() + index.detached_by_hash.len();
            for (processed, image) in index
                .images_by_hash
                .values()
                .chain(index.detached_by_hash.values())
                .enumerate()
            {
                if let Some((id, store)) = job
                    && processed % 16 == 0
                {
                    store.checkpoint(id, processed, total, false).await?;
                }
                let events_path = self.events_path(&image.image_id);
                let event_log = {
                    let lock = self.image_lock(&image.image_id);
                    let _guard = lock.lock().await;
                    let text = events::read_event_log(&events_path).await?;
                    #[cfg(test)]
                    if let Ok((captured, resume)) = EVENT_CUT.try_with(Clone::clone) {
                        captured.notify_one();
                        resume.notified().await;
                    }
                    text
                };
                let events = events::parse_event_log(&events_path, &event_log)?;
                let relative = format!(
                    "{}/{}/{}",
                    paths::ANNOTATIONS_DIR,
                    image.image_id,
                    paths::EVENTS_FILE
                );
                write_snapshot_bytes(&temporary, &relative, event_log.as_bytes(), &mut files)
                    .await?;

                let state = rebuild_state(image.image_id.clone(), &events)?;
                let state_bytes = serde_json::to_vec_pretty(&state)
                    .with_json_path(self.state_path(&image.image_id))?;
                let relative = format!(
                    "{}/{}/{}",
                    paths::ANNOTATIONS_DIR,
                    image.image_id,
                    paths::STATE_FILE
                );
                write_snapshot_bytes(&temporary, &relative, &state_bytes, &mut files).await?;
            }
            {
                let _scoring = self.scoring.lock().await;
                for relative in [
                    ".labello/scoring/focus-v1.json",
                    crate::stats::focus::FOCUS_JOURNAL,
                ] {
                    let path = self.root.join(relative);
                    if tokio::fs::try_exists(&path).await.with_path(&path)? {
                        self.snapshot_copy_file(relative, &temporary, &mut files)
                            .await?;
                    }
                }
            }
            files.sort_by(|left, right| left.path.cmp(&right.path));
            let manifest = DatasetSnapshot {
                schema_version: SCHEMA_VERSION,
                snapshot_id: snapshot_id.clone(),
                dataset_id: config.dataset_id,
                created_at: now(),
                includes_image_bytes: false,
                total_bytes: files.iter().map(|file| file.byte_size).sum(),
                files,
                imports,
            };
            let manifest_bytes = serde_json::to_vec_pretty(&manifest)
                .with_json_path(temporary.join(paths::SNAPSHOT_MANIFEST_FILE))?;
            write_snapshot_bytes(
                &temporary,
                paths::SNAPSHOT_MANIFEST_FILE,
                &manifest_bytes,
                &mut Vec::new(),
            )
            .await?;
            let notice = self.publication.as_ref().map(|(feed, dataset)| {
                (
                    feed.clone(),
                    crate::changes::Change::DatasetJobs(dataset.clone()),
                )
            });
            if let Some((id, store)) = job {
                store.checkpoint(id, total, total, true).await?;
            }
            crate::fsjson::publish_file(temporary.clone(), &destination, notice).await?;
            Ok(manifest)
        }
        .await;
        if result.is_err()
            && let Err(error) = tokio::fs::remove_dir_all(&temporary).await
        {
            tracing::warn!(
                event = "snapshot.cleanup.failed",
                error_kind = %error.kind(),
                "could not remove incomplete snapshot"
            );
        }
        result
    }

    pub async fn list_snapshots(&self) -> StorageResult<Vec<DatasetSnapshot>> {
        self.snapshot_catalog(|manifest| manifest).await
    }

    pub async fn snapshot_catalog<T>(
        &self,
        project: impl Fn(DatasetSnapshot) -> T,
    ) -> StorageResult<Vec<T>> {
        let directory = self.snapshots_dir();
        if !tokio::fs::try_exists(&directory)
            .await
            .with_path(&directory)?
        {
            return Ok(Vec::new());
        }
        let mut entries = tokio::fs::read_dir(&directory)
            .await
            .with_path(&directory)?;
        let mut snapshots: Vec<(labello_domain::Timestamp, T)> = Vec::new();
        while let Some(entry) = entries.next_entry().await.with_path(&directory)? {
            if !entry.file_type().await.with_path(entry.path())?.is_dir()
                || entry.file_name().to_string_lossy().starts_with('.')
            {
                continue;
            }
            let manifest_path = entry.path().join(paths::SNAPSHOT_MANIFEST_FILE);
            if tokio::fs::try_exists(&manifest_path)
                .await
                .with_path(&manifest_path)?
            {
                let manifest: DatasetSnapshot = read_current_json(&manifest_path).await?;
                snapshots.push((manifest.created_at, project(manifest)));
            }
        }
        snapshots.sort_by_key(|snapshot| std::cmp::Reverse(snapshot.0));
        Ok(snapshots.into_iter().map(|(_, row)| row).collect())
    }

    pub fn write_snapshot_archive(
        &self,
        id: &str,
        manifest: &DatasetSnapshot,
        output: impl std::io::Write,
    ) -> std::io::Result<()> {
        let root = self.snapshots_dir();
        validate_snapshot_segment(id).map_err(|_| std::io::Error::other("invalid snapshot id"))?;
        let mut tar = tar::Builder::new(output);
        for (path, expected) in manifest
            .files
            .iter()
            .map(|f| (f.path.as_str(), Some(f)))
            .chain(std::iter::once((paths::SNAPSHOT_MANIFEST_FILE, None)))
        {
            if std::path::Path::new(path)
                .components()
                .any(|part| !matches!(part, std::path::Component::Normal(_)))
            {
                return Err(std::io::Error::other("invalid snapshot member"));
            }
            let mut file = paths::open_regular(&root, &Path::new(id).join(path))
                .map_err(|_| std::io::Error::other("invalid snapshot member"))?;
            let size = file.metadata()?.len();
            if expected.is_some_and(|f| f.byte_size != size) {
                return Err(std::io::Error::other("snapshot member changed"));
            }
            let mut header = tar::Header::new_gnu();
            header.set_size(size);
            header.set_mode(0o600);
            let mut reader = CheckedMember {
                file: &mut file,
                hash: blake3::Hasher::new(),
                read: 0,
            };
            tar.append_data(&mut header, path, &mut reader)?;
            if reader.read != size
                || expected.is_some_and(|f| reader.hash.finalize().to_hex().as_str() != f.blake3)
            {
                return Err(std::io::Error::other("snapshot member changed"));
            }
        }
        tar.finish()
    }

    pub async fn snapshot_file(
        &self,
        snapshot_id: &str,
        relative_path: &str,
    ) -> StorageResult<Vec<u8>> {
        use tokio::io::AsyncReadExt;
        let mut file = self.open_snapshot_file(snapshot_id, relative_path).await?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)
            .await
            .with_path(relative_path)?;
        Ok(bytes)
    }

    pub async fn open_snapshot_file(
        &self,
        snapshot_id: &str,
        relative_path: &str,
    ) -> StorageResult<tokio::fs::File> {
        validate_snapshot_segment(snapshot_id)?;
        let relative = Path::new(relative_path);
        if relative.as_os_str().is_empty()
            || relative.is_absolute()
            || relative.components().any(|component| {
                matches!(
                    component,
                    Component::ParentDir | Component::RootDir | Component::Prefix(_)
                )
            })
        {
            return Err(StorageError::OutsideDatasetRoot(relative.to_path_buf()));
        }
        let snapshot = self.snapshots_dir().join(snapshot_id);
        let manifest: DatasetSnapshot =
            read_current_json(&snapshot.join(paths::SNAPSHOT_MANIFEST_FILE)).await?;
        if relative_path != paths::SNAPSHOT_MANIFEST_FILE
            && !manifest.files.iter().any(|file| file.path == relative_path)
        {
            return Err(StorageError::NotFound(snapshot.join(relative)));
        }
        let path = snapshot.join(relative);
        let file = paths::open_regular(
            &self.snapshots_dir(),
            &Path::new(snapshot_id).join(relative),
        )
        .with_path(path)?;
        Ok(tokio::fs::File::from_std(file))
    }

    async fn snapshot_copy_file(
        &self,
        relative_path: &str,
        destination: &Path,
        files: &mut Vec<SnapshotFileEntry>,
    ) -> StorageResult<()> {
        let source = self.root.join(relative_path);
        let bytes = tokio::fs::read(&source).await.with_path(&source)?;
        write_snapshot_bytes(destination, relative_path, &bytes, files).await
    }

    async fn snapshot_import_records(
        &self,
        dataset_id: &labello_domain::DatasetId,
        destination: &Path,
        files: &mut Vec<SnapshotFileEntry>,
    ) -> StorageResult<Vec<SnapshotImportEntry>> {
        let records = self.import_records(dataset_id).await?;
        let mut imports = Vec::with_capacity(records.len());
        for (manifest, manifest_path, source_objects_path) in records {
            let relative_root = format!("{}/{}", paths::IMPORTS_DIR, manifest.import_id);
            let manifest_relative = format!("{relative_root}/{}", paths::IMPORT_MANIFEST_FILE);
            let source_objects_relative =
                format!("{relative_root}/{}", paths::IMPORT_SOURCE_OBJECTS_FILE);
            let manifest_bytes = tokio::fs::read(&manifest_path)
                .await
                .with_path(&manifest_path)?;
            write_snapshot_bytes(destination, &manifest_relative, &manifest_bytes, files).await?;
            let source_objects_bytes = tokio::fs::read(&source_objects_path)
                .await
                .with_path(&source_objects_path)?;
            write_snapshot_bytes(
                destination,
                &source_objects_relative,
                &source_objects_bytes,
                files,
            )
            .await?;
            imports.push(SnapshotImportEntry {
                import_id: manifest.import_id,
                manifest_path: manifest_relative,
                source_objects_path: source_objects_relative,
            });
        }
        Ok(imports)
    }

    pub async fn load_import_manifests(&self) -> StorageResult<Vec<ImportManifest>> {
        let dataset_id = self.load_dataset_config().await?.dataset_id;
        Ok(self
            .import_records(&dataset_id)
            .await?
            .into_iter()
            .map(|(manifest, _, _)| manifest)
            .collect())
    }

    async fn import_records(
        &self,
        dataset_id: &labello_domain::DatasetId,
    ) -> StorageResult<Vec<(ImportManifest, PathBuf, PathBuf)>> {
        let directory = self.imports_dir();
        if !tokio::fs::try_exists(&directory)
            .await
            .with_path(&directory)?
        {
            return Ok(Vec::new());
        }
        let mut reader = tokio::fs::read_dir(&directory)
            .await
            .with_path(&directory)?;
        let mut import_directories = Vec::new();
        while let Some(entry) = reader.next_entry().await.with_path(&directory)? {
            if entry.file_type().await.with_path(entry.path())?.is_dir()
                && !entry.file_name().to_string_lossy().starts_with('.')
            {
                import_directories.push(entry.path());
            }
        }
        import_directories.sort();

        let mut records = Vec::with_capacity(import_directories.len());
        for import_directory in import_directories {
            let directory_name = import_directory
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or_else(|| StorageError::OutsideDatasetRoot(import_directory.clone()))?;
            let directory_import_id = ImportId::from(directory_name);
            directory_import_id
                .validate_path_segment()
                .map_err(|_| StorageError::OutsideDatasetRoot(import_directory.clone()))?;
            let manifest_path = import_directory.join(paths::IMPORT_MANIFEST_FILE);
            let source_objects_path = import_directory.join(paths::IMPORT_SOURCE_OBJECTS_FILE);
            let manifest: ImportManifest = read_json(&manifest_path).await?;
            labello_domain::validate_schema_version(manifest.schema_version)?;
            if manifest.import_id != directory_import_id || manifest.dataset_id != *dataset_id {
                return Err(StorageError::Domain(
                    labello_domain::DomainError::InvalidImport(
                        "import manifest identity does not match its repository path".to_string(),
                    ),
                ));
            }
            if !tokio::fs::try_exists(&source_objects_path)
                .await
                .with_path(&source_objects_path)?
            {
                return Err(StorageError::NotFound(source_objects_path));
            }
            records.push((manifest, manifest_path, source_objects_path));
        }
        Ok(records)
    }
}

struct CheckedMember<'a> {
    file: &'a mut std::fs::File,
    hash: blake3::Hasher,
    read: u64,
}
impl std::io::Read for CheckedMember<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.file.read(buf)?;
        self.hash.update(&buf[..n]);
        self.read += n as u64;
        Ok(n)
    }
}

async fn write_snapshot_bytes(
    root: &Path,
    relative_path: &str,
    bytes: &[u8],
    files: &mut Vec<SnapshotFileEntry>,
) -> StorageResult<()> {
    let path = root.join(relative_path);
    if let Some(parent) = path.parent() {
        crate::fsjson::create_dir_all_synced(parent).await?;
    }
    crate::fsjson::write_bytes_atomic(&path, bytes).await?;
    files.push(SnapshotFileEntry {
        path: relative_path.to_string(),
        byte_size: bytes.len() as u64,
        blake3: blake3::hash(bytes).to_hex().to_string(),
    });
    Ok(())
}

fn validate_snapshot_segment(value: &str) -> StorageResult<()> {
    if value.is_empty() || value.starts_with('.') || value.contains('/') || value.contains('\\') {
        Err(StorageError::OutsideDatasetRoot(PathBuf::from(value)))
    } else {
        Ok(())
    }
}

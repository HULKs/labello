use super::*;
use labello_domain::{AnnotationType, TemplateHistory, TemplateRevision};
use serde::{Deserialize, Serialize};

const DIRECTORY: &str = ".labello/migrations/schema-v3-to-v4";
const JOURNAL: &str = "journal.json";

fn invalid(message: &str) -> StorageError {
    StorageError::BackgroundTask(message.into())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
enum Phase {
    Prepared,
    Config,
    Schema,
    Index,
    States,
    Verified,
    Active,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Journal {
    version: u32,
    dataset: labello_domain::DatasetId,
    phase: Phase,
    source_config: String,
    source_index: Option<String>,
    source_schema: Option<String>,
    config: String,
    schema: String,
    index: String,
    report: ReplayReport,
}

/// Digests cover active, detached and historical images, including empty histories.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReplayReport {
    pub images: usize,
    pub events: u64,
    pub replay_digest: String,
    pub ambiguous_tasks: BTreeSet<TaskId>,
    pub ambiguous_images: BTreeMap<TaskId, BTreeSet<ImageId>>,
}

impl DatasetRepository {
    fn v4_directory(&self) -> PathBuf {
        self.root.join(DIRECTORY)
    }

    async fn v4_journal(&self) -> StorageResult<Option<Journal>> {
        let path = self.v4_directory().join(JOURNAL);
        if !tokio::fs::try_exists(&path).await.with_path(&path)? {
            return Ok(None);
        }
        let journal: Journal = read_json(&path).await?;
        if journal.version != 1 {
            return Err(invalid("unsupported v4 migration journal"));
        }
        Ok(Some(journal))
    }

    pub(super) async fn admit_v4(&self) -> StorageResult<bool> {
        let Some(journal) = self.v4_journal().await? else {
            return Ok(false);
        };
        if journal.phase != Phase::Active {
            return Err(invalid(
                "v4 maintenance pending; resume upgrade or activate verified dataset",
            ));
        }
        let config: DatasetConfig = read_toml(&self.dataset_path()).await?;
        if config.schema_version != 4 || config.dataset_id != journal.dataset {
            return Err(invalid("v4 journal does not match dataset"));
        }
        config.validate_pose_templates()?;
        *self.images_index_cache.write().await = None;
        self.v4_active.store(true, Ordering::Release);
        Ok(true)
    }

    pub(crate) fn artifact_version(&self) -> u32 {
        if self.v4_active.load(Ordering::Acquire) {
            4
        } else {
            SCHEMA_VERSION
        }
    }

    pub(crate) fn schema_bundle(&self) -> serde_json::Value {
        if self.artifact_version() == 4 {
            labello_domain::v4_schema_bundle()
        } else {
            labello_schema_bundle()
        }
    }

    async fn scan_upgrade(
        &self,
        config: &DatasetConfig,
        index: &ImagesIndex,
        rebuild: bool,
    ) -> StorageResult<(ReplayReport, BTreeMap<TaskId, TemplateHistory>)> {
        let mut ids: BTreeSet<_> = index
            .images_by_hash
            .values()
            .chain(index.detached_by_hash.values())
            .map(|image| image.image_id.clone())
            .collect();
        let dir = self.root.join(paths::ANNOTATIONS_DIR);
        if tokio::fs::try_exists(&dir).await.with_path(&dir)? {
            let mut entries = tokio::fs::read_dir(&dir).await.with_path(&dir)?;
            while let Some(entry) = entries.next_entry().await.with_path(&dir)? {
                let kind = entry.file_type().await.with_path(entry.path())?;
                if kind.is_symlink() {
                    return Err(StorageError::OutsideDatasetRoot(entry.path()));
                }
                if !kind.is_dir() {
                    continue;
                }
                let name = entry
                    .file_name()
                    .into_string()
                    .map_err(|_| invalid("invalid annotation directory"))?;
                if !name.starts_with('.') {
                    ids.insert(ImageId::from(name));
                }
            }
        }
        let mut histories = BTreeMap::new();
        let mut ambiguous_images: BTreeMap<TaskId, BTreeSet<ImageId>> = BTreeMap::new();
        let mut digest = blake3::Hasher::new();
        let mut events = 0;
        for id in &ids {
            id.validate_path_segment()
                .map_err(|_| invalid("invalid image ID in v4 migration"))?;
            let mut state = ImageState::new(id.clone());
            let path = self.events_path(id);
            let text = events::read_event_log(&path).await?;
            digest.update(blake3::hash(text.as_bytes()).as_bytes());
            for event in events::parse_event_log(&path, &text)? {
                if event.schema_version == 4 && config.schema_version != 4 {
                    return Err(invalid("legacy dataset already contains v4 history"));
                }
                state.apply_event(&event)?;
                let bytes = serde_json::to_vec(&state).with_json_path(&path)?;
                digest.update(blake3::hash(&bytes).as_bytes());
                events += 1;
            }
            digest.update(blake3::hash(id.as_str().as_bytes()).as_bytes());
            for task in config
                .tasks
                .iter()
                .filter(|t| t.annotation_type == AnnotationType::Skeleton)
            {
                for assignment in state
                    .assignments
                    .iter()
                    .filter(|a| a.task_id == task.task_id)
                {
                    if let Some(revision) = state
                        .workflow_assignments
                        .get(&assignment.assignment_id)
                        .and_then(|context| TemplateRevision::legacy(task, context))
                    {
                        histories.insert(
                            task.task_id.clone(),
                            TemplateHistory {
                                revisions: vec![revision],
                                mappings: vec![],
                                presentation: BTreeMap::new(),
                            },
                        );
                    } else {
                        ambiguous_images
                            .entry(task.task_id.clone())
                            .or_default()
                            .insert(id.clone());
                    }
                }
            }
            for annotation in state
                .annotations
                .values()
                .flatten()
                .filter(|a| a.geometry.as_skeleton().is_some())
            {
                // Positional annotations carry no assignment fingerprint of their own.
                ambiguous_images
                    .entry(annotation.task_id.clone())
                    .or_default()
                    .insert(id.clone());
            }
            if rebuild {
                write_json_atomic(&self.state_path(id), &state).await?;
            }
            if config.schema_version == 4
                && read_json::<ImageState>(&self.state_path(id)).await? != state
            {
                return Err(invalid("v4 image cache differs from authoritative replay"));
            }
        }
        for id in ambiguous_images.keys() {
            histories.remove(id);
        }
        Ok((
            ReplayReport {
                images: ids.len(),
                events,
                replay_digest: digest.finalize().to_hex().to_string(),
                ambiguous_tasks: ambiguous_images.keys().cloned().collect(),
                ambiguous_images,
            },
            histories,
        ))
    }

    /// Read-only inventory. Never opens the automatic legacy migration path.
    pub async fn v4_report(&self) -> StorageResult<ReplayReport> {
        let config: DatasetConfig = read_toml(&self.dataset_path()).await?;
        labello_domain::validate_event_schema_version(config.schema_version)?;
        let path = self.images_index_path();
        let index: ImagesIndex = if tokio::fs::try_exists(&path).await.with_path(&path)? {
            read_json(&path).await?
        } else {
            ImagesIndex::default()
        };
        labello_domain::validate_event_schema_version(index.schema_version)?;
        Ok(self.scan_upgrade(&config, &index, false).await?.0)
    }

    /// Offline only. The supervising operator holds exclusive access to the root.
    pub async fn upgrade_v4(&self) -> StorageResult<ReplayReport> {
        let directory = self.v4_directory();
        let journal_path = directory.join(JOURNAL);
        let mut journal = if let Some(journal) = self.v4_journal().await? {
            journal
        } else {
            self.ensure_artifact_migration().await?;
            let mut config: DatasetConfig = read_toml(&self.dataset_path()).await?;
            let mut index = self.load_images_index().await?;
            if config.schema_version != 3 {
                return Err(invalid("expected a v3 source dataset"));
            }
            let (report, templates) = self.scan_upgrade(&config, &index, false).await?;
            config.pose_templates = templates;
            config.schema_version = 4;
            config.migration_history.push(MigrationRecord {
                from_version: 3,
                to_version: 4,
                name: "schema-v3-to-v4".into(),
                applied_at: now(),
            });
            config.validate_pose_templates()?;
            index.schema_version = 4;
            // Preserve unrecognized fields in source artifacts. Only migration-owned keys change.
            let mut document: toml::Table = read_toml(&self.dataset_path()).await?;
            let converted =
                toml::Table::try_from(&config).with_toml_encode_path(self.dataset_path())?;
            for key in ["schemaVersion", "poseTemplates", "migrationHistory"] {
                if let Some(value) = converted.get(key) {
                    document.insert(key.into(), value.clone());
                }
            }
            write_toml_atomic(&directory.join(paths::DATASET_FILE), &document).await?;
            write_json_atomic(
                &directory.join(paths::SCHEMA_FILE),
                &labello_domain::v4_schema_bundle(),
            )
            .await?;
            let path = self.images_index_path();
            let mut index_document = if tokio::fs::try_exists(&path).await.with_path(&path)? {
                read_json::<serde_json::Value>(&path).await?
            } else {
                serde_json::to_value(&index).with_json_path(&path)?
            };
            index_document["schemaVersion"] = 4.into();
            write_json_atomic(&directory.join(paths::IMAGES_INDEX_FILE), &index_document).await?;
            let journal = Journal {
                version: 1,
                dataset: config.dataset_id,
                phase: Phase::Prepared,
                report,
                source_config: file_hash(&self.dataset_path()).await?,
                source_index: optional_hash(&self.images_index_path()).await?,
                source_schema: optional_hash(&self.schema_path()).await?,
                config: file_hash(&directory.join(paths::DATASET_FILE)).await?,
                schema: file_hash(&directory.join(paths::SCHEMA_FILE)).await?,
                index: file_hash(&directory.join(paths::IMAGES_INDEX_FILE)).await?,
            };
            self.migration_complete.store(false, Ordering::Release);
            record_phase(&journal_path, &journal).await?;
            journal
        };
        if journal.phase >= Phase::Verified {
            return Ok(journal.report);
        }
        let config: DatasetConfig = read_toml(&self.dataset_path()).await?;
        if config.dataset_id != journal.dataset {
            return Err(invalid("migration dataset mismatch"));
        }
        for (phase, file, hash, source) in [
            (
                Phase::Config,
                paths::DATASET_FILE,
                journal.config.clone(),
                Some(&journal.source_config),
            ),
            (
                Phase::Schema,
                paths::SCHEMA_FILE,
                journal.schema.clone(),
                journal.source_schema.as_ref(),
            ),
            (
                Phase::Index,
                paths::IMAGES_INDEX_FILE,
                journal.index.clone(),
                journal.source_index.as_ref(),
            ),
        ] {
            let target = self.root.join(file);
            if journal.phase < phase {
                let staged = directory.join(file);
                let bytes = tokio::fs::read(&staged).await.with_path(&staged)?;
                if blake3::hash(&bytes).to_hex().as_str() != hash {
                    return Err(invalid("v4 staged artifact hash mismatch"));
                }
                let current = optional_hash(&target).await?;
                if current.as_ref() != Some(&hash) {
                    if current.as_ref() != source {
                        return Err(invalid("source changed after v4 staging"));
                    }
                    crate::fsjson::write_bytes_atomic(&target, &bytes).await?;
                }
                journal.phase = phase;
                record_phase(&journal_path, &journal).await?;
            }
            if file_hash(&target).await? != hash {
                return Err(invalid("v4 published artifact hash mismatch"));
            }
        }
        let config = read_toml(&self.dataset_path()).await?;
        let index = read_json(&self.images_index_path()).await?;
        let (report, _) = self
            .scan_upgrade(&config, &index, journal.phase < Phase::States)
            .await?;
        if report != journal.report {
            return Err(invalid("v4 replay verification failed"));
        }
        journal.phase = Phase::States;
        record_phase(&journal_path, &journal).await?;
        journal.phase = Phase::Verified;
        record_phase(&journal_path, &journal).await?;
        Ok(report)
    }

    pub async fn activate_v4(&self) -> StorageResult<()> {
        let mut journal = self
            .v4_journal()
            .await?
            .ok_or_else(|| invalid("upgrade required"))?;
        if journal.phase == Phase::Active {
            self.admit_v4().await?;
            return Ok(());
        }
        if journal.phase != Phase::Verified || self.v4_report().await? != journal.report {
            return Err(invalid("verified v4 generation required"));
        }
        for (path, hash) in [
            (self.dataset_path(), journal.config.as_str()),
            (self.schema_path(), &journal.schema),
            (self.images_index_path(), &journal.index),
        ] {
            if file_hash(&path).await? != hash {
                return Err(invalid("verified v4 artifact changed"));
            }
        }
        journal.phase = Phase::Active;
        record_phase(&self.v4_directory().join(JOURNAL), &journal).await
    }
}

#[cfg(test)]
tokio::task_local! { static CRASH: Phase; }

async fn record_phase(path: &Path, journal: &Journal) -> StorageResult<()> {
    write_json_atomic(path, journal).await?;
    #[cfg(test)]
    if CRASH
        .try_with(|phase| *phase == journal.phase)
        .unwrap_or(false)
    {
        return Err(invalid("injected crash after v4 journal commit"));
    }
    Ok(())
}

async fn optional_hash(path: &Path) -> StorageResult<Option<String>> {
    if tokio::fs::try_exists(path).await.with_path(path)? {
        Ok(Some(file_hash(path).await?))
    } else {
        Ok(None)
    }
}

async fn file_hash(path: &Path) -> StorageResult<String> {
    Ok(blake3::hash(&tokio::fs::read(path).await.with_path(path)?)
        .to_hex()
        .to_string())
}

impl DatasetRepository {
    /// Compare two disposable copies through the production readers and exporters.
    pub async fn verify_v4_copy(
        &self,
        upgraded: &DatasetRepository,
        additional_exports: &[labello_domain::ExportOptions],
    ) -> StorageResult<()> {
        let before = self.load_dataset_config().await?;
        let upgraded = DatasetRepository::new(upgraded.root());
        let journal = upgraded
            .v4_journal()
            .await?
            .ok_or_else(|| invalid("missing v4 generation"))?;
        if journal.phase < Phase::Verified {
            return Err(invalid("complete upgrade before verifying"));
        }
        // Admit only this private rehearsal reader. No admission marker is written.
        upgraded.v4_active.store(true, Ordering::Release);
        upgraded.migration_complete.store(true, Ordering::Release);
        let after = upgraded.load_dataset_config().await?;
        if before.schema_version != 3
            || after.schema_version != 4
            || before.dataset_id != after.dataset_id
        {
            return Err(invalid(
                "expected matching legacy and upgraded rehearsal copies",
            ));
        }
        let original = DatasetConfig::from_metadata(&before);
        let mut next = DatasetConfig::from_metadata(&after);
        let record = next
            .migration_history
            .pop()
            .ok_or_else(|| invalid("missing upgrade record"))?;
        if (record.from_version, record.to_version) != (3, 4) {
            return Err(invalid("unexpected migration record"));
        }
        next.schema_version = original.schema_version;
        next.pose_templates.clear();
        if original != next {
            return Err(invalid("dataset configuration changed across upgrade"));
        }
        let cut = now();
        if self.v4_report().await? != upgraded.v4_report().await?
            || self.compute_dataset_stats_at(cut).await?
                != upgraded.compute_dataset_stats_at(cut).await?
            || self.task_completion_counts().await? != upgraded.task_completion_counts().await?
            || self.task_annotation_counts().await? != upgraded.task_annotation_counts().await?
        {
            return Err(invalid(
                "replay, statistics or completeness differ on rehearsal copy",
            ));
        }
        let mut next_index = upgraded.load_images_index().await?;
        next_index.schema_version = 3;
        if next_index != self.load_images_index().await? {
            return Err(invalid("index membership changed"));
        }
        use labello_domain::{ExportClassSelection, ExportOptions, ExportProfile, ExportSplit};
        let mut selections = additional_exports.to_vec();
        for task in &before.tasks {
            for class_id in &task.class_ids {
                let options = ExportOptions {
                    profile: match task.annotation_type {
                        AnnotationType::BoundingBox => ExportProfile::UltralyticsYoloDetectV1,
                        AnnotationType::Skeleton => ExportProfile::UltralyticsYoloPoseV1,
                    },
                    classes: [ExportClassSelection {
                        task_id: task.task_id.clone(),
                        class_id: class_id.clone(),
                    }]
                    .into(),
                    splits: ExportSplit::all(),
                    fallback_split: ExportSplit::Train,
                    split_choices: Default::default(),
                };
                selections.push(options);
            }
        }
        for options in selections {
            let previous = crate::export::rehearsal_manifest(self, options.clone()).await?;
            let next = crate::export::rehearsal_manifest(&upgraded, options).await?;
            if previous != next {
                return Err(invalid("export content or eligibility changed"));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;

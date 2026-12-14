mod work;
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
    #[serde(default)]
    mappings: BTreeMap<TaskId, BTreeMap<ImageId, OperatorMapping>>,
    #[serde(default)]
    colours: Option<ColourJournal>,
    #[serde(default)]
    work: Option<work::WorkJournal>,
    report: ReplayReport,
}

#[derive(Serialize, Deserialize)]
struct ColourJournal {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source: Option<String>,
    target: String,
    #[serde(flatten)]
    migration: labello_domain::class_palette::ColourMigration,
    complete: bool,
}

/// An explicit operator choice for one ambiguous task and image in a v4 report.
#[derive(Clone, Debug)]
pub struct PoseMappingChoice {
    pub task: TaskId,
    pub image: ImageId,
    pub revision: String,
    pub slots: BTreeMap<String, Option<String>>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct OperatorMapping {
    target: Option<labello_domain::TemplatePin>,
    slots: BTreeMap<String, Option<String>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum CacheMode {
    Verify,
    RefreshOlder,
    Rebuild,
}

impl Journal {
    fn sealed_report(&self) -> &ReplayReport {
        self.work
            .as_ref()
            .and_then(|w| w.active_source.as_ref())
            .map_or(&self.report, |generation| &generation.report)
    }

    fn validate_mapping(
        &self,
        config: &DatasetConfig,
        task: &TaskId,
        image: &ImageId,
        choice: &OperatorMapping,
    ) -> StorageResult<()> {
        if !self
            .report
            .ambiguous_images
            .get(task)
            .is_some_and(|images| images.contains(image))
        {
            return Err(invalid("unexpected mapping for task and image"));
        }
        let revision = config
            .pose_templates
            .get(task)
            .and_then(|history| history.revisions.first());
        if choice.target != revision.map(TemplateRevision::pin).transpose()?
            || choice.target.as_ref().map(|pin| &pin.revision)
                != self.report.target_revisions.get(task)
            || (revision.is_none()
                && config
                    .tasks
                    .iter()
                    .any(|t| &t.task_id == task && t.annotation_type == AnnotationType::Skeleton))
        {
            return Err(invalid("mapping target differs from the selected layout"));
        }
        let source = self
            .report
            .historical_slots
            .get(task)
            .and_then(|images| images.get(image));
        if !choice.slots.keys().eq(source.into_iter().flatten()) {
            return Err(invalid("account for each historical slot"));
        }
        let mut targets = BTreeSet::new();
        for name in choice.slots.values().flatten() {
            if !revision.is_some_and(|r| r.layout.keypoints.iter().any(|k| &k.name == name))
                || !targets.insert(name)
            {
                return Err(invalid(
                    "expected a distinct slot in the selected pose layout",
                ));
            }
        }
        Ok(())
    }

    fn seal_mapping(
        &mut self,
        config: &DatasetConfig,
        choice: PoseMappingChoice,
    ) -> StorageResult<bool> {
        let PoseMappingChoice {
            task,
            image,
            revision,
            slots,
        } = choice;
        let pin = config
            .pose_templates
            .get(&task)
            .and_then(|h| h.revisions.first())
            .map(TemplateRevision::pin)
            .transpose()?;
        if pin
            .as_ref()
            .map_or("historical-only", |p| p.revision.as_str())
            != revision
        {
            return Err(invalid("target differs from the selected layout"));
        }
        let mapping = OperatorMapping { target: pin, slots };
        self.validate_mapping(config, &task, &image, &mapping)?;
        let choices = self.mappings.entry(task).or_default();
        if choices.get(&image) == Some(&mapping) {
            return Ok(false);
        }
        if self.phase == Phase::Active || choices.contains_key(&image) {
            return Err(invalid("mapping already sealed"));
        }
        choices.insert(image, mapping);
        Ok(true)
    }

    fn validate_mappings(&self, config: &DatasetConfig) -> StorageResult<()> {
        for (task, images) in &self.mappings {
            for (image, choice) in images {
                self.validate_mapping(config, task, image, choice)?;
            }
        }
        for (task, images) in &self.report.ambiguous_images {
            for image in images {
                if !self
                    .mappings
                    .get(task)
                    .is_some_and(|choices| choices.contains_key(image))
                {
                    return Err(invalid(
                        "unresolved pose mappings. Run map-plan or map each reported task and image",
                    ));
                }
            }
        }
        Ok(())
    }
}

/// Digests cover active, detached and historical images, including empty histories.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReplayReport {
    pub images: usize,
    pub events: u64,
    #[serde(default)]
    pub conversion_images: usize,
    pub replay_digest: String,
    #[serde(default)]
    pub target_revisions: BTreeMap<TaskId, String>,
    #[serde(default)]
    pub historical_slots: BTreeMap<TaskId, BTreeMap<ImageId, BTreeSet<String>>>,
    pub ambiguous_tasks: BTreeSet<TaskId>,
    pub ambiguous_images: BTreeMap<TaskId, BTreeSet<ImageId>>,
}

/// Keep one hash stream per historical encoding, never a mixture of the two.
/// Fork only at the first event prefix where the encodings actually differ.
#[derive(Default)]
struct ReplayDigest {
    canonical: blake3::Hasher,
    with_drafts: Option<blake3::Hasher>,
}

impl ReplayDigest {
    fn record(&mut self, hash: blake3::Hash, draft_hash: Option<blake3::Hash>) {
        if let Some(alternate) = draft_hash {
            self.with_drafts
                .get_or_insert_with(|| self.canonical.clone())
                .update(alternate.as_bytes());
        } else if let Some(other) = &mut self.with_drafts {
            other.update(hash.as_bytes());
        }
        self.canonical.update(hash.as_bytes());
    }

    fn finish(self, seal: Option<&ReplayReport>) -> String {
        if let (Some(other), Some(expected)) = (self.with_drafts, seal) {
            let digest = other.finalize().to_hex();
            if digest.as_str() == expected.replay_digest {
                return digest.to_string();
            }
        }
        self.canonical.finalize().to_hex().to_string()
    }
}

fn change_pose(
    change: &labello_domain::ReviewCorrectionChange,
) -> Option<&labello_domain::SkeletonGeometry> {
    use labello_domain::{MigrationReviewCorrection, ReviewCorrectionChange};
    match change {
        ReviewCorrectionChange::Add { geometry, .. }
        | ReviewCorrectionChange::Edit { geometry, .. } => geometry.as_skeleton(),
        ReviewCorrectionChange::MigrationObject {
            replacement: MigrationReviewCorrection::Skeleton { skeleton },
            ..
        } => Some(skeleton),
        _ => None,
    }
}

fn observe_pose_geometry(
    payload: &EventPayload,
    config: &DatasetConfig,
    state: &ImageState,
    mut observe: impl FnMut(&TaskId, &labello_domain::SkeletonGeometry, bool),
) {
    use labello_domain::{AnnotationOrigin, AnnotationVersion, WorkflowEvent};
    let mut observe_annotation = |annotation: &AnnotationVersion| {
        if let Some(pose) = annotation.geometry.as_skeleton() {
            observe(&annotation.task_id, pose, false);
        }
        if let AnnotationOrigin::Prelabel { prelabel } = &annotation.origin
            && let Some(pose) = prelabel.predicted_geometry.as_skeleton()
        {
            observe(&annotation.task_id, pose, false);
        }
    };
    match payload {
        EventPayload::Workflow { event } => {
            let task = event.task_id();
            let proven = |assignment| {
                config
                    .tasks
                    .iter()
                    .find(|t| &t.task_id == task)
                    .zip(state.workflow_assignments.get(assignment))
                    .and_then(|(definition, context)| TemplateRevision::legacy(definition, context))
                    .is_some()
            };
            match event.as_ref() {
                WorkflowEvent::DraftSaved {
                    assignment_id,
                    geometry,
                    ..
                } => {
                    if let Some(pose) = geometry.as_skeleton() {
                        observe(task, pose, proven(assignment_id));
                    }
                }
                WorkflowEvent::EditsSaved {
                    assignment_id,
                    edits,
                    ..
                } => {
                    let proven = proven(assignment_id);
                    for pose in edits.changes.iter().filter_map(change_pose) {
                        observe(task, pose, proven);
                    }
                }
                WorkflowEvent::Prepared { preparation, .. } => {
                    for hint in &preparation.prelabels {
                        if let Some(pose) = hint.geometry.as_skeleton() {
                            observe(task, pose, false);
                        }
                        if let Some(pose) = hint
                            .evidence
                            .as_ref()
                            .and_then(|e| e.predicted_geometry.as_skeleton())
                        {
                            observe(task, pose, false);
                        }
                    }
                }
                _ => {}
            }
        }
        EventPayload::ReviewCorrectionSubmitted {
            assignment,
            submission,
            ..
        } => {
            for pose in submission.changes.iter().filter_map(change_pose) {
                observe(&assignment.task_id, pose, false);
            }
        }
        EventPayload::AnnotationVersionCreated { annotation, .. } => observe_annotation(annotation),
        EventPayload::ReviewerCorrectionRecorded { annotation, .. } => {
            observe_annotation(annotation)
        }
        EventPayload::ImportInitialized { annotations, .. } => {
            for annotation in annotations {
                observe_annotation(annotation);
            }
        }
        _ => {}
    }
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
        self.validate_admission(&journal).await?;
        *self.images_index_cache.write().await = None;
        self.v4_active.store(true, Ordering::Release);
        Ok(true)
    }

    async fn validate_admission(&self, journal: &Journal) -> StorageResult<()> {
        let config: DatasetConfig = read_toml(&self.dataset_path()).await?;
        if config.schema_version != 4 || config.dataset_id != journal.dataset {
            return Err(invalid("v4 journal does not match dataset"));
        }
        let colours_ready = match &journal.colours {
            Some(record) => record.complete && record.target == journal.config,
            None => journal.phase == Phase::Active, // Previously activated by the pre-colour upgrader.
        };
        if !journal.work.as_ref().is_some_and(|w| w.complete) {
            return Err(invalid("work migration incomplete; resume upgrade"));
        }
        if !colours_ready {
            return Err(invalid("incomplete class colour migration; resume upgrade"));
        }
        config.validate_pose_templates()?;
        journal.validate_mappings(&config)
    }

    /// Deployment readiness must never initiate migration on the live root.
    pub async fn check_deployment_inventory(
        &self,
        id: &labello_domain::DatasetId,
    ) -> StorageResult<()> {
        let config: DatasetConfig = read_toml(&self.dataset_path()).await?;
        if config.dataset_id != *id {
            return Err(invalid("dataset inventory identity mismatch"));
        }
        config.validate_pose_templates()?;
        if self.v4_journal().await?.is_some() || config.schema_version == 4 {
            let reader = DatasetRepository::new(self.root());
            if !reader.admit_v4().await? {
                return Err(invalid("v4 dataset is not active"));
            }
            reader.read_index(&reader.images_index_path()).await?;
        } else {
            labello_domain::validate_supported_schema_version(config.schema_version)?;
        }
        Ok(())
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
        caches: CacheMode,
        seal: Option<&ReplayReport>,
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
                if tokio::fs::try_exists(entry.path().join(paths::EVENTS_FILE))
                    .await
                    .with_path(entry.path())?
                {
                    ids.insert(ImageId::from(name));
                }
            }
        }
        let mut historical_slots = BTreeMap::<TaskId, BTreeMap<ImageId, BTreeSet<String>>>::new();
        let mut histories = BTreeMap::new();
        let mut ambiguous_images: BTreeMap<TaskId, BTreeSet<ImageId>> = BTreeMap::new();
        let mut digest = ReplayDigest::default();
        let journal = self.v4_journal().await?;
        let work = journal.as_ref().and_then(|journal| journal.work.as_ref());
        let mut events = 0;
        let mut conversion_images = 0;
        for id in &ids {
            id.validate_path_segment()
                .map_err(|_| invalid("invalid image ID in v4 migration"))?;
            let mut state = ImageState::new(id.clone());
            let path = self.events_path(id);
            let text = events::read_event_log(&path).await?;
            let prefix = if let Some(record) = work.and_then(|w| w.images.get(id)) {
                if blake3::hash(text.as_bytes()).to_hex().as_str() != record.target {
                    return Err(invalid("published work differs from the staged generation"));
                }
                let prefix = text
                    .get(..record.length)
                    .ok_or_else(|| invalid("missing historical event prefix"))?;
                if blake3::hash(prefix.as_bytes()).to_hex().as_str() != record.source {
                    return Err(invalid("historical event prefix differs"));
                }
                prefix
            } else {
                &text
            };
            digest.record(blake3::hash(prefix.as_bytes()), None);
            let source_events = events::parse_event_log(&path, prefix)?;
            for event in &source_events {
                if event.schema_version == 4 && config.schema_version != 4 {
                    return Err(invalid("legacy dataset already contains v4 history"));
                }
                state.apply_event(event)?;
                let mut observe =
                    |task: &TaskId, pose: &labello_domain::SkeletonGeometry, proven: bool| {
                        historical_slots
                            .entry(task.clone())
                            .or_default()
                            .entry(id.clone())
                            .or_default()
                            .extend(pose.keypoints.iter().map(|point| point.name.clone()));
                        if !proven {
                            ambiguous_images
                                .entry(task.clone())
                                .or_default()
                                .insert(id.clone());
                        }
                    };
                observe_pose_geometry(&event.payload, config, &state, &mut observe);
                let draft_hash = if seal.is_some() {
                    state.legacy_draft_projection_hash().with_json_path(&path)?
                } else {
                    None
                };
                let bytes = state
                    .with_review_projection(3, serde_json::to_vec)
                    .with_json_path(&path)?;
                digest.record(blake3::hash(&bytes), draft_hash);
                events += 1;
            }
            conversion_images += usize::from(!state.conversions.is_empty());
            digest.record(blake3::hash(id.as_str().as_bytes()), None);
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
                    if state
                        .workflow_assignments
                        .get(&assignment.assignment_id)
                        .and_then(|context| TemplateRevision::legacy(task, context))
                        .is_none()
                    {
                        ambiguous_images
                            .entry(task.task_id.clone())
                            .or_default()
                            .insert(id.clone());
                    }
                }
            }
            if prefix.len() != text.len() {
                let suffix = &text[prefix.len()..];
                let records = events::parse_event_log(&path, suffix)?;
                let [record] = records.as_slice() else {
                    return Err(invalid("expected exactly one cutover record"));
                };
                let EventPayload::WorkItemsMigrated { work } = &record.payload else {
                    return Err(invalid("unexpected cutover event"));
                };
                state.bounding_box_visibility = Some(config.bounding_box_visibility);
                let expected = state.plan_cutover(&config.tasks, &source_events)?;
                if **work != expected {
                    return Err(invalid("cutover records differ from source replay"));
                }
                state.apply_event(record)?;
                crate::assignment::verify_cutover_queue(&state, config)?;
            } else if work.is_some_and(|w| w.complete) {
                let previous_visibility = state
                    .bounding_box_visibility
                    .replace(config.bounding_box_visibility);
                let expected = state.plan_cutover(&config.tasks, &source_events)?;
                state.bounding_box_visibility = previous_visibility;
                if expected != labello_domain::CutoverWork::default() {
                    return Err(invalid("expected work missing from migration journal"));
                }
            }
            if caches == CacheMode::Rebuild {
                write_json_atomic(&self.state_path(id), &state).await?;
                #[cfg(test)]
                kill_boundary("published-cache");
            }
            if config.schema_version == 4
                && !journal
                    .as_ref()
                    .is_some_and(|j| j.phase == Phase::Active && j.work.is_none())
            {
                let path = self.state_path(id);
                let mut cached = read_json::<ImageState>(&path).await?;
                let older = cached.review_projection_version < state.review_projection_version;
                if older && caches == CacheMode::RefreshOlder {
                    write_json_atomic(&path, &state).await?;
                    cached = read_json(&path).await?;
                }
                let matches = if older && caches == CacheMode::Verify {
                    // Compare exactly what the old writer could have stored.
                    state.with_review_projection(cached.review_projection_version, |old| {
                        old == &cached
                    })
                } else {
                    state == cached
                };
                if !matches {
                    return Err(invalid("v4 image cache differs from authoritative replay"));
                }
            }
        }
        for task in config
            .tasks
            .iter()
            .filter(|t| t.annotation_type == AnnotationType::Skeleton)
        {
            if let Some(revision) = TemplateRevision::from_task(task) {
                histories
                    .entry(task.task_id.clone())
                    .or_insert_with(|| TemplateHistory {
                        revisions: vec![revision],
                        mappings: vec![],
                        presentation: BTreeMap::new(),
                    });
            }
        }
        historical_slots.retain(|task, images| {
            images.retain(|image, _| {
                ambiguous_images
                    .get(task)
                    .is_some_and(|ids| ids.contains(image))
            });
            !images.is_empty()
        });
        Ok((
            ReplayReport {
                historical_slots,
                conversion_images,
                images: ids.len(),
                events,
                replay_digest: digest.finish(seal),
                target_revisions: histories
                    .iter()
                    .filter(|(task, _)| ambiguous_images.contains_key(*task))
                    .map(|(task, history)| Ok((task.clone(), history.revisions[0].pin()?.revision)))
                    .collect::<StorageResult<_>>()?,
                ambiguous_tasks: ambiguous_images.keys().cloned().collect(),
                ambiguous_images,
            },
            histories,
        ))
    }

    /// Read-only inventory. Never opens the automatic legacy migration path.
    pub async fn v4_report(&self) -> StorageResult<ReplayReport> {
        let journal = self.v4_journal().await?;
        self.replay_report(
            CacheMode::Verify,
            journal.as_ref().map(Journal::sealed_report),
        )
        .await
    }

    async fn replay_report(
        &self,
        caches: CacheMode,
        seal: Option<&ReplayReport>,
    ) -> StorageResult<ReplayReport> {
        let config: DatasetConfig = read_toml(&self.dataset_path()).await?;
        labello_domain::validate_event_schema_version(config.schema_version)?;
        let path = self.images_index_path();
        let index: ImagesIndex = if tokio::fs::try_exists(&path).await.with_path(&path)? {
            read_json(&path).await?
        } else {
            ImagesIndex::default()
        };
        labello_domain::validate_event_schema_version(index.schema_version)?;
        Ok(self.scan_upgrade(&config, &index, caches, seal).await?.0)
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
            let (report, templates) = self
                .scan_upgrade(&config, &index, CacheMode::Verify, None)
                .await?;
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
                mappings: BTreeMap::new(),
                report,
                colours: None,
                work: None,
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
            self.upgrade_colours(&mut journal).await?;
            self.migrate_work(&mut journal).await?;
            let report = journal
                .work
                .and_then(|work| work.active_source)
                .map_or(journal.report, |generation| generation.report);
            if journal.phase == Phase::Verified
                && self
                    .replay_report(CacheMode::RefreshOlder, Some(&report))
                    .await?
                    != report
            {
                return Err(invalid("v4 replay verification failed"));
            }
            return Ok(report);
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
                    #[cfg(test)]
                    kill_boundary(&format!("published-{phase:?}"));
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
            .scan_upgrade(
                &config,
                &index,
                if journal.phase < Phase::States {
                    CacheMode::Rebuild
                } else {
                    CacheMode::RefreshOlder
                },
                Some(&journal.report),
            )
            .await?;
        if report != journal.report {
            return Err(invalid("v4 replay verification failed"));
        }
        journal.phase = Phase::States;
        record_phase(&journal_path, &journal).await?;
        journal.phase = Phase::Verified;
        record_phase(&journal_path, &journal).await?;
        self.upgrade_colours(&mut journal).await?;
        self.migrate_work(&mut journal).await?;
        Ok(report)
    }

    /// Used under the configuration writer lock after dataset admission.
    pub async fn colours_migrated(&self) -> StorageResult<bool> {
        if self.artifact_version() != 4 {
            return Ok(false);
        }
        Ok(self
            .v4_journal()
            .await?
            .and_then(|j| j.colours)
            .is_some_and(|record| record.complete))
    }

    /// Recorded capacity warnings for the offline cutover log, including resumed runs.
    pub async fn v4_palette_capacity_warnings(
        &self,
    ) -> StorageResult<Vec<labello_domain::class_palette::PaletteCapacity>> {
        self.v4_journal()
            .await?
            .and_then(|j| j.colours)
            .filter(|c| c.complete)
            .map(|record| record.migration.palette_capacity)
            .ok_or_else(|| invalid("colour migration incomplete"))
    }

    async fn upgrade_colours(&self, journal: &mut Journal) -> StorageResult<()> {
        if journal.colours.as_ref().is_some_and(|c| c.complete) {
            return Ok(());
        }
        let writer = self.offline_config_writer().await;
        let directory = self.v4_directory();
        let staged = directory.join("class-colours.toml");
        let path = self.dataset_path();
        let current = file_hash(&path).await?;
        if journal.colours.is_none() {
            if journal.phase != Phase::Active && current != journal.config {
                return Err(invalid(
                    "verified configuration changed before colour migration",
                ));
            }
            let mut config: DatasetConfig = read_toml(&path).await?;
            if config.schema_version != 4 || config.dataset_id != journal.dataset {
                return Err(invalid("v4 journal does not match dataset"));
            }
            // Active roots can have legitimate saves since activation. Pin the
            // source we are staging in the same journal write as the target.
            journal.config.clone_from(&current);
            let migration =
                labello_domain::class_palette::migrate_colours(&mut config.label_classes);
            let target = if migration.changes.is_empty() {
                current.clone()
            } else {
                let mut document: toml::Table = read_toml(&path).await?;
                let classes = document
                    .get_mut("labelClasses")
                    .and_then(|v| v.as_array_mut())
                    .ok_or_else(|| invalid("missing class rows"))?;
                for (row, class) in classes.iter_mut().zip(config.label_classes) {
                    row["color"] = class.color.into();
                }
                write_toml_atomic(&staged, &document).await?;
                file_hash(&staged).await?
            };
            journal.colours = Some(ColourJournal {
                source: Some(current.clone()),
                target,
                migration,
                complete: false,
            });
            record_phase(&directory.join(JOURNAL), journal).await?;
            #[cfg(test)]
            kill_boundary("colour-prepared");
        }
        #[cfg(test)]
        if COLOUR_CRASH
            .try_with(|published| !published)
            .unwrap_or(false)
        {
            return Err(invalid("injected crash before colour publication"));
        }
        let record = journal.colours.as_mut().expect("prepared colour journal");
        if current != record.target {
            if current != journal.config {
                return Err(invalid("configuration changed during colour migration"));
            }
            let bytes = tokio::fs::read(&staged).await.with_path(&staged)?;
            if blake3::hash(&bytes).to_hex().as_str() != record.target {
                return Err(invalid("staged colour configuration hash mismatch"));
            }
            writer.publish_upgrade(&bytes).await?;
            #[cfg(test)]
            kill_boundary("colour-published");
        }
        #[cfg(test)]
        if COLOUR_CRASH
            .try_with(|published| *published)
            .unwrap_or(false)
        {
            return Err(invalid("injected crash after colour publication"));
        }
        journal.config.clone_from(&record.target);
        record.complete = true;
        record_phase(&directory.join(JOURNAL), journal).await?;
        #[cfg(test)]
        kill_boundary("colour-complete");
        Ok(())
    }

    /// Bind this image's ambiguous history to the named layout for future work.
    /// Positional historical geometry remains immutable.
    pub async fn map_v4(
        &self,
        task: TaskId,
        image: ImageId,
        revision: &str,
        slots: BTreeMap<String, Option<String>>,
    ) -> StorageResult<()> {
        let choice = PoseMappingChoice {
            task,
            image,
            revision: revision.to_owned(),
            slots,
        };
        self.apply_v4_choices(vec![choice], false).await
    }

    /// Check the entire stopped-copy plan before publishing any new choice.
    /// A retry must agree with every mapping already sealed by either command.
    pub async fn map_v4_plan(&self, choices: Vec<PoseMappingChoice>) -> StorageResult<()> {
        self.apply_v4_choices(choices, true).await
    }

    async fn apply_v4_choices(
        &self,
        choices: Vec<PoseMappingChoice>,
        complete_plan: bool,
    ) -> StorageResult<()> {
        let mut journal = self
            .v4_journal()
            .await?
            .ok_or_else(|| invalid("upgrade required"))?;
        if journal.phase < Phase::Verified {
            return Err(invalid("expected a verified upgrade"));
        }
        if complete_plan {
            let expected: usize = journal
                .report
                .ambiguous_images
                .values()
                .map(BTreeSet::len)
                .sum();
            let unique = choices
                .iter()
                .map(|c| (&c.task, &c.image))
                .collect::<BTreeSet<_>>();
            if choices.len() != expected || unique.len() != expected {
                return Err(invalid(
                    "expected one mapping for every ambiguous task and image",
                ));
            }
        }
        let config: DatasetConfig = read_toml(&self.dataset_path()).await?;
        let mut changed = false;
        for choice in choices {
            changed |= journal.seal_mapping(&config, choice)?;
        }
        if changed {
            record_phase(&self.v4_directory().join(JOURNAL), &journal).await?;
        }
        self.migrate_work(&mut journal).await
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
        self.validate_activation(&journal, CacheMode::RefreshOlder)
            .await?;
        journal.phase = Phase::Active;
        record_phase(&self.v4_directory().join(JOURNAL), &journal).await
    }

    async fn validate_activation(&self, journal: &Journal, caches: CacheMode) -> StorageResult<()> {
        let active = journal.work.as_ref().and_then(|w| w.active_source.as_ref());
        if journal.phase < Phase::Verified
            || &self
                .replay_report(caches, Some(journal.sealed_report()))
                .await?
                != journal.sealed_report()
        {
            return Err(invalid("verified v4 generation required"));
        }
        for (path, hash) in [
            (
                self.dataset_path(),
                active.map_or(&journal.config, |g| &g.config).as_str(),
            ),
            (self.schema_path(), &journal.schema),
            (
                self.images_index_path(),
                active.map_or(&journal.index, |g| &g.index),
            ),
        ] {
            if file_hash(&path).await? != hash {
                return Err(invalid("verified v4 artifact changed"));
            }
        }
        self.validate_admission(journal).await
    }
}

#[cfg(test)]
pub(super) fn kill_boundary(boundary: &str) {
    // Only a fresh test child sets this variable. SIGKILL skips all destructors.
    if std::env::var("LABELLO_TEST_CUTOVER_KILL").as_deref() == Ok(boundary) {
        std::process::Command::new("kill")
            .args(["-KILL", &std::process::id().to_string()])
            .status()
            .expect("send SIGKILL to the rehearsal child");
        unreachable!("SIGKILL returned");
    }
}

#[cfg(test)]
tokio::task_local! { static COLOUR_CRASH: bool; }

#[cfg(test)]
tokio::task_local! { static CRASH: Phase; }

async fn record_phase(path: &Path, journal: &Journal) -> StorageResult<()> {
    // Only the offline migration writer owns staging files in this directory.
    let directory = path.parent().expect("journal directory");
    let mut entries = tokio::fs::read_dir(directory).await.with_path(directory)?;
    while let Some(entry) = entries.next_entry().await.with_path(directory)? {
        if entry
            .file_name()
            .to_str()
            .and_then(|name| name.strip_prefix("journal.tmp-"))
            .is_some_and(|id| id.len() == 32 && uuid::Uuid::parse_str(id).is_ok())
            && entry.file_type().await.with_path(entry.path())?.is_file()
        {
            tokio::fs::remove_file(entry.path())
                .await
                .with_path(entry.path())?;
        }
    }
    write_json_atomic(path, journal).await?;
    #[cfg(test)]
    kill_boundary(&format!("{:?}", journal.phase));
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

// Hash immutable files at their relative paths. Skip only the migration output
// and live state projections. Snapshot members with those names remain covered.
fn inventory(root: &Path, dataset: bool) -> StorageResult<BTreeMap<PathBuf, blake3::Hash>> {
    let mut files = BTreeMap::new();
    if !root.try_exists().with_path(root)? {
        return Ok(files);
    }
    for entry in walkdir::WalkDir::new(root)
        .into_iter()
        .filter_entry(|entry| {
            !dataset || entry.path().strip_prefix(root).ok() != Some(Path::new(DIRECTORY))
        })
    {
        let entry = entry.map_err(|_| invalid("cannot enumerate rehearsal files"))?;
        let relative = entry.path().strip_prefix(root).expect("inventory root");
        if dataset
            && (matches!(
                relative.to_str(),
                Some(paths::DATASET_FILE | paths::IMAGES_INDEX_FILE | paths::SCHEMA_FILE)
            ) || (relative.starts_with(paths::ANNOTATIONS_DIR)
                && relative.components().count() == 3
                && relative.file_name() == Some(paths::STATE_FILE.as_ref())))
        {
            continue;
        }
        if entry.file_type().is_dir() {
            // Atomic publication can create annotation/cache and migration ancestor directories.
            continue;
        }
        if !entry.file_type().is_file() {
            return Err(invalid("unsupported rehearsal file type"));
        }
        let file = std::fs::File::open(entry.path()).with_path(entry.path())?;
        let digest = blake3::Hasher::new()
            .update_reader(file)
            .with_path(entry.path())?
            .finalize();
        files.insert(relative.to_owned(), digest);
    }
    Ok(files)
}

impl DatasetRepository {
    /// Compare two disposable copies through the production readers and exporters.
    pub async fn verify_v4_copy(
        &self,
        upgraded: &DatasetRepository,
        additional_exports: &[labello_domain::ExportOptions],
    ) -> StorageResult<()> {
        let baseline = DatasetRepository::new(self.root());
        let upgraded = DatasetRepository::new(upgraded.root());
        let journal = upgraded
            .v4_journal()
            .await?
            .ok_or_else(|| invalid("missing v4 generation"))?;
        upgraded
            .validate_activation(&journal, CacheMode::Verify)
            .await?;
        let work = journal
            .work
            .as_ref()
            .ok_or_else(|| invalid("missing work journal"))?;
        let active = work.active_source.as_ref();
        let mut verify_colours = active.is_none();
        let (config, index, schema) = if let Some(active) = active {
            let source = baseline
                .v4_journal()
                .await?
                .filter(|j| {
                    j.phase == Phase::Active && j.dataset == journal.dataset && j.work.is_none()
                })
                .ok_or_else(|| invalid("expected a pre-checkpoint active v4 baseline"))?;
            verify_colours = source.colours.is_none_or(|record| !record.complete);
            let config = if verify_colours {
                journal
                    .colours
                    .as_ref()
                    .and_then(|record| record.source.as_ref())
                    .ok_or_else(|| invalid("missing pre-colour generation"))?
            } else {
                &active.config
            };
            (config, Some(&active.index), Some(&work.schema_source))
        } else {
            (
                &journal.source_config,
                journal.source_index.as_ref(),
                journal.source_schema.as_ref(),
            )
        };
        if &file_hash(&baseline.dataset_path()).await? != config
            || optional_hash(&baseline.images_index_path()).await?.as_ref() != index
            || optional_hash(&baseline.schema_path()).await?.as_ref() != schema
        {
            return Err(invalid(
                "rehearsal artifacts differ from migration generation",
            ));
        }
        if active.is_some() {
            // Only this rehearsal reader can open the pinned pre-checkpoint copy.
            baseline.v4_active.store(true, Ordering::Release);
            baseline.migration_complete.store(true, Ordering::Release);
        }
        let before = baseline.load_dataset_config().await?;
        let source_files = inventory(self.root(), true)?;
        let mut candidate_files = inventory(upgraded.root(), true)?;
        for (image, record) in &work.images {
            let path = Path::new(paths::ANNOTATIONS_DIR)
                .join(image.as_str())
                .join(paths::EVENTS_FILE);
            let source = source_files
                .get(&path)
                .ok_or_else(|| invalid("work source log missing"))?;
            let candidate = candidate_files
                .get_mut(&path)
                .ok_or_else(|| invalid("work target log missing"))?;
            if source.to_hex().as_str() != record.source
                || candidate.to_hex().as_str() != record.target
            {
                return Err(invalid("rehearsal event generation differs"));
            }
            *candidate = *source;
        }
        if source_files != candidate_files {
            return Err(invalid("dataset files changed across upgrade"));
        }
        let controls = |root: &Path| {
            root.parent()
                .map(|p| p.join(".labello-server"))
                .ok_or_else(|| invalid("missing datasets root"))
        };
        if inventory(&controls(self.root())?, false)?
            != inventory(&controls(upgraded.root())?, false)?
        {
            return Err(invalid("private server controls changed across upgrade"));
        }
        for snapshot in upgraded.list_snapshots().await? {
            if snapshot.dataset_id != before.dataset_id {
                return Err(invalid("snapshot dataset identity differs"));
            }
            for record in &snapshot.imports {
                let root = format!("{}/{}", paths::IMPORTS_DIR, record.import_id);
                if record.manifest_path != format!("{root}/{}", paths::IMPORT_MANIFEST_FILE)
                    || record.source_objects_path
                        != format!("{root}/{}", paths::IMPORT_SOURCE_OBJECTS_FILE)
                    || ![&record.manifest_path, &record.source_objects_path]
                        .iter()
                        .all(|path| snapshot.files.iter().any(|file| &file.path == *path))
                {
                    return Err(invalid("snapshot import references differ"));
                }
            }
            upgraded
                .write_snapshot_archive(&snapshot.snapshot_id, &snapshot, std::io::sink())
                .with_path(upgraded.snapshots_dir())?;
        }
        // Admit only this private rehearsal reader. No admission marker is written.
        upgraded.v4_active.store(true, Ordering::Release);
        upgraded.migration_complete.store(true, Ordering::Release);
        let after = upgraded.load_dataset_config().await?;
        let source_version = if active.is_some() { 4 } else { 3 };
        if before.schema_version != source_version
            || after.schema_version != 4
            || before.dataset_id != after.dataset_id
        {
            return Err(invalid(
                "expected matching legacy and upgraded rehearsal copies",
            ));
        }
        if baseline.load_import_manifests().await? != upgraded.load_import_manifests().await? {
            return Err(invalid("committed import manifests differ"));
        }
        let mut original = DatasetConfig::from_metadata(&before);
        let mut next = DatasetConfig::from_metadata(&after);
        if verify_colours {
            let expected =
                labello_domain::class_palette::migrate_colours(&mut original.label_classes);
            if !journal
                .colours
                .as_ref()
                .is_some_and(|record| record.migration == expected)
            {
                return Err(invalid(
                    "recorded colour replacements differ from rehearsal",
                ));
            }
        }
        if active.is_none() {
            let record = next
                .migration_history
                .pop()
                .ok_or_else(|| invalid("missing upgrade record"))?;
            if (record.from_version, record.to_version) != (3, 4) {
                return Err(invalid("unexpected migration record"));
            }
            next.schema_version = original.schema_version;
            next.pose_templates.clear();
        }
        if original != next {
            return Err(invalid("dataset configuration changed across upgrade"));
        }
        let cut = now();
        // The source copy has no record of the candidate's digest encoding.
        let seal = journal.sealed_report();
        if baseline
            .replay_report(CacheMode::Verify, Some(seal))
            .await?
            != *seal
            || baseline.compute_dataset_stats_at(cut).await?
                != upgraded.compute_dataset_stats_at(cut).await?
            || baseline.task_completion_counts().await? != upgraded.task_completion_counts().await?
            || baseline.task_annotation_counts().await? != upgraded.task_annotation_counts().await?
        {
            return Err(invalid(
                "replay, statistics or completeness differ on rehearsal copy",
            ));
        }
        let mut next_index = upgraded.load_images_index().await?;
        next_index.schema_version = before.schema_version;
        if next_index != baseline.load_images_index().await? {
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
                    class_order: Default::default(),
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
            let previous = crate::export::rehearsal_manifest(&baseline, options.clone()).await?;
            let mut next = crate::export::rehearsal_manifest(&upgraded, options).await?;
            for row in next["images"]
                .as_array_mut()
                .ok_or_else(|| invalid("missing export images"))?
            {
                let image: ImageId = serde_json::from_value(row["imageId"].clone())
                    .with_json_path(upgraded.images_index_path())?;
                if journal
                    .work
                    .as_ref()
                    .is_some_and(|w| w.images.contains_key(&image))
                {
                    let sequence = row["eventSequence"]
                        .as_u64()
                        .and_then(|v| v.checked_sub(1))
                        .ok_or_else(|| invalid("invalid export event sequence"))?;
                    row["eventSequence"] = sequence.into();
                }
            }
            if previous != next {
                return Err(invalid("export content or eligibility changed"));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;

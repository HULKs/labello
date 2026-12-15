use super::*;

/// A workflow uses an image-ID ordered view of the digest-keyed index.
/// Keep only the most recent view. Every lookup still reads the committed
/// configuration, including roles, and pins the current index generation.
#[derive(Debug)]
pub(super) struct WorkflowDataset {
    index: std::sync::Weak<ImagesIndex>,
    config: DatasetMetadata,
    dataset: Arc<DatasetMetadata>,
}

/// Holds the dataset configuration write lock across reload, validation and publication.
pub struct ConfigWriter<'a> {
    repository: &'a DatasetRepository,
    previous_members: BTreeSet<UserId>,
    _guard: tokio::sync::RwLockWriteGuard<'a, ()>,
}

impl ConfigWriter<'_> {
    /// Publish the exact TOML bytes pinned by the offline upgrade journal.
    pub(super) async fn publish_upgrade(self, bytes: &[u8]) -> StorageResult<()> {
        let repo = self.repository;
        crate::fsjson::write_bytes_with_notice(
            &repo.dataset_path(),
            bytes,
            repo.progress_notice(crate::progress::Dirty::Config),
        )
        .await
    }

    pub async fn commit(self, metadata: &DatasetMetadata) -> StorageResult<()> {
        let removed = self
            .previous_members
            .difference(&members(metadata))
            .cloned()
            .collect::<BTreeSet<_>>();
        let notice = self.repository.notice().map(|(feed, change)| {
            if removed.is_empty() {
                (feed, change)
            } else {
                (
                    feed,
                    crate::changes::Change::MembershipRevoked(metadata.dataset_id.clone(), removed),
                )
            }
        });
        self.repository.write_config(metadata, notice).await
    }
}

fn images_by_id(index: &ImagesIndex) -> BTreeMap<ImageId, ImageRecord> {
    index
        .images_by_hash
        .values()
        .map(|record| (record.image_id.clone(), record.clone()))
        .collect()
}

fn members(config: &DatasetMetadata) -> BTreeSet<UserId> {
    config
        .role_assignments
        .iter()
        .filter(|grant| grant.dataset_id == config.dataset_id && !grant.roles.is_empty())
        .map(|grant| grant.user_id.clone())
        .collect()
}

impl DatasetRepository {
    async fn read_committed_dataset_config(&self) -> StorageResult<DatasetConfig> {
        if self.artifact_version() == 4 {
            let config: DatasetConfig = read_toml(&self.dataset_path()).await?;
            if config.schema_version != 4 {
                return Err(StorageError::InvalidAssignment(
                    "dataset version mismatch".into(),
                ));
            }
            Ok(config)
        } else {
            read_current_toml(&self.dataset_path()).await
        }
    }

    pub(super) async fn read_index(&self, path: &Path) -> StorageResult<ImagesIndex> {
        if self.artifact_version() == 4 {
            let index: ImagesIndex = read_json(path).await?;
            if index.schema_version != 4 {
                return Err(StorageError::InvalidAssignment(
                    "index version mismatch".into(),
                ));
            }
            Ok(index)
        } else {
            read_current_json(path).await
        }
    }

    // Admission is closed during upgrade. Use the normal writer lock without opening the dataset.
    pub(super) async fn offline_config_writer(&self) -> ConfigWriter<'_> {
        ConfigWriter {
            repository: self,
            previous_members: BTreeSet::new(),
            _guard: self.review_config_lock.write().await,
        }
    }

    pub async fn config_writer(&self) -> StorageResult<(ConfigWriter<'_>, DatasetMetadata)> {
        self.ensure_artifact_migration().await?;
        let guard = self.review_config_lock.write().await;
        let metadata = self.load_dataset_config().await?;
        Ok((
            ConfigWriter {
                repository: self,
                previous_members: members(&metadata),
                _guard: guard,
            },
            metadata,
        ))
    }

    pub async fn config_reader(
        &self,
    ) -> StorageResult<(tokio::sync::RwLockReadGuard<'_, ()>, DatasetMetadata)> {
        self.ensure_artifact_migration().await?;
        let guard = self.review_config_lock.read().await;
        Ok((guard, self.load_dataset_config().await?))
    }

    pub async fn initialize(&self, mut metadata: DatasetMetadata) -> StorageResult<()> {
        self.ensure_layout().await?;
        metadata.schema_version = SCHEMA_VERSION;
        metadata.updated_at = now();
        self.create_dataset(&metadata).await?;
        self.save_images_index(&ImagesIndex::default()).await?;
        write_json_atomic(&self.schema_path(), &self.schema_bundle()).await?;
        Ok(())
    }

    async fn create_dataset(&self, metadata: &DatasetMetadata) -> StorageResult<()> {
        if metadata.schema_version != self.artifact_version() {
            return Err(StorageError::InvalidAssignment(
                "dataset version mismatch".into(),
            ));
        }
        DatasetConfig::from_metadata(metadata).validate_pose_templates()?;
        validate_current_review_config(metadata)?;
        metadata.bounding_box_visibility.validate()?;
        validate_colours(metadata, &[], false)?;
        let path = self.dataset_path();
        let text = toml::to_string_pretty(&DatasetConfig::from_metadata(metadata))
            .with_toml_encode_path(&path)?;
        let notice = self.progress_notice(crate::progress::Dirty::Config);
        let temporary = path.with_extension(format!("tmp-{}", uuid::Uuid::now_v7().simple()));
        crate::fsjson::write_bytes_atomic(&temporary, text.as_bytes()).await?;
        let target = path.clone();
        tokio::task::spawn_blocking(move || {
            let result = match std::fs::hard_link(&temporary, &target) {
                Ok(()) => {
                    let result =
                        crate::fsjson::sync_directory(target.parent().expect("dataset directory"));
                    notice.publish();
                    result
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    Err(StorageError::AlreadyExists(target))
                }
                Err(source) => Err(StorageError::Io {
                    path: target,
                    source,
                }),
            };
            std::fs::remove_file(&temporary).with_path(&temporary)?;
            result
        })
        .await
        .map_err(|error| StorageError::Io {
            path,
            source: std::io::Error::other(error),
        })??;
        Ok(())
    }

    pub async fn load_dataset(&self) -> StorageResult<DatasetMetadata> {
        let mut metadata = self.load_dataset_config().await?;
        let index = self.load_images_index_shared().await?;
        metadata.images = images_by_id(&index);
        Ok(metadata)
    }

    pub(crate) async fn load_workflow_dataset(&self) -> StorageResult<Arc<DatasetMetadata>> {
        self.workflow_dataset(self.load_dataset_config().await?)
            .await
    }

    pub(crate) async fn workflow_dataset(
        &self,
        config: DatasetMetadata,
    ) -> StorageResult<Arc<DatasetMetadata>> {
        debug_assert!(config.images.is_empty());
        let index = self.load_images_index_shared().await?;
        let generation = Arc::downgrade(&index);
        let mut cached = self.workflow_dataset.lock().await;
        if let Some(view) = cached.as_ref()
            && view.index.ptr_eq(&generation)
            && view.config == config
        {
            return Ok(view.dataset.clone());
        }
        let mut dataset = config.clone();
        dataset.images = images_by_id(&index);
        let dataset = Arc::new(dataset);
        *cached = Some(WorkflowDataset {
            index: generation,
            config,
            dataset: dataset.clone(),
        });
        Ok(dataset)
    }

    pub async fn load_dataset_config(&self) -> StorageResult<DatasetMetadata> {
        self.ensure_artifact_migration().await?;
        let config = self.read_committed_dataset_config().await?;
        labello_domain::validate_preload_queue_size(config.preload_queue_size)?;
        config.validate_pose_templates()?;
        config.workflow_queue.validate()?;
        config.bounding_box_visibility.validate()?;
        Ok(config.into_metadata(BTreeMap::new()))
    }

    /// Serialize grant checks for a stream delivery with configuration publication.
    pub async fn load_committed_config(&self) -> StorageResult<DatasetMetadata> {
        let _guard = self.review_config_lock.read().await;
        self.load_dataset_config().await
    }

    pub async fn save_dataset(&self, metadata: &DatasetMetadata) -> StorageResult<()> {
        self.ensure_artifact_migration().await?;
        let _review_config_guard = self.review_config_lock.write().await;
        self.write_config(metadata, self.notice()).await
    }

    async fn write_config(
        &self,
        metadata: &DatasetMetadata,
        notice: crate::fsjson::Notice,
    ) -> StorageResult<()> {
        if metadata.schema_version != self.artifact_version() {
            return Err(StorageError::InvalidAssignment(
                "dataset version mismatch".into(),
            ));
        }
        DatasetConfig::from_metadata(metadata).validate_pose_templates()?;
        validate_current_review_config(metadata)?;
        let previous = self.read_committed_dataset_config().await?;
        validate_colours(
            metadata,
            &previous.label_classes,
            self.colours_migrated().await?,
        )?;
        if self.artifact_version() == 4 {
            for (id, history) in previous.pose_templates {
                metadata
                    .pose_templates
                    .get(&id)
                    .ok_or_else(|| {
                        StorageError::InvalidAssignment("template history removed".into())
                    })?
                    .validate_update(&history)?;
            }
        }
        metadata.bounding_box_visibility.validate()?;
        write_json_atomic(&self.schema_path(), &self.schema_bundle()).await?;
        self.ordered.invalidate(None);
        crate::fstoml::write_toml_with_notice(
            &self.dataset_path(),
            &DatasetConfig::from_metadata(metadata),
            crate::fsjson::Publication {
                notice,
                progress: Some(crate::progress::Invalidation(
                    self.progress.clone(),
                    crate::progress::Dirty::Config,
                )),
            },
        )
        .await?;
        self.stats_cache.invalidate();
        self.assignment_availability_cache.invalidate();
        Ok(())
    }

    pub async fn load_images_index(&self) -> StorageResult<ImagesIndex> {
        Ok(self.load_images_index_shared().await?.as_ref().clone())
    }

    pub(crate) async fn load_images_index_shared(&self) -> StorageResult<Arc<ImagesIndex>> {
        self.ensure_artifact_migration().await?;
        if let Some(index) = self.images_index_cache.read().await.as_ref() {
            return Ok(index.clone());
        }
        let mut cached = self.images_index_cache.write().await;
        if let Some(index) = cached.as_ref() {
            return Ok(index.clone());
        }
        let path = self.images_index_path();
        let index = if tokio::fs::try_exists(&path).await.with_path(&path)? {
            #[cfg(test)]
            self.images_index_loads.fetch_add(1, Ordering::Relaxed);
            self.read_index(&path).await?
        } else {
            ImagesIndex::default()
        };
        let index = Arc::new(index);
        *cached = Some(index.clone());
        Ok(index)
    }

    pub async fn image_count(&self) -> StorageResult<usize> {
        if !tokio::fs::try_exists(self.images_index_path())
            .await
            .with_path(self.images_index_path())?
        {
            return Ok(0);
        }
        if let Some(count) = self.read_image_count_hint().await? {
            return Ok(count);
        }
        Ok(self.load_images_index().await?.images_by_hash.len())
    }

    pub async fn load_image_record(&self, image_id: &ImageId) -> StorageResult<ImageRecord> {
        let index = self.load_images_index_shared().await?;
        if let Some(record) = image_id
            .as_str()
            .strip_prefix("img_")
            .and_then(|hash| index.images_by_hash.get(hash))
            .filter(|record| &record.image_id == image_id)
        {
            return Ok(record.clone());
        }
        // Imported and older IDs need not be hash-derived. Reuse the
        // image-ID view only when it covers this exact catalog.
        if let Some(view) = self.workflow_dataset.lock().await.as_ref()
            && view.index.ptr_eq(&Arc::downgrade(&index))
            && let Some(record) = view.dataset.images.get(image_id)
        {
            return Ok(record.clone());
        }
        index
            .images_by_hash
            .values()
            .find(|record| &record.image_id == image_id)
            .cloned()
            .ok_or_else(|| StorageError::NotFound(self.images_index_path()))
    }

    pub async fn save_images_index(&self, index: &ImagesIndex) -> StorageResult<()> {
        self.ensure_artifact_migration().await?;
        if index.schema_version != self.artifact_version() {
            return Err(StorageError::InvalidAssignment(
                "index version mismatch".into(),
            ));
        }
        let mut index = index.clone();
        index.image_count = index.images_by_hash.len();
        let _history_membership = self.review_history_cache.membership.write().await;
        let mut cached = self.images_index_cache.write().await;
        let previous = if let Some(previous) = cached.as_ref() {
            previous.clone()
        } else {
            let path = self.images_index_path();
            Arc::new(if tokio::fs::try_exists(&path).await.with_path(&path)? {
                self.read_index(&path).await?
            } else {
                ImagesIndex::default()
            })
        };
        let previous_image_ids = previous
            .images_by_hash
            .values()
            .map(|record| record.image_id.clone())
            .collect::<BTreeSet<_>>();
        let next_image_ids = index
            .images_by_hash
            .values()
            .map(|record| record.image_id.clone())
            .collect::<BTreeSet<_>>();
        // Publication may rename the index before failing or being cancelled.
        // Invalidate while membership is locked, before crossing that boundary.
        if previous_image_ids != next_image_ids {
            self.review_history_cache.invalidate();
        }
        self.explorer_cache
            .lock()
            .retain(|id, _| next_image_ids.contains(id));
        self.polling_images
            .lock()
            .retain(|id, _| next_image_ids.contains(id));
        self.stats_cache.retain_images(&next_image_ids);
        self.assignment_availability_cache.invalidate();
        self.ordered.invalidate(None);
        *cached = None;
        crate::fsjson::write_json_with_notice(
            &self.images_index_path(),
            &index,
            self.progress_notice(crate::progress::Dirty::Index),
        )
        .await?;
        *cached = Some(Arc::new(index));
        if previous_image_ids != next_image_ids {
            self.task_completion_cache
                .invalidate_membership("image_index_membership_changed");
        }
        self.stats_cache.invalidate();
        self.assignment_availability_cache.invalidate();
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn images_index_load_count(&self) -> u64 {
        self.images_index_loads.load(Ordering::Relaxed)
    }

    async fn read_image_count_hint(&self) -> StorageResult<Option<usize>> {
        let path = self.images_index_path();
        let mut file = tokio::fs::File::open(&path).await.with_path(&path)?;
        let mut buffer = vec![0; 4096];
        let read = file.read(&mut buffer).await.with_path(&path)?;
        let prefix = String::from_utf8_lossy(&buffer[..read]);
        Ok(extract_image_count_hint(&prefix))
    }
}

pub(super) fn extract_image_count_hint(text: &str) -> Option<usize> {
    let key = "\"imageCount\"";
    let rest = text.get(text.find(key)? + key.len()..)?;
    let rest = rest.get(rest.find(':')? + 1..)?.trim_start();
    let digits = rest
        .chars()
        .take_while(|character| character.is_ascii_digit())
        .collect::<String>();
    if digits.is_empty() {
        None
    } else {
        digits.parse().ok()
    }
}

fn validate_colours(
    metadata: &DatasetMetadata,
    previous: &[labello_domain::LabelClass],
    migrated: bool,
) -> StorageResult<()> {
    labello_domain::class_palette::validate_colour_update(
        &metadata.label_classes,
        previous,
        migrated,
    )
    .map_err(|(index, correction)| {
        StorageError::InvalidAssignment(format!(
            "labelClasses[{index}].color: {}",
            correction.errors[0].code
        ))
    })
}

fn validate_current_review_config(metadata: &DatasetMetadata) -> StorageResult<()> {
    labello_domain::validate_preload_queue_size(metadata.preload_queue_size)?;
    metadata.workflow_queue.validate()?;
    if metadata.tasks.iter().any(|task| !task.review.is_current())
        || metadata.role_assignments.iter().any(|assignment| {
            assignment
                .roles
                .contains(&labello_domain::DatasetRole::LegacyAdjudicator)
        })
    {
        return Err(StorageError::InvalidAssignment(
            "unsupported review configuration or role".into(),
        ));
    }
    Ok(())
}

impl DatasetRepository {
    /// Runs under the artifact-migration gate before current commands can load configuration.
    pub(crate) async fn upgrade_review_policy(&self) -> StorageResult<()> {
        use labello_domain::{
            AssignmentKind, AssignmentStatus, DatasetRole, EventPayload, ReviewDecision,
            TaskOutcome, TaskStatus, UserId,
        };
        let mut config: DatasetConfig = read_current_toml(&self.dataset_path()).await?;
        if config.review_policy_version == 1 {
            validate_current_review_config(&config.into_metadata(BTreeMap::new()))?;
            return Ok(());
        }
        if config.review_policy_version != 0 {
            return Err(StorageError::InvalidAssignment(
                "unsupported review policy version".into(),
            ));
        }
        let index: ImagesIndex = if tokio::fs::try_exists(self.images_index_path())
            .await
            .with_path(self.images_index_path())?
        {
            read_current_json(&self.images_index_path()).await?
        } else {
            ImagesIndex::default()
        };
        for image in index.images_by_hash.values() {
            let history = self.load_events(&image.image_id).await?;
            let mut state = rebuild_state(image.image_id.clone(), &history)?;
            let timestamp = now();
            let mut payloads = Vec::new();
            for task in &config.tasks {
                let Some(previous) = state.task_states.get(&task.task_id) else {
                    continue;
                };
                let mut next = previous.clone();
                if previous.status == TaskStatus::LegacyAdjudicationRequired {
                    next.status = TaskStatus::NeedsCorrection;
                    next.outcome = None;
                    next.assigned_to = None;
                    next.completed_by = None;
                    next.completed_at = None;
                } else if previous.status == TaskStatus::Submitted {
                    let targets = state.review_targets(task).ok();
                    let finals = state
                        .effective_reviews_for_task(&task.task_id)
                        .filter(|review| {
                            matches!(
                                review.target,
                                labello_domain::ReviewTarget::Task { .. }
                                    | labello_domain::ReviewTarget::MigrationConfirmation { .. }
                            )
                        })
                        .collect::<Vec<_>>();
                    if !finals.is_empty() {
                        if finals
                            .iter()
                            .any(|review| review.decision == ReviewDecision::Rejected)
                        {
                            next.status = TaskStatus::NeedsCorrection;
                            next.outcome = None;
                        } else if let Some(final_review) = finals.iter().rev().find(|review| {
                            targets.as_ref().is_some_and(|targets| {
                                targets.iter().all(|target| {
                                    state
                                        .effective_review_for_target(
                                            &task.task_id,
                                            target,
                                            &review.reviewer_user_id,
                                        )
                                        .is_some_and(|decision| {
                                            decision.decision == ReviewDecision::Approved
                                        })
                                })
                            })
                        }) {
                            next.status = TaskStatus::Completed;
                            next.outcome = Some(TaskOutcome::Approved);
                            next.completed_by = Some(final_review.reviewer_user_id.clone());
                            next.completed_at = Some(final_review.timestamp);
                        } else {
                            // A historical final row without all current object decisions cannot
                            // prove completion. A fresh submission round permits the same reviewer.
                            next.outcome = None;
                            next.completed_at = Some(timestamp);
                        }
                        next.assigned_to = None;
                    }
                }
                if next != *previous {
                    next.updated_at = timestamp;
                    payloads.push(EventPayload::TaskStateChanged { task_state: next });
                }
            }
            for assignment in &state.assignments {
                let old_review = assignment.kind == AssignmentKind::Review
                    && (config.tasks.iter().any(|task| {
                        task.task_id == assignment.task_id && !task.review.is_current()
                    }) || state
                        .review_assignment_contexts
                        .get(&assignment.assignment_id)
                        .is_some_and(|context| !context.task.review.is_current()));
                if assignment.status == AssignmentStatus::Active
                    && (assignment.kind == AssignmentKind::LegacyAdjudication || old_review)
                {
                    let mut cancelled = assignment.clone();
                    cancelled.status = AssignmentStatus::Cancelled;
                    cancelled.updated_at = timestamp;
                    cancelled.expires_at = Some(timestamp);
                    payloads.push(EventPayload::AssignmentUpdated {
                        assignment: cancelled,
                    });
                    if state
                        .review_assignment_contexts
                        .contains_key(&assignment.assignment_id)
                        && !state
                            .review_finished_sequences
                            .contains_key(&assignment.assignment_id)
                    {
                        payloads.push(EventPayload::ReviewAssignmentFinished {
                            assignment_id: assignment.assignment_id.clone(),
                            task_id: assignment.task_id.clone(),
                        });
                    }
                }
            }
            let mut appended = Vec::new();
            for payload in payloads {
                let event = EventLogEntry::new(
                    state.current_sequence + 1,
                    image.image_id.clone(),
                    UserId::from("system_review_upgrade"),
                    DatasetRole::DataAdmin,
                    timestamp,
                    payload,
                );
                state.apply_event(&event)?;
                appended.push(event);
            }
            self.append_events_atomic(&image.image_id, &appended)
                .await?;
            write_json_atomic(&self.state_path(&image.image_id), &state).await?;
        }
        for task in &mut config.tasks {
            task.review.upgrade();
        }
        for assignment in &mut config.role_assignments {
            assignment.roles.remove(&DatasetRole::LegacyAdjudicator);
        }
        config
            .role_assignments
            .retain(|assignment| !assignment.roles.is_empty());
        write_json_atomic(&self.schema_path(), &self.schema_bundle()).await?;
        // Publishing configuration last makes every interrupted prefix safely resumable.
        config.review_policy_version = 1;
        crate::fstoml::write_toml_with_notice(
            &self.dataset_path(),
            &config,
            self.progress_notice(crate::progress::Dirty::Config),
        )
        .await?;
        self.stats_cache.invalidate();
        self.assignment_availability_cache.invalidate();
        self.task_completion_cache
            .invalidate("review_policy_upgrade");
        Ok(())
    }
}

#[cfg(test)]
mod transaction_tests {
    use super::*;

    #[tokio::test]
    async fn failed_config_publication_preserves_authoritative_toml() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("dataset");
        let repository = DatasetRepository::new(&root);
        let metadata = DatasetMetadata::new("ds".into(), "Original", now());
        repository.initialize(metadata).await.unwrap();
        let (writer, mut staged) = repository.config_writer().await.unwrap();
        staged.name = "Edited".into();
        staged
            .role_assignments
            .push(labello_domain::DatasetRoleAssignment {
                dataset_id: staged.dataset_id.clone(),
                user_id: "test".into(),
                roles: BTreeSet::from([labello_domain::DatasetRole::DataAdmin]),
                assigned_at: now(),
                assigned_by: None,
            });
        let before = tokio::fs::read(repository.dataset_path()).await.unwrap();
        // Make temporary-file creation fail after staging, including on privileged CI runners.
        let offline = dir.path().join("offline");
        tokio::fs::rename(&root, &offline).await.unwrap();
        tokio::fs::write(&root, b"unavailable").await.unwrap();
        assert!(writer.commit(&staged).await.is_err());
        tokio::fs::remove_file(&root).await.unwrap();
        tokio::fs::rename(offline, root).await.unwrap();
        assert_eq!(
            tokio::fs::read(repository.dataset_path()).await.unwrap(),
            before
        );
    }
}

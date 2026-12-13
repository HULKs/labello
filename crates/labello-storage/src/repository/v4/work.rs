use super::*;
use labello_domain::{CutoverWork, DatasetRole, EventId};

#[derive(Serialize, Deserialize)]
pub(super) struct Publication {
    pub source: String,
    pub length: usize,
    pub target: String,
}

#[derive(Serialize, Deserialize)]
pub(super) struct ActiveGeneration {
    pub report: ReplayReport,
    pub config: String,
    pub index: String,
}

#[derive(Serialize, Deserialize)]
pub(super) struct WorkJournal {
    pub active_source: Option<ActiveGeneration>,
    pub schema_source: String,
    pub schema_target: String,
    pub images: BTreeMap<ImageId, Publication>,
    pub complete: bool,
}

impl DatasetRepository {
    async fn plan_work(&self, config: &DatasetConfig) -> StorageResult<WorkJournal> {
        let mut images = BTreeMap::new();
        let directory = self.root.join(paths::ANNOTATIONS_DIR);
        if directory.try_exists().with_path(&directory)? {
            let mut entries = tokio::fs::read_dir(&directory)
                .await
                .with_path(&directory)?;
            while let Some(entry) = entries.next_entry().await.with_path(&directory)? {
                if !entry.file_type().await.with_path(entry.path())?.is_dir() {
                    continue;
                }
                let id = ImageId::from(
                    entry
                        .file_name()
                        .into_string()
                        .map_err(|_| invalid("invalid image directory"))?,
                );
                id.validate_path_segment()
                    .map_err(|_| invalid("invalid image directory"))?;
                let path = self.events_path(&id);
                let text = events::read_event_log(&path).await?;
                let events = events::parse_event_log(&path, &text)?;
                let mut state = rebuild_state(id.clone(), &events)?;
                state.bounding_box_visibility = Some(config.bounding_box_visibility);
                let work = state.plan_cutover(&config.tasks, &events)?;
                if work == CutoverWork::default() {
                    continue;
                }
                let previous = events
                    .last()
                    .ok_or_else(|| invalid("missing work history"))?;
                let source = blake3::hash(text.as_bytes()).to_hex().to_string();
                let identity = serde_json::to_vec(&(&config.dataset_id, &id, &source, &work))
                    .with_json_path(&path)?;
                let mut record = EventLogEntry::new(
                    state.current_sequence + 1,
                    id.clone(),
                    UserId::from("labello-cutover"),
                    DatasetRole::DataAdmin,
                    previous.timestamp,
                    EventPayload::WorkItemsMigrated {
                        work: Box::new(work),
                    },
                );
                record.event_id =
                    EventId::from(format!("evt_{}", blake3::hash(&identity).to_hex()));
                record.schema_version = 4;
                record.bounding_box_visibility = Some(config.bounding_box_visibility);
                state.apply_event(&record)?;
                let length = text.len();
                let mut bytes = Vec::new();
                if !text.ends_with('\n') {
                    bytes.push(b'\n');
                }
                serde_json::to_writer(&mut bytes, &record).with_json_path(&path)?;
                bytes.push(b'\n');
                let target = blake3::Hasher::new()
                    .update(text.as_bytes())
                    .update(&bytes)
                    .finalize()
                    .to_hex()
                    .to_string();
                let staged = self
                    .v4_directory()
                    .join("work")
                    .join(id.as_str())
                    .join(paths::EVENTS_FILE);
                crate::fsjson::write_bytes_atomic(&staged, &bytes).await?;
                #[cfg(test)]
                super::kill_boundary("work-stage");
                images.insert(
                    id,
                    Publication {
                        source,
                        length,
                        target,
                    },
                );
            }
        }
        let schema_source = file_hash(&self.schema_path()).await?;
        let expected = labello_domain::v4_schema_bundle();
        let schema_target =
            if read_json::<serde_json::Value>(&self.schema_path()).await? == expected {
                schema_source.clone()
            } else {
                let staged = self.v4_directory().join("work-schema.json");
                write_json_atomic(&staged, &expected).await?;
                file_hash(&staged).await?
            };
        Ok(WorkJournal {
            active_source: None,
            schema_source,
            schema_target,
            images,
            complete: false,
        })
    }

    pub(super) async fn migrate_work(&self, journal: &mut Journal) -> StorageResult<()> {
        if journal.work.as_ref().is_some_and(|w| w.complete) {
            return Ok(());
        }
        if journal
            .report
            .ambiguous_images
            .iter()
            .any(|(task, images)| {
                images.iter().any(|id| {
                    !journal
                        .mappings
                        .get(task)
                        .is_some_and(|choices| choices.contains_key(id))
                })
            })
        {
            // map_v4 resumes this step once the final image has a sealed choice.
            return Ok(());
        }
        let path = self.v4_directory().join(JOURNAL);
        if journal.work.is_none() {
            let config: DatasetConfig = read_toml(&self.dataset_path()).await?;
            if journal.phase != Phase::Active
                && self
                    .replay_report(CacheMode::RefreshOlder, Some(&journal.report))
                    .await?
                    != journal.report
            {
                return Err(invalid("source history changed before work migration"));
            }
            let mut work = self.plan_work(&config).await?;
            if journal.phase == Phase::Active {
                let index: ImagesIndex = read_json(&self.images_index_path()).await?;
                let (report, _) = self
                    .scan_upgrade(&config, &index, CacheMode::Rebuild, None)
                    .await?;
                if report.ambiguous_images != journal.report.ambiguous_images {
                    return Err(invalid(
                        "active source has different ambiguous pose mappings",
                    ));
                }
                work.active_source = Some(ActiveGeneration {
                    report,
                    config: file_hash(&self.dataset_path()).await?,
                    index: file_hash(&self.images_index_path()).await?,
                });
                // Access stays closed until the operator compares the live generation.
                journal.phase = Phase::Verified;
            } else if work.schema_source != journal.schema {
                return Err(invalid("verified schema changed before work migration"));
            }
            journal.work = Some(work);
            record_phase(&path, journal).await?;
            #[cfg(test)]
            super::kill_boundary("work-prepared");
        }
        let work = journal.work.as_mut().expect("prepared work journal");
        let current_schema = file_hash(&self.schema_path()).await?;
        if current_schema != work.schema_target {
            if current_schema != work.schema_source {
                return Err(invalid("schema changed during work migration"));
            }
            let staged = self.v4_directory().join("work-schema.json");
            let bytes = tokio::fs::read(&staged).await.with_path(&staged)?;
            if blake3::hash(&bytes).to_hex().as_str() != work.schema_target {
                return Err(invalid("staged work schema changed"));
            }
            crate::fsjson::write_bytes_atomic(&self.schema_path(), &bytes).await?;
        }
        for (id, record) in &work.images {
            id.validate_path_segment()
                .map_err(|_| invalid("invalid journal image"))?;
            let path = self.events_path(id);
            let current = file_hash(&path).await?;
            if current != record.target {
                if current != record.source {
                    return Err(invalid("source changed during work migration"));
                }
                let stage = self
                    .v4_directory()
                    .join("work")
                    .join(id.as_str())
                    .join(paths::EVENTS_FILE);
                let mut bytes = tokio::fs::read(&path).await.with_path(&path)?;
                if bytes.len() != record.length {
                    return Err(invalid("source log length differs"));
                }
                bytes.extend(tokio::fs::read(&stage).await.with_path(&stage)?);
                if blake3::hash(&bytes).to_hex().as_str() != record.target
                    || bytes.get(..record.length).is_none_or(|prefix| {
                        blake3::hash(prefix).to_hex().as_str() != record.source
                    })
                {
                    return Err(invalid("staged work differs from the pinned generation"));
                }
                crate::fsjson::write_bytes_atomic(&path, &bytes).await?;
                #[cfg(test)]
                super::kill_boundary("work-log");
            }
            let events = self.load_events(id).await?;
            let state = rebuild_state(id.clone(), &events)?;
            if state.cutover_work.is_none() {
                return Err(invalid("missing migrated work"));
            }
            write_json_atomic(&self.state_path(id), &state).await?;
            #[cfg(test)]
            super::kill_boundary("work-state");
        }
        journal.schema.clone_from(&work.schema_target);
        work.complete = true;
        record_phase(&path, journal).await?;
        #[cfg(test)]
        super::kill_boundary("work-complete");
        Ok(())
    }
}

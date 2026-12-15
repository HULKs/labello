use super::*;

impl DatasetRepository {
    pub async fn load_events(&self, image_id: &ImageId) -> StorageResult<Vec<EventLogEntry>> {
        #[cfg(test)]
        self.event_loads.fetch_add(1, Ordering::Relaxed);
        let path = self.events_path(image_id);
        let text = read_event_log(&path).await?;
        parse_event_log(&path, &text)
    }

    pub async fn rebuild_image_state(&self, image_id: &ImageId) -> StorageResult<ImageState> {
        self.ensure_artifact_migration().await?;
        let lock = self.image_lock(image_id);
        let _guard = lock.lock().await;
        let _history_membership = self.review_history_cache.membership.write().await;
        self.review_history_cache.invalidate();
        self.ordered.invalidate(Some(image_id));
        self.explorer_cache.lock().remove(image_id);
        self.polling_images.lock().remove(image_id);
        self.stats_cache.invalidate_image(image_id);
        self.assignment_availability_cache.invalidate();
        let events = self.load_events(image_id).await?;
        let state = rebuild_state(image_id.clone(), &events)?;
        self.observe_authoritative_completion(&state);
        if state.schema_version == SCHEMA_VERSION || self.artifact_version() == 4 {
            crate::fsjson::write_json_with_notice(
                &self.state_path(image_id),
                &state,
                self.progress_notice(crate::progress::Dirty::Image(image_id.clone())),
            )
            .await?;
        }
        if events.iter().any(stats_relevant_event) {
            self.stats_cache.invalidate();
        }
        self.assignment_availability_cache.invalidate();
        Ok(state)
    }

    pub async fn load_image_state(&self, image_id: &ImageId) -> StorageResult<ImageState> {
        let (mut state, _) = self.load_image_state_with_events(image_id).await?;
        state.bounding_box_visibility =
            Some(self.load_dataset_config().await?.bounding_box_visibility);
        Ok(state)
    }

    pub(crate) async fn load_image_state_with_events(
        &self,
        image_id: &ImageId,
    ) -> StorageResult<(ImageState, Vec<EventLogEntry>)> {
        #[cfg(test)]
        self.image_state_loads.fetch_add(1, Ordering::Relaxed);
        self.ensure_artifact_migration().await?;
        let path = self.state_path(image_id);
        let cache_exists = tokio::fs::try_exists(&path).await.with_path(&path)?;
        let cached = if cache_exists {
            let schema_version = read_schema_version(&path).await?;
            if schema_version != self.artifact_version() {
                labello_domain::validate_supported_schema_version(schema_version)?;
            }
            if schema_version == SCHEMA_VERSION {
                Some(read_current_json::<ImageState>(&path).await?)
            } else {
                None
            }
        } else {
            None
        };
        let events = self.load_events(image_id).await?;
        let event_sequence = events
            .last()
            .map(|event| event.event_sequence)
            .unwrap_or_default();
        if let Some(state) = cached.as_ref()
            && state.image_id == *image_id
            && state.pose_history.is_none()
            && !events
                .iter()
                .any(|e| e.schema_version == labello_domain::POSE_SCHEMA_VERSION)
            && state.current_sequence == event_sequence
            && state.review_projection_version == labello_domain::REVIEW_PROJECTION_VERSION
            // An older cache at a partial correction boundary lacks the inputs
            // needed to validate a later receipt. Recover them from the log.
            && (state.correction_batch.is_some() || !events.last().is_some_and(|e|
                e.actor_role == labello_domain::DatasetRole::Reviewer && e.event_id.batch_position().is_some()
            ))
        {
            return Ok((state.clone(), events));
        }
        let state = rebuild_state(image_id.clone(), &events)?;
        if (state.schema_version == SCHEMA_VERSION || self.artifact_version() == 4)
            && (cache_exists || !events.is_empty())
        {
            tracing::warn!(
                event = "image_state.cache.rebuilt",
                image_id = %image_id,
                cached = cached.is_some(),
                event_sequence,
                "image state cache rebuilt from events"
            );
            write_json_atomic(&path, &state).await?;
        }
        Ok((state, events))
    }

    #[cfg(test)]
    pub(crate) fn reset_image_state_load_count(&self) {
        self.image_state_loads.store(0, Ordering::Relaxed);
    }

    #[cfg(test)]
    pub(crate) fn image_state_load_count(&self) -> u64 {
        self.image_state_loads.load(Ordering::Relaxed)
    }

    #[cfg(test)]
    pub(crate) fn reset_event_load_count(&self) {
        self.event_loads.store(0, Ordering::Relaxed);
    }

    #[cfg(test)]
    pub(crate) fn event_load_count(&self) -> u64 {
        self.event_loads.load(Ordering::Relaxed)
    }

    pub(crate) async fn append_events_atomic(
        &self,
        image_id: &ImageId,
        events: &[EventLogEntry],
    ) -> StorageResult<()> {
        if events.is_empty() {
            return Ok(());
        }
        for event in events {
            if event.schema_version != self.artifact_version() {
                return Err(StorageError::InvalidAssignment(
                    "event version differs from the active dataset version".into(),
                ));
            }
            event.validate_write_version()?;
        }
        // Publish the current optional wire fields before any new event uses them.
        // Concurrent first writes are harmless; each schema publication is atomic.
        if !self.current_schema_published.load(Ordering::Acquire) {
            write_json_atomic(&self.schema_path(), &self.schema_bundle()).await?;
            self.current_schema_published.store(true, Ordering::Release);
        }
        let path = self.events_path(image_id);
        if let Some(parent) = path.parent() {
            tokio::fs::create_dir_all(parent).await.with_path(parent)?;
        }
        let temporary = path.with_extension(format!("tmp-{}", uuid::Uuid::now_v7().simple()));
        let existing = if tokio::fs::try_exists(&path).await.with_path(&path)? {
            tokio::fs::read(&path).await.with_path(&path)?
        } else {
            Vec::new()
        };
        let mut file = tokio::fs::File::create(&temporary)
            .await
            .with_path(&temporary)?;
        file.write_all(&existing).await.with_path(&temporary)?;
        if !existing.is_empty() && !existing.ends_with(b"\n") {
            file.write_all(b"\n").await.with_path(&temporary)?;
        }
        for event in events {
            let line = serde_json::to_string(event).with_json_path(&path)?;
            file.write_all(line.as_bytes())
                .await
                .with_path(&temporary)?;
            file.write_all(b"\n").await.with_path(&temporary)?;
        }
        crate::fsjson::flush_and_sync(&mut file)
            .await
            .with_path(&temporary)?;
        drop(file);
        // Invalidate before publication, including cancellation after the rename.
        // Explorer readers share the image lock with mutation transactions.
        self.ordered.invalidate(Some(image_id));
        self.explorer_cache.lock().remove(image_id);
        self.polling_images.lock().remove(image_id);
        if events.iter().any(stats_relevant_event) {
            self.stats_cache.invalidate_image(image_id);
        }
        self.assignment_availability_cache.invalidate();
        crate::fsjson::publish_file(
            temporary,
            &path,
            self.progress_notice(crate::progress::Dirty::Image(image_id.clone())),
        )
        .await?;
        for event in events {
            if let EventPayload::AssignmentUpdated { assignment } = &event.payload {
                self.display_focuses.observe(assignment);
            }
        }
        Ok(())
    }
}

pub(crate) fn stats_relevant_event(event: &EventLogEntry) -> bool {
    !matches!(&event.payload, EventPayload::AssignmentUpdated { .. })
}

pub(super) async fn read_event_log(path: &Path) -> StorageResult<String> {
    match tokio::fs::read_to_string(path).await {
        Ok(text) => Ok(text),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(source) => Err(StorageError::Io {
            path: path.to_owned(),
            source,
        }),
    }
}

pub(super) fn parse_event_log(path: &Path, text: &str) -> StorageResult<Vec<EventLogEntry>> {
    let events = text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).with_json_path(path))
        .collect::<StorageResult<Vec<EventLogEntry>>>()?;
    for event in &events {
        labello_domain::validate_event_schema_version(event.schema_version)?;
    }
    Ok(events)
}

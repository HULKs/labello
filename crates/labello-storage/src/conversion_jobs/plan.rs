use super::*;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Plan {
    pub source: TaskDefinition,
    pub original: Option<TaskDefinition>,
    pub destination: TaskDefinition,
    pub template: TemplateHistory,
    pub images: Vec<(ImageId, ConversionSelection)>,
}

fn blocked(reason: &str) -> StorageError {
    StorageError::AssignmentConflict(reason.into())
}

impl Plan {
    pub(super) async fn capture(
        repo: &DatasetRepository,
        metadata: &DatasetMetadata,
        input: &ConvertTask,
        id: Uuid,
    ) -> StorageResult<(Self, ConversionCounts)> {
        if metadata.schema_version != POSE_SCHEMA_VERSION {
            return Err(blocked(
                "Upgrade the dataset to v4 before converting a task",
            ));
        }
        let source = metadata
            .task(&input.source_task.clone().into())
            .ok_or_else(|| blocked("Source task is missing"))?
            .clone();
        let destination_id = TaskId::from(input.destination_task.clone());
        destination_id
            .validate_path_segment()
            .map_err(|_| blocked("Invalid destination task ID"))?;
        let original = metadata.task(&destination_id).cloned();
        let owner = match (&original, &input.copy_workflow) {
            (Some(existing), None) => existing,
            (None, Some(copy)) => metadata
                .task(&copy.clone().into())
                .ok_or_else(|| blocked("Skeleton workflow is missing"))?,
            _ => {
                return Err(blocked(
                    "Choose an existing destination or a new task ID and skeleton workflow",
                ));
            }
        };
        let template = metadata
            .pose_templates
            .get(&owner.task_id)
            .cloned()
            .ok_or_else(|| blocked("Map the destination template before conversion"))?;
        let descriptor = kinds::conversion(&source.annotation_type, &owner.annotation_type)
            .ok_or_else(|| blocked("These task kinds cannot be converted"))?;
        if !matches!(
            descriptor.in_place_selection,
            kinds::FrozenSelection::SourceBoxesAtStart
        ) {
            return Err(blocked(
                "Conversion does not support selecting existing guides",
            ));
        }
        let mut destination = owner.clone();
        destination.task_id = destination_id.clone();
        if original.is_none() {
            destination.name = input.destination_task.clone();
            destination.prelabel_config_ids.clear();
        }
        let policy = ManualBoxGuideMigration {
            guide_task_id: source.task_id.clone(),
            cardinality: descriptor.cardinality,
            sequence: descriptor.sequence,
            allow_exclusion: true,
        };
        if !source.enabled
            || !destination.enabled
            || original
                .as_ref()
                .and_then(|t| t.manual_box_guide_migration.as_ref())
                .is_some_and(|old| old != &policy)
        {
            return Err(blocked(
                "Select enabled workflows with compatible guide tasks",
            ));
        }
        destination.manual_box_guide_migration = Some(policy);
        destination
            .validate_manual_migration(&source)
            .map_err(|_| blocked("Source and destination must use the same single class"))?;
        let mut counts = ConversionCounts::default();
        let mut images = BTreeMap::new();
        let index = repo.load_images_index_shared().await?;
        for record in index
            .images_by_hash
            .values()
            .chain(index.detached_by_hash.values())
        {
            let lock = repo.image_lock(&record.image_id);
            let _guard = lock.lock().await;
            let state = repo.load_image_state(&record.image_id).await?;
            let set = if let Some(set) = state.migration_target_sets.get(&destination_id) {
                if set.guide_task_id != source.task_id {
                    return Err(blocked("Destination already uses different guides"));
                }
                set.clone()
            } else {
                if destination_used(&state, &destination_id) {
                    if counts.blockers.is_empty() {
                        counts.blockers.push(ConversionBlocker::Ineligible(
                            "Destination already has annotation work".into(),
                        ));
                    }
                    continue;
                }
                let mut boxes = state
                    .visible_annotations()
                    .filter(|a| {
                        a.task_id == source.task_id
                            && source.allows_class(&a.class_id)
                            && !state
                                .migration_companions
                                .values()
                                .any(|c| c.box_annotation_id == a.annotation_id)
                    })
                    .filter_map(|a| match a.geometry {
                        AnnotationGeometry::BoundingBox(b) => Some((b, a)),
                        _ => None,
                    })
                    .collect::<Vec<_>>();
                if boxes.len() > MAX_MIGRATION_TARGETS_PER_EVENT {
                    return Err(blocked("Too many guides on one image"));
                }
                boxes.sort_by(|(a, x), (b, y)| {
                    a.y.total_cmp(&b.y)
                        .then(a.x.total_cmp(&b.x))
                        .then(x.annotation_id.cmp(&y.annotation_id))
                });
                let targets = boxes
                    .into_iter()
                    .enumerate()
                    .map(|(index, (_, guide))| MigrationTarget {
                        guide_annotation_id: guide.annotation_id.clone(),
                        reserved_skeleton_annotation_id: AnnotationId::generate(),
                        object_group_id: guide.object_group_id.clone().unwrap_or_else(|| {
                            ObjectGroupId::from(format!("grp_{}", Uuid::new_v4().simple()))
                        }),
                        sequence_index: index as u64,
                    })
                    .collect::<Vec<_>>();
                let hash = migration_target_set_hash(
                    &MigrationHashContext {
                        dataset_id: &metadata.dataset_id,
                        image_id: &record.image_id,
                        guide_task_id: &source.task_id,
                        target_task_id: &destination_id,
                    },
                    &targets,
                )?;
                MigrationTargetSetInitialization {
                    dataset_id: metadata.dataset_id.clone(),
                    guide_task_id: source.task_id.clone(),
                    target_task_id: destination_id.clone(),
                    target_set_hash: hash,
                    targets,
                }
            };
            let versions = set
                .targets
                .iter()
                .map(|t| {
                    Ok((
                        t.guide_annotation_id.clone(),
                        FrozenGuide::capture(
                            state
                                .current_annotation(&t.guide_annotation_id)
                                .ok_or_else(|| blocked("Guide is missing"))?,
                        ),
                    ))
                })
                .collect::<StorageResult<_>>()?;
            let selection = ConversionSelection {
                job_id: id.to_string(),
                event_id: EventId::generate(),
                captured_at: now(),
                policy_revision: descriptor.policy_revision,
                adopted: state.migration_target_sets.contains_key(&destination_id),
                source_config: workflow_task_fingerprint(&source),
                destination_config: workflow_task_fingerprint(&destination),
                set,
                versions,
            };
            observe_image(state, &selection, &mut counts)?;
            images.insert(record.image_id.clone(), selection);
        }
        Ok((
            Self {
                source,
                original,
                destination,
                template,
                images: images.into_iter().collect(),
            },
            counts,
        ))
    }

    pub(super) fn staged_destination(&self) -> TaskDefinition {
        let mut task = self.destination.clone();
        task.enabled = false;
        task
    }

    pub(super) fn check_staged(&self, metadata: &DatasetMetadata) -> StorageResult<()> {
        self.check_config(metadata)?;
        let current = metadata.task(&self.destination.task_id);
        if current != Some(&self.destination) && current != Some(&self.staged_destination()) {
            return Err(blocked("Destination changed during setup"));
        }
        Ok(())
    }

    pub(super) fn check_config(&self, metadata: &DatasetMetadata) -> StorageResult<()> {
        let current = metadata.task(&self.destination.task_id);
        if metadata.task(&self.source.task_id) != Some(&self.source)
            || (current != self.original.as_ref()
                && current != Some(&self.destination)
                && current != Some(&self.staged_destination()))
            || current.is_some()
                && metadata.pose_templates.get(&self.destination.task_id) != Some(&self.template)
        {
            return Err(blocked("Conversion task configuration changed"));
        }
        Ok(())
    }
}

pub(super) fn destination_used(state: &ImageState, id: &TaskId) -> bool {
    state.workflow_preparations.contains_key(id)
        || state
            .annotations
            .values()
            .flatten()
            .any(|a| &a.task_id == id)
        || state.assignments.iter().any(|a| &a.task_id == id)
        || state
            .task_states
            .get(id)
            .is_some_and(|s| s.status != TaskStatus::Pending)
}

pub(super) fn needs_publication(
    state: &ImageState,
    selection: &ConversionSelection,
) -> StorageResult<bool> {
    let task = &selection.set.target_task_id;
    if let Some(existing) = state.conversions.get(task) {
        if existing != selection {
            return Err(blocked("Image belongs to a different conversion"));
        }
        return Ok(false);
    }
    if !state.migration_target_sets.contains_key(task) && destination_used(state, task) {
        return Err(blocked("Destination gained work after conversion started"));
    }
    Ok(true)
}

pub(super) fn observe_image(
    mut state: ImageState,
    selection: &ConversionSelection,
    counts: &mut ConversionCounts,
) -> StorageResult<()> {
    let task = &selection.set.target_task_id;
    if needs_publication(&state, selection)? {
        let mut event = EventLogEntry::new(
            state.current_sequence + 1,
            state.image_id.clone(),
            UserId::from("preview"),
            DatasetRole::DataAdmin,
            selection.captured_at,
            EventPayload::ConversionStarted {
                selection: Box::new(selection.clone()),
            },
        );
        event.schema_version = POSE_SCHEMA_VERSION;
        event.event_id = selection.event_id.clone();
        state
            .apply_event(&event)
            .map_err(|_| blocked("Guide identity conflicts with the frozen selection"))?;
    }
    counts.images = counts.images.saturating_add(1);
    let skipped = state.skipped_migration_groups(task);
    for (group, disposition) in &state.migration_dispositions[task] {
        let counter = match disposition.status {
            MigrationDispositionStatus::Pending => &mut counts.pending,
            MigrationDispositionStatus::Annotated { .. } => &mut counts.annotated,
            MigrationDispositionStatus::Excluded { .. } => &mut counts.excluded,
        };
        *counter = counter.saturating_add(1);
        if !state.workflow_migration_object_complete(task, group) && !skipped.contains(group) {
            counts.outstanding = counts.outstanding.saturating_add(1);
        }
        if state
            .migration_dependencies
            .get(task)
            .and_then(|m| m.get(group))
            .is_some_and(|marker| marker.kind != MigrationDependencyKind::ManualSelection)
        {
            counts.conflicts = counts.conflicts.saturating_add(1);
        }
    }
    Ok(())
}

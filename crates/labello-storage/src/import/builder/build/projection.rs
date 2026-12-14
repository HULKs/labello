pub(super) fn output_tasks(
    ir: &ImportIr,
    request: &PreflightRequest,
    class_ids: &BTreeMap<String, String>,
    task_ids: &BTreeMap<String, Vec<String>>,
    limits: &ImportLimits,
) -> StorageResult<Vec<TaskDefinition>> {
    let tasks = build_tasks(ir, request, class_ids, task_ids)?;
    if tasks.iter().any(|task| !task.review.is_current()) {
        return Err(import_error(
            "task_mapping_invalid",
            "mapped tasks require a current review configuration",
        ));
    }
    if tasks.len() > limits.selected_tasks {
        return Err(import_error(
            "task_limit",
            "generated tasks exceed the configured limit",
        ));
    }
    Ok(tasks)
}

pub(super) struct ImageProjection<'a> {
    job: &'a ImportJob,
    ir: &'a ImportIr,
    request: &'a PreflightRequest,
    class_ids: &'a BTreeMap<String, String>,
    task_ids: &'a BTreeMap<String, Vec<String>>,
    task_map: BTreeMap<TaskId, &'a TaskDefinition>,
    limits: &'a ImportLimits,
    objects: BTreeMap<&'a str, Vec<&'a IrObject>>,
}

pub(super) struct GeneratedImage {
    event: Vec<u8>,
    state: Vec<u8>,
    pub(super) annotation_count: usize,
}

impl<'a> ImageProjection<'a> {
    pub(super) fn new(
        job: &'a ImportJob,
        ir: &'a ImportIr,
        request: &'a PreflightRequest,
        class_ids: &'a BTreeMap<String, String>,
        task_ids: &'a BTreeMap<String, Vec<String>>,
        tasks: &'a [TaskDefinition],
        limits: &'a ImportLimits,
    ) -> Self {
        let mut objects = BTreeMap::<&str, Vec<&IrObject>>::new();
        for object in &ir.objects {
            objects
                .entry(&object.source_image_key)
                .or_default()
                .push(object);
        }
        for values in objects.values_mut() {
            values.sort_by_key(|object| &object.source_object_key);
        }
        Self {
            job,
            ir,
            request,
            class_ids,
            task_ids,
            task_map: tasks
                .iter()
                .map(|task| (task.task_id.clone(), task))
                .collect(),
            limits,
            objects,
        }
    }

    pub(super) fn generate(
        &self,
        source_key: &str,
        image_id: &ImageId,
        source_object_outputs: &mut BTreeMap<String, ImportedObjectMapping>,
    ) -> StorageResult<GeneratedImage> {
        let job = self.job;
        let ir = self.ir;
        let request = self.request;
        let class_ids = self.class_ids;
        let task_ids = self.task_ids;
        let task_map = &self.task_map;
        let limits = self.limits;
        let image = &ir.images[source_key];
        let objects = self
            .objects
            .get(source_key)
            .map(Vec::as_slice)
            .unwrap_or_default();
        let timestamp = job.created_at;
        let owner = &job.owner_user_id;
        let mut annotations = Vec::new();
        for object in objects {
            let Some(class_id) = class_ids
                .get(&object.source_category_key)
                .map(|value| ClassId::from(value.clone()))
            else {
                continue;
            };
            let group_id = labello_domain::ObjectGroupId::from(deterministic_id(
                "grp",
                job.import_id.as_str(),
                &object.source_object_key,
                "group",
            ));
            let mapping = source_object_outputs
                .entry(object.source_object_key.clone())
                .or_insert_with(|| ImportedObjectMapping {
                    source_object_key: object.source_object_key.clone(),
                    object_group_id: Some(group_id.clone()),
                    annotation_ids: Vec::new(),
                });
            for output in object_geometry(
                request,
                object,
                &class_id,
                &task_ids[&object.source_category_key],
                image.width,
                image.height,
            )? {
                let kind = match output.geometry {
                    AnnotationGeometry::BoundingBox(_) => "bounding_box",
                    AnnotationGeometry::Skeleton(_) => "skeleton",
                };
                let task = task_map[&output.task_id];
                let annotation = imported_annotation(
                    job,
                    object,
                    group_id.clone(),
                    output.task_id,
                    class_id.clone(),
                    output.geometry,
                    output.transform,
                    owner,
                    timestamp,
                    kind,
                );
                annotation.validate_for_task(
                    task,
                    labello_domain::ImageDimensions {
                        width: image.width,
                        height: image.height,
                    },
                )?;
                mapping
                    .annotation_ids
                    .push(annotation.annotation_id.clone());
                annotations.push(annotation);
            }
        }
        if annotations.len() > limits.annotations_per_image
            || annotations.len() > labello_domain::MAX_IMPORT_ANNOTATIONS_PER_EVENT
        {
            return Err(import_error(
                "annotations_per_image_limit",
                "generated annotations exceed the per-image compact event limit",
            ));
        }
        let annotation_count = annotations.len();
        let mut initializations = Vec::new();
        let mut migration_target_sets = Vec::new();
        for (category_key, generated_tasks) in task_ids {
            for task_id in generated_tasks {
                let task_id = TaskId::from(task_id.clone());
                let is_skeleton = task_map[&task_id].annotation_type == AnnotationType::Skeleton;
                let relevant = objects
                    .iter()
                    .copied()
                    .filter(|object| object.source_category_key == *category_key)
                    .collect::<Vec<_>>();
                let coverage = coverage_for(
                    ir,
                    source_key,
                    category_key,
                    &relevant,
                    is_skeleton,
                    request,
                );
                let manual = is_skeleton
                    && geometry_policy(request, category_key, ImportGeometryKind::Skeleton)
                        .is_some_and(|policy| {
                            matches!(policy, ResolvedGeometryPolicy::ManualBoxGuideV1)
                        });
                initializations.push(ImportTaskInitialization {
                    task_id: task_id.clone(),
                    coverage,
                    initial_state: initial_state(
                        task_id.clone(),
                        coverage,
                        task_intent(request, &task_id),
                        owner,
                        timestamp,
                        manual,
                    ),
                });
                if manual {
                    let guide_task_id = task_map[&task_id]
                        .manual_box_guide_migration
                        .as_ref()
                        .ok_or_else(|| {
                            import_error(
                                "manual_mapping_invalid",
                                "mapped skeleton task has no manual box-guide configuration",
                            )
                        })?
                        .guide_task_id
                        .clone();
                    let mut ordered = relevant
                        .iter()
                        .filter_map(|object| object.direct_bbox.map(|bbox| (*object, bbox)))
                        .collect::<Vec<_>>();
                    ordered.sort_by(|(left, left_box), (right, right_box)| {
                        left_box
                            .y
                            .total_cmp(&right_box.y)
                            .then_with(|| left_box.x.total_cmp(&right_box.x))
                            .then_with(|| left.source_object_key.cmp(&right.source_object_key))
                    });
                    let targets = ordered
                        .into_iter()
                        .enumerate()
                        .map(|(index, (object, _))| labello_domain::MigrationTarget {
                            object_group_id: labello_domain::ObjectGroupId::from(deterministic_id(
                                "grp",
                                job.import_id.as_str(),
                                &object.source_object_key,
                                "group",
                            )),
                            guide_annotation_id: AnnotationId::from(deterministic_id(
                                "ann",
                                job.import_id.as_str(),
                                &object.source_object_key,
                                guide_task_id.as_str(),
                            )),
                            reserved_skeleton_annotation_id: AnnotationId::from(deterministic_id(
                                "ann",
                                job.import_id.as_str(),
                                &object.source_object_key,
                                task_id.as_str(),
                            )),
                            sequence_index: index as u64,
                        })
                        .collect::<Vec<_>>();
                    let target_set_hash = labello_domain::migration_target_set_hash(
                        &labello_domain::MigrationHashContext {
                            dataset_id: &job.destination_dataset_id,
                            image_id,
                            guide_task_id: &guide_task_id,
                            target_task_id: &task_id,
                        },
                        &targets,
                    )?;
                    migration_target_sets.push(labello_domain::MigrationTargetSetInitialization {
                        dataset_id: job.destination_dataset_id.clone(),
                        guide_task_id,
                        target_task_id: task_id,
                        target_set_hash,
                        targets,
                    });
                }
            }
        }
        initializations.sort_by(|left, right| left.task_id.cmp(&right.task_id));
        let payload = EventPayload::ImportInitialized {
            import_id: job.import_id.clone(),
            annotations,
            task_initializations: initializations,
            migration_target_sets,
        };
        let event = EventLogEntry {
            correction_task: None,
            pose: None,
            bounding_box_visibility: None,
            schema_version: SCHEMA_VERSION,
            event_sequence: 1,
            event_id: EventId::from(deterministic_id(
                "evt",
                job.import_id.as_str(),
                image_id.as_str(),
                "import_initialized",
            )),
            image_id: image_id.clone(),
            event_type: payload.event_type(),
            actor_user_id: owner.clone(),
            actor_role: DatasetRole::DataAdmin,
            timestamp,
            payload,
        };
        event.validate_shape()?;
        let state = rebuild_state(image_id.clone(), std::slice::from_ref(&event))?;
        let encode_error = |_| {
            import_error(
                "output_encoding_invalid",
                "generated image data cannot be encoded",
            )
        };
        let mut event = serde_json::to_vec(&event).map_err(encode_error)?;
        event.push(b'\n');
        if event.len() as u64 > limits.generated_file_bytes_per_image {
            return Err(import_error(
                "generated_event_limit",
                "generated event log exceeds the per-image limit",
            ));
        }
        let mut state = serde_json::to_vec_pretty(&state).map_err(encode_error)?;
        state.push(b'\n');
        if state.len() as u64 > limits.generated_file_bytes_per_image {
            return Err(import_error(
                "generated_state_limit",
                "generated state exceeds the per-image limit",
            ));
        }
        Ok(GeneratedImage {
            event,
            state,
            annotation_count,
        })
    }
}

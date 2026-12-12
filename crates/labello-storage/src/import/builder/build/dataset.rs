pub(super) async fn build(
    job_dir: &Path,
    job: &ImportJob,
    plan: &ImportPlan,
    ir: &ImportIr,
    owner: &UserId,
    limits: &ImportLimits,
) -> StorageResult<()> {
    let output = job_dir.join("output");
    if tokio::fs::try_exists(&output).await.with_path(&output)? {
        tokio::fs::remove_dir_all(&output)
            .await
            .with_path(&output)?;
    }
    let index = super::source::load_source_index(job_dir).await?;
    if !index.sealed || index.source_fingerprint.as_deref() != Some(&plan.source_fingerprint) {
        return Err(import_error(
            "source_changed",
            "sealed source no longer matches the import plan",
        ));
    }
    let source = SourceAccess::new(job_dir, &index);
    let (class_ids, task_ids) = planned_ids(ir, &plan.request);
    if class_ids != plan.class_ids || task_ids != plan.task_ids {
        return Err(import_error(
            "plan_stale",
            "stored import IR does not match planned IDs",
        ));
    }
    let timestamp = job.created_at;
    let classes = build_classes(ir, &class_ids, plan);
    let tasks = output_tasks(ir, &plan.request, &class_ids, &task_ids, limits)?;
    let mut metadata = DatasetMetadata::new(
        job.destination_dataset_id.clone(),
        job.destination_name.clone(),
        timestamp,
    );
    metadata.label_classes = classes.clone();
    metadata.tasks = tasks.clone();
    metadata.role_assignments.push(DatasetRoleAssignment {
        dataset_id: job.destination_dataset_id.clone(),
        user_id: owner.clone(),
        roles: BTreeSet::from([
            DatasetRole::Annotator,
            DatasetRole::Reviewer,
            DatasetRole::DataAdmin,
        ]),
        assigned_at: timestamp,
        assigned_by: Some(owner.clone()),
    });
    let repository = DatasetRepository::new(&output);
    repository.initialize(metadata).await?;

    let canonical_sources = canonical_images(ir)?;
    let mut images_index = ImagesIndex::default();
    let mut memberships = BTreeMap::new();
    for (hash, source_keys) in &canonical_sources {
        let canonical = &ir.images[&source_keys[0]];
        let file = source.file(&canonical.source_path)?;
        let relative = format!("images/{}/{}.{}", &hash[..2], hash, canonical.extension);
        let destination = output.join(&relative);
        copy_verified(
            &source.physical_path(file),
            &destination,
            hash,
            canonical.byte_size,
        )?;
        let image_id = ImageId::from_blake3_hex(hash);
        let all_source_paths = source_keys
            .iter()
            .map(|key| ir.images[key].source_path.clone())
            .collect::<Vec<_>>();
        let all_splits = source_keys
            .iter()
            .flat_map(|key| ir.images[key].split_memberships.iter().cloned())
            .collect::<BTreeSet<_>>();
        let all_splits = all_splits.into_iter().collect::<Vec<_>>();
        let source_memberships = source_keys
            .iter()
            .flat_map(|key| {
                let image = &ir.images[key];
                image
                    .split_memberships
                    .iter()
                    .map(move |split| SourceMembership {
                        source_namespace: image.source_namespace.clone(),
                        split: split.clone(),
                        source_image_key: image.source_key.clone(),
                    })
            })
            .collect::<Vec<_>>();
        memberships.insert(image_id.clone(), source_memberships);
        images_index.images_by_hash.insert(
            hash.clone(),
            ImageRecord {
                image_id,
                blake3: hash.clone(),
                canonical_path: relative.clone(),
                known_paths: vec![relative],
                duplicate_paths: Vec::new(),
                file_name: canonical.display_name.clone(),
                byte_size: canonical.byte_size,
                width: canonical.width,
                height: canonical.height,
                media_type: canonical.media_type.clone(),
                source_memberships: Some(all_splits),
            },
        );
        let _ = all_source_paths;
    }
    repository.save_images_index(&images_index).await?;

    let canonical_source_keys = canonical_sources
        .values()
        .map(|keys| keys[0].as_str())
        .collect::<BTreeSet<_>>();
    let projection = ImageProjection::new(
        job,
        ir,
        &plan.request,
        &class_ids,
        &task_ids,
        &tasks,
        limits,
    );
    let task_map = &projection.task_map;
    let mut source_object_outputs: BTreeMap<String, ImportedObjectMapping> = BTreeMap::new();
    let mut event_count = 0_usize;
    let mut annotation_count = 0_usize;
    for (hash, record) in &images_index.images_by_hash {
        let source_key = &canonical_sources[hash][0];
        let generated =
            projection.generate(source_key, &record.image_id, &mut source_object_outputs)?;
        annotation_count += generated.annotation_count;
        let annotation_dir = repository.annotations_dir(&record.image_id);
        std::fs::create_dir_all(&annotation_dir).with_path(&annotation_dir)?;
        let event_path = repository.events_path(&record.image_id);
        crate::fsjson::write_bytes_atomic(&event_path, &generated.event).await?;
        crate::fsjson::write_bytes_atomic(
            &repository.state_path(&record.image_id),
            &generated.state,
        )
        .await?;
        event_count += 1;
    }
    if annotation_count != plan.totals.output_annotations {
        return Err(import_error(
            "plan_output_mismatch",
            "generated annotation count differs from preflight",
        ));
    }

    let import_directory = output.join(paths::IMPORTS_DIR).join(job.import_id.as_str());
    tokio::fs::create_dir_all(&import_directory)
        .await
        .with_path(&import_directory)?;
    let source_objects_path = import_directory.join(paths::IMPORT_SOURCE_OBJECTS_FILE);
    write_source_objects(&source_objects_path, ir, &source_object_outputs)?;
    write_json_atomic(&output.join(paths::SCHEMA_FILE), &labello_schema_bundle()).await?;
    let integrity = output_integrity(&output, &[paths::IMPORT_MANIFEST_FILE, COMPLETION_SENTINEL])?;
    let descriptors = if plan.request.coco_descriptors.is_empty() {
        plan.request
            .descriptor_paths
            .iter()
            .flat_map(|path| {
                plan.request.selected_splits.iter().map(move |split| {
                    labello_domain::ImportDescriptor {
                        kind: labello_domain::ImportDescriptorKind::YoloDataset,
                        descriptor_path: path.clone(),
                        image_root: None,
                        source_namespace: plan.request.source_namespace.clone(),
                        release: plan.request.source_release.clone(),
                        split: split.clone(),
                        pairing_group: None,
                    }
                })
            })
            .collect()
    } else {
        plan.request
            .coco_descriptors
            .iter()
            .map(|descriptor| labello_domain::ImportDescriptor {
                kind: descriptor.kind,
                descriptor_path: descriptor.descriptor_path.clone(),
                image_root: Some(descriptor.image_root.clone()),
                source_namespace: descriptor.source_namespace.clone(),
                release: descriptor.release.clone(),
                split: descriptor.split.clone(),
                pairing_group: descriptor.pairing_group.clone(),
            })
            .collect()
    };
    let category_mappings = plan
        .class_ids
        .iter()
        .map(|(category_key, class_id)| {
            let source = &plan.source_categories[category_key];
            let class = classes
                .iter()
                .find(|class| class.class_id.as_str() == class_id)
                .expect("planned class was built");
            labello_domain::ImportCategoryMapping {
                source_namespace: source.source_namespace.clone(),
                source_category_key: category_key.clone(),
                source_category_id: source.source_category_id.clone(),
                source_name: source.source_name.clone(),
                source_supercategory: source.source_supercategory.clone(),
                class_id: class.class_id.clone(),
                class_name: class.name.clone(),
                color: class.color.clone(),
            }
        })
        .collect::<Vec<_>>();
    let task_mappings = plan
        .task_ids
        .iter()
        .flat_map(|(category_key, ids)| {
            let task_map = &task_map;
            ids.iter().map(move |task_id| {
                let task_id = TaskId::from(task_id.clone());
                labello_domain::ImportTaskMapping {
                    source_category_key: category_key.clone(),
                    task: task_map[&task_id].clone(),
                    intent: manifest_intent(task_intent(&plan.request, &task_id)),
                }
            })
        })
        .collect::<Vec<_>>();
    let skeleton_mappings =
        task_mappings
            .iter()
            .filter_map(|mapping| {
                mapping.task.skeleton.clone().map(|skeleton| {
                    labello_domain::ImportSkeletonMapping {
                        source_category_key: mapping.source_category_key.clone(),
                        target_task_id: mapping.task.task_id.clone(),
                        source_keypoint_names: ir.categories[&mapping.source_category_key]
                            .keypoint_names
                            .clone(),
                        skeleton,
                    }
                })
            })
            .collect::<Vec<_>>();
    let manual_migration_mappings = task_mappings
        .iter()
        .filter_map(|mapping| {
            let config = mapping.task.manual_box_guide_migration.as_ref()?;
            let expected_targets = ir
                .objects
                .iter()
                .filter(|object| {
                    canonical_source_keys.contains(object.source_image_key.as_str())
                        && object.source_category_key == mapping.source_category_key
                        && object.direct_bbox.is_some()
                })
                .count();
            Some(labello_domain::ImportManualMigrationMapping {
                source_category_key: mapping.source_category_key.clone(),
                guide_task_id: config.guide_task_id.clone(),
                target_task_id: mapping.task.task_id.clone(),
                cardinality: config.cardinality,
                allow_exclusion: config.allow_exclusion,
                sequence: config.sequence,
                expected_targets,
            })
        })
        .collect::<Vec<_>>();
    let expected_migration_targets = manual_migration_mappings
        .iter()
        .map(|mapping| mapping.expected_targets)
        .sum();
    let manifest = ImportManifest {
        schema_version: SCHEMA_VERSION,
        import_id: job.import_id.clone(),
        dataset_id: job.destination_dataset_id.clone(),
        source_profile: SourceProfile {
            profile_id: job.profile.id().to_string(),
            profile_version: 1,
        },
        source_fingerprint: plan.source_fingerprint.clone(),
        plan_hash: plan.plan_hash.clone(),
        parser_version: IMPORT_PARSER_VERSION.to_string(),
        tool_version: env!("CARGO_PKG_VERSION").to_string(),
        descriptors,
        source_files: index
            .files
            .values()
            .map(|file| labello_domain::ImportSourceFile {
                relative_path: file.relative_path.clone(),
                byte_size: file.byte_size,
                blake3: file.blake3.clone(),
            })
            .collect(),
        attestations: labello_domain::ImportAttestations {
            ground_truth: plan.request.ground_truth_attested,
            exhaustive: plan.request.exhaustive_attested,
            coverage_scope: plan.request.coverage_scope.clone(),
            provenance: plan.request.attestation_provenance.clone(),
        },
        compatibility_policies: manifest_compatibility(&plan.request.policies),
        transform_policies: manifest_transforms(&plan.request.output),
        acknowledged_warning_codes: plan.request.acknowledged_warning_codes.clone(),
        category_mappings,
        geometry_mappings: plan.request.geometry_mappings.clone(),
        task_mappings,
        skeleton_mappings,
        manual_migration_mappings,
        source_memberships: memberships,
        coverage_totals: plan.coverage.clone(),
        migration_totals: labello_domain::ImportMigrationTotals {
            expected_targets: expected_migration_targets,
        },
        output_totals: labello_domain::ImportOutputTotals {
            images: images_index.images_by_hash.len(),
            classes: plan.class_ids.len(),
            tasks: task_map.len(),
            annotations: annotation_count,
            events: event_count,
            states: images_index.images_by_hash.len(),
            estimated_bytes: plan.totals.estimated_output_bytes,
        },
        output_integrity: integrity,
        created_by: owner.clone(),
        created_at: timestamp,
    };
    write_json_atomic(
        &import_directory.join(paths::IMPORT_MANIFEST_FILE),
        &manifest,
    )
    .await?;
    Ok(())
}

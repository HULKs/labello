//! Validate annotation definitions at their configuration form paths.
use super::{
    ApiResult, DatasetMetadata, TaskDefinition, UpdateDatasetConfigRequest, admin_config::invalid,
};
use labello_domain::{AnnotationType, LabelClass, PrelabelConfig, SkeletonSpec};
use std::collections::BTreeSet;

pub(super) fn valid_relative_path(value: &str) -> bool {
    !value.is_empty()
        && value == value.trim()
        && !value.contains('\\')
        && !value.bytes().any(|b| b.is_ascii_control())
        && value
            .split('/')
            .all(|part| !part.is_empty() && part != "..")
}

pub(super) fn validate_annotation_schema(
    classes: &[LabelClass],
    previous: &[LabelClass],
    migrated: bool,
    tasks: &[TaskDefinition],
    models: &[PrelabelConfig],
) -> ApiResult<()> {
    let mut class_ids = BTreeSet::new();
    for (i, class) in classes.iter().enumerate() {
        let error = |field, code| invalid(&format!("labelClasses[{i}].{field}"), code);
        class
            .class_id
            .validate_path_segment()
            .map_err(|_| error("classId", "invalidId"))?;
        if !class_ids.insert(&class.class_id) {
            return Err(error("classId", "duplicateId"));
        }
        if class.name.trim().is_empty() {
            return Err(error("name", "required"));
        }
    }
    if let Err((index, correction)) =
        labello_domain::class_palette::validate_colour_update(classes, previous, migrated)
    {
        return Err(super::ApiError::class_colour(
            format!("labelClasses[{index}].color"),
            correction,
        ));
    }
    let mut task_ids = BTreeSet::new();
    for (i, task) in tasks.iter().enumerate() {
        let error = |field: &str, code| invalid(&format!("tasks[{i}].{field}"), code);
        task.task_id
            .validate_path_segment()
            .map_err(|_| error("taskId", "invalidId"))?;
        if !task_ids.insert(&task.task_id) {
            return Err(error("taskId", "duplicateId"));
        }
        if task.name.trim().is_empty() {
            return Err(error("name", "required"));
        }
        if !task.review.is_current() {
            return Err(error("reviewWorkflow", "invalidReview"));
        }
        for (j, id) in task.class_ids.iter().enumerate() {
            if !class_ids.contains(id) {
                return Err(error(&format!("classIds[{j}]"), "unknownClass"));
            }
        }
        if task.class_ids.len() > 1 || (task.enabled && task.class_ids.is_empty()) {
            return Err(error("classIds", "invalidClassCount"));
        }
        let mut selected = BTreeSet::new();
        for (j, id) in task.prelabel_config_ids.iter().enumerate() {
            if !models.iter().any(|m| &m.config_id == id) {
                return Err(error(&format!("prelabelConfigIds[{j}]"), "unknownModel"));
            }
            if !selected.insert(id) {
                return Err(error(&format!("prelabelConfigIds[{j}]"), "duplicateId"));
            }
        }
        if task.instructions.title.trim().is_empty() {
            return Err(error("instructions.title", "required"));
        }
        for (j, path) in task.instructions.example_images.iter().enumerate() {
            if labello_storage::tutorial::tutorial_content_type(path).is_none() {
                return Err(error(
                    &format!("instructions.exampleImages[{j}]"),
                    "invalidPath",
                ));
            }
        }
        if task.annotation_type == AnnotationType::Skeleton {
            let skeleton = task
                .skeleton
                .as_ref()
                .ok_or_else(|| error("skeleton", "required"))?;
            validate_skeleton(skeleton, i)?;
        }
        if let Some(migration) = &task.manual_box_guide_migration {
            let path = "manualBoxGuideMigration.guideTaskId";
            let guide = tasks
                .iter()
                .find(|t| t.task_id == migration.guide_task_id)
                .ok_or_else(|| error(path, "unknownGuide"))?;
            task.validate_manual_migration(guide)
                .map_err(|_| error(path, "invalidGuide"))?;
        }
    }
    Ok(())
}

fn validate_skeleton(spec: &SkeletonSpec, task: usize) -> ApiResult<()> {
    let error = |field: &str, code| invalid(&format!("tasks[{task}].skeleton.{field}"), code);
    if spec.keypoints.is_empty() {
        return Err(error("keypoints", "required"));
    }
    let mut points = BTreeSet::new();
    for (i, point) in spec.keypoints.iter().enumerate() {
        let path = format!("keypoints[{i}].name");
        if point.name.trim().is_empty() {
            return Err(error(&path, "required"));
        }
        if !points.insert(&point.name) {
            return Err(error(&path, "duplicateName"));
        }
    }
    let mut edges = BTreeSet::new();
    for (i, edge) in spec.edges.iter().enumerate() {
        for (field, point) in [("from", &edge.from), ("to", &edge.to)] {
            if !points.contains(point) {
                return Err(error(&format!("edges[{i}].{field}"), "unknownKeypoint"));
            }
        }
        if edge.from == edge.to {
            return Err(error(&format!("edges[{i}].to"), "selfLoop"));
        }
        let mut pair = [&edge.from, &edge.to];
        pair.sort();
        if !edges.insert(pair) {
            return Err(error(&format!("edges[{i}]"), "duplicateEdge"));
        }
    }
    Ok(())
}

pub(super) fn validate_prelabels(
    metadata: &DatasetMetadata,
    request: &UpdateDatasetConfigRequest,
) -> ApiResult<()> {
    let mut prelabel_ids = BTreeSet::new();
    for (i, config) in request.prelabel_configs.iter().enumerate() {
        let path = format!("prelabelConfigs[{i}]");
        if !prelabel_ids.insert(&config.config_id) {
            return Err(invalid(&format!("{path}.configId"), "duplicate"));
        }
        // Historical scaffold configurations remain readable until explicitly edited.
        if !metadata.prelabel_configs.contains(config) {
            for (field, value) in [
                ("name", &config.name),
                ("model.modelId", &config.model.model_id),
                ("model.displayName", &config.model.display_name),
                ("model.location", &config.model.location),
            ] {
                if value.trim().is_empty() {
                    return Err(invalid(&format!("{path}.{field}"), "required"));
                }
            }
            config
                .config_id
                .validate_path_segment()
                .map_err(|_| invalid(&format!("{path}.configId"), "invalidId"))?;
            labello_domain::ModelSpec::validate_location(&config.model.location)
                .map_err(|_| invalid(&format!("{path}.model.location"), "invalidPath"))?;
            for (field, value) in [
                (
                    "confidenceThreshold",
                    config.output_processing.confidence_threshold,
                ),
                (
                    "suppressOverlapsIou",
                    config.output_processing.iou_threshold(),
                ),
            ] {
                if !(0.0..=1.0).contains(&value) {
                    return Err(invalid(
                        &format!("{path}.outputProcessing.{field}"),
                        "outOfRange",
                    ));
                }
            }
            config
                .validate()
                .map_err(|_| invalid(&format!("{path}.yolo"), "invalidModel"))?;
        }
        if let Some(spec) = &config.yolo {
            let positional = spec
                .class_ids
                .iter()
                .enumerate()
                .filter_map(|(j, id)| id.as_ref().map(|id| (id, format!("classIds[{j}]"))));
            let explicit = spec
                .class_mappings
                .iter()
                .enumerate()
                .map(|(j, m)| (&m.class_id, format!("classMappings[{j}].classId")));
            for (id, field) in positional.chain(explicit) {
                if !request
                    .label_classes
                    .iter()
                    .any(|class| &class.class_id == id)
                {
                    return Err(invalid(&format!("{path}.yolo.{field}"), "unknownClass"));
                }
            }
        }
    }

    Ok(())
}

pub(super) fn replace_tasks(
    metadata: &mut DatasetMetadata,
    tasks: Vec<TaskDefinition>,
) -> ApiResult<()> {
    if metadata.schema_version == labello_domain::POSE_SCHEMA_VERSION {
        for (id, history) in &metadata.pose_templates {
            let Some((index, task)) = tasks.iter().enumerate().find(|(_, t)| &t.task_id == id)
            else {
                return Err(invalid("tasks", "pinnedTemplate"));
            };
            if task.annotation_type != labello_domain::AnnotationType::Skeleton
                || task.skeleton.as_ref() != history.revisions.last().map(|r| &r.layout)
            {
                return Err(invalid(
                    &format!("tasks[{index}].skeleton"),
                    "pinnedTemplate",
                ));
            }
        }
        for (index, task) in tasks.iter().enumerate() {
            if task.annotation_type == labello_domain::AnnotationType::Skeleton
                && !metadata.pose_templates.contains_key(&task.task_id)
            {
                let revision = labello_domain::TemplateRevision::from_task(task)
                    .ok_or_else(|| invalid(&format!("tasks[{index}].skeleton"), "invalidLayout"))?;
                metadata.pose_templates.insert(
                    task.task_id.clone(),
                    labello_domain::TemplateHistory {
                        revisions: vec![revision],
                        mappings: Vec::new(),
                        presentation: Default::default(),
                    },
                );
            }
        }
    }
    metadata.tasks = tasks;
    Ok(())
}

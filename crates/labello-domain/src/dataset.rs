use std::collections::{BTreeMap, BTreeSet};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::{
    ClassId, DatasetId, DatasetRoleAssignment, ImageDimensions, ImageId, ImportId, LabelClass,
    MigrationRecord, PrelabelConfig, SCHEMA_VERSION, TaskDefinition, TaskId, TaskStatus, Timestamp,
};

pub const DEFAULT_PRELOAD_QUEUE_SIZE: usize = 2;
pub const MAX_PRELOAD_QUEUE_SIZE: usize = 200;

pub fn default_preload_queue_size() -> usize {
    DEFAULT_PRELOAD_QUEUE_SIZE
}

pub fn validate_preload_queue_size(size: usize) -> crate::DomainResult<()> {
    if !(1..=MAX_PRELOAD_QUEUE_SIZE).contains(&size) {
        return Err(crate::DomainError::InvalidSchemaArtifact(format!(
            "preloadQueueSize must be between 1 and {MAX_PRELOAD_QUEUE_SIZE}"
        )));
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DatasetMetadata {
    #[serde(serialize_with = "crate::pose::serialize_artifact_version")]
    pub schema_version: u32,
    pub dataset_id: DatasetId,
    pub name: String,
    pub dataset_root: String,
    pub image_roots: Vec<String>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub migration_history: Vec<MigrationRecord>,
    pub label_classes: Vec<LabelClass>,
    pub tasks: Vec<TaskDefinition>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        serialize_with = "crate::pose::serialize_staged"
    )]
    #[schemars(skip)]
    pub pose_templates: BTreeMap<TaskId, crate::TemplateHistory>,
    pub images: BTreeMap<ImageId, ImageRecord>,
    pub role_assignments: Vec<DatasetRoleAssignment>,
    pub imbalance: Option<ImbalanceConfig>,
    #[serde(default = "default_preload_queue_size")]
    pub preload_queue_size: usize,
    #[serde(default)]
    pub workflow_queue: crate::WorkflowQueueConfig,
    #[serde(default)]
    pub bounding_box_visibility: crate::BoundingBoxVisibility,
    pub prelabel_configs: Vec<PrelabelConfig>,
}

impl DatasetMetadata {
    pub fn new(dataset_id: DatasetId, name: impl Into<String>, timestamp: Timestamp) -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            dataset_id,
            name: name.into(),
            dataset_root: ".".to_string(),
            image_roots: vec!["images".to_string()],
            created_at: timestamp,
            updated_at: timestamp,
            migration_history: Vec::new(),
            label_classes: Vec::new(),
            tasks: Vec::new(),
            pose_templates: BTreeMap::new(),
            images: BTreeMap::new(),
            role_assignments: Vec::new(),
            imbalance: None,
            preload_queue_size: DEFAULT_PRELOAD_QUEUE_SIZE,
            workflow_queue: crate::WorkflowQueueConfig::default(),
            bounding_box_visibility: crate::BoundingBoxVisibility::default(),
            prelabel_configs: Vec::new(),
        }
    }

    /// Copy portable annotation definitions, keeping dataset identity and data independent.
    pub fn copy_annotation_schema_from(&mut self, source: &Self) {
        self.label_classes = source.label_classes.clone();
        self.tasks = source.tasks.clone();
        self.pose_templates = source.pose_templates.clone();
        for task in &mut self.tasks {
            // These resources belong to the source dataset, not the annotation schema.
            task.instructions.example_images.clear();
            task.prelabel_config_ids.clear();
            // Migration targets and provenance are not copied into the fresh dataset.
            task.manual_box_guide_migration = None;
        }
    }

    pub fn task(&self, task_id: &crate::TaskId) -> Option<&TaskDefinition> {
        self.tasks.iter().find(|task| &task.task_id == task_id)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DatasetConfig {
    #[serde(default)]
    pub review_policy_version: u32,
    #[serde(serialize_with = "crate::pose::serialize_artifact_version")]
    pub schema_version: u32,
    pub dataset_id: DatasetId,
    pub name: String,
    pub dataset_root: String,
    pub image_roots: Vec<String>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub migration_history: Vec<MigrationRecord>,
    pub label_classes: Vec<LabelClass>,
    pub tasks: Vec<TaskDefinition>,
    #[serde(
        default,
        skip_serializing_if = "BTreeMap::is_empty",
        serialize_with = "crate::pose::serialize_staged"
    )]
    #[schemars(skip)]
    pub pose_templates: BTreeMap<TaskId, crate::TemplateHistory>,
    pub role_assignments: Vec<DatasetRoleAssignment>,
    pub imbalance: Option<ImbalanceConfig>,
    #[serde(default = "default_preload_queue_size")]
    pub preload_queue_size: usize,
    #[serde(default)]
    pub workflow_queue: crate::WorkflowQueueConfig,
    #[serde(default)]
    pub bounding_box_visibility: crate::BoundingBoxVisibility,
    pub prelabel_configs: Vec<PrelabelConfig>,
}

impl DatasetConfig {
    pub fn validate_pose_templates(&self) -> crate::DomainResult<()> {
        crate::validate_event_schema_version(self.schema_version)?;
        if self.schema_version != crate::POSE_SCHEMA_VERSION {
            if self.pose_templates.is_empty() {
                return Ok(());
            }
            return Err(crate::DomainError::InvalidSchemaArtifact(
                "template histories require v4".into(),
            ));
        }
        for (id, history) in &self.pose_templates {
            history.validate()?;
            let revision = history.revisions.last().expect("validated template");
            if !self.tasks.iter().any(|task| {
                &task.task_id == id
                    && task.annotation_type == crate::AnnotationType::Skeleton
                    && task.skeleton.as_ref() == Some(&revision.layout)
            }) {
                return Err(crate::DomainError::InvalidSchemaArtifact(
                    "template history differs from task layout".into(),
                ));
            }
        }
        Ok(())
    }

    pub fn revision(metadata: &DatasetMetadata) -> serde_json::Result<String> {
        let bytes = serde_json::to_vec(&Self::from_metadata(metadata))?;
        Ok(blake3::hash(&bytes).to_hex().to_string())
    }

    pub fn from_metadata(metadata: &DatasetMetadata) -> Self {
        Self {
            review_policy_version: 1,
            schema_version: metadata.schema_version,
            dataset_id: metadata.dataset_id.clone(),
            name: metadata.name.clone(),
            dataset_root: metadata.dataset_root.clone(),
            image_roots: if metadata.image_roots.is_empty() {
                vec!["images".to_string()]
            } else {
                metadata.image_roots.clone()
            },
            created_at: metadata.created_at,
            updated_at: metadata.updated_at,
            migration_history: metadata.migration_history.clone(),
            label_classes: metadata.label_classes.clone(),
            tasks: metadata.tasks.clone(),
            pose_templates: metadata.pose_templates.clone(),
            role_assignments: metadata.role_assignments.clone(),
            imbalance: metadata.imbalance.clone(),
            preload_queue_size: metadata.preload_queue_size,
            workflow_queue: metadata.workflow_queue.clone(),
            bounding_box_visibility: metadata.bounding_box_visibility,
            prelabel_configs: metadata.prelabel_configs.clone(),
        }
    }

    pub fn into_metadata(self, images: BTreeMap<ImageId, ImageRecord>) -> DatasetMetadata {
        DatasetMetadata {
            schema_version: self.schema_version,
            dataset_id: self.dataset_id,
            name: self.name,
            dataset_root: self.dataset_root,
            image_roots: if self.image_roots.is_empty() {
                vec!["images".to_string()]
            } else {
                self.image_roots
            },
            created_at: self.created_at,
            updated_at: self.updated_at,
            migration_history: self.migration_history,
            label_classes: self.label_classes,
            tasks: self.tasks,
            pose_templates: self.pose_templates,
            images,
            role_assignments: self.role_assignments,
            imbalance: self.imbalance,
            preload_queue_size: self.preload_queue_size,
            workflow_queue: self.workflow_queue,
            bounding_box_visibility: self.bounding_box_visibility,
            prelabel_configs: self.prelabel_configs,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ImageRecord {
    pub image_id: ImageId,
    pub blake3: String,
    pub canonical_path: String,
    pub known_paths: Vec<String>,
    pub duplicate_paths: Vec<String>,
    pub file_name: String,
    pub byte_size: u64,
    pub width: u32,
    pub height: u32,
    pub media_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_memberships: Option<Vec<String>>,
}

impl ImageRecord {
    pub fn dimensions(&self) -> ImageDimensions {
        ImageDimensions {
            width: self.width,
            height: self.height,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ImagesIndex {
    pub schema_version: u32,
    #[serde(default)]
    pub image_count: usize,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub detached_by_hash: BTreeMap<String, ImageRecord>,
    pub images_by_hash: BTreeMap<String, ImageRecord>,
}

impl Default for ImagesIndex {
    fn default() -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            image_count: 0,
            detached_by_hash: BTreeMap::new(),
            images_by_hash: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImbalanceConfig {
    pub max_difference: u64,
    pub enforce: bool,
}

impl ImbalanceConfig {
    pub fn blocks_count(&self, selected_count: usize, minimum_peer_count: usize) -> bool {
        selected_count.saturating_sub(minimum_peer_count) as u128 > u128::from(self.max_difference)
    }

    pub fn blocked_tasks(
        &self,
        enabled_task_ids: &[TaskId],
        counts: &BTreeMap<TaskId, usize>,
    ) -> BTreeSet<TaskId> {
        if enabled_task_ids.len() < 2 {
            return BTreeSet::new();
        }
        enabled_task_ids
            .iter()
            .filter_map(|selected_task_id| {
                let selected_count = counts.get(selected_task_id).copied().unwrap_or_default();
                let minimum_peer_count = enabled_task_ids
                    .iter()
                    .filter(|task_id| *task_id != selected_task_id)
                    .map(|task_id| counts.get(task_id).copied().unwrap_or_default())
                    .min()
                    .expect("at least one enabled peer must exist");
                self.blocks_count(selected_count, minimum_peer_count)
                    .then(|| selected_task_id.clone())
            })
            .collect()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotFileEntry {
    pub path: String,
    pub byte_size: u64,
    pub blake3: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DatasetSnapshot {
    pub schema_version: u32,
    pub snapshot_id: String,
    pub dataset_id: DatasetId,
    pub created_at: Timestamp,
    pub includes_image_bytes: bool,
    pub total_bytes: u64,
    pub files: Vec<SnapshotFileEntry>,
    #[serde(default)]
    pub imports: Vec<SnapshotImportEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotImportEntry {
    pub import_id: ImportId,
    pub manifest_path: String,
    pub source_objects_path: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ImageExplorerItem {
    pub image: ImageRecord,
    pub task_statuses: BTreeMap<TaskId, TaskStatus>,
    pub class_ids: BTreeSet<ClassId>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ImageExplorerPage {
    pub items: Vec<ImageExplorerItem>,
    pub page: usize,
    pub page_size: usize,
    pub total_items: usize,
    pub total_pages: usize,
}

impl Default for ImbalanceConfig {
    fn default() -> Self {
        Self {
            max_difference: 10,
            enforce: false,
        }
    }
}

#[cfg(test)]
mod imbalance_tests {
    use super::*;

    #[test]
    fn absolute_window_uses_strict_gap_boundary_and_zero_counts() {
        let config = ImbalanceConfig {
            max_difference: 2,
            enforce: true,
        };

        assert!(!config.blocks_count(0, 0));
        assert!(!config.blocks_count(2, 0));
        assert!(config.blocks_count(3, 0));
        assert!(!config.blocks_count(7, 5));
        assert!(config.blocks_count(8, 5));
        assert!(!config.blocks_count(3, 8));
    }

    #[test]
    fn blocked_tasks_considers_only_the_supplied_enabled_peers() {
        let first = TaskId::from("first");
        let second = TaskId::from("second");
        let disabled = TaskId::from("disabled");
        let config = ImbalanceConfig {
            max_difference: 1,
            enforce: true,
        };
        let counts = BTreeMap::from([
            (first.clone(), 2),
            (second.clone(), 0),
            (disabled.clone(), 100),
        ]);

        assert_eq!(
            config.blocked_tasks(&[first.clone(), second], &counts),
            BTreeSet::from([first.clone()])
        );
        assert!(config.blocked_tasks(&[first], &counts).is_empty());
        assert!(config.blocked_tasks(&[], &counts).is_empty());
    }

    #[test]
    fn absolute_window_is_the_only_supported_configuration_shape() {
        let config: ImbalanceConfig = serde_json::from_value(serde_json::json!({
            "maxDifference": 3,
            "enforce": true
        }))
        .unwrap();
        assert_eq!(
            config,
            ImbalanceConfig {
                max_difference: 3,
                enforce: true,
            }
        );
        assert_eq!(
            serde_json::to_value(config).unwrap(),
            serde_json::json!({
                "maxDifference": 3,
                "enforce": true
            })
        );
        assert!(
            serde_json::from_value::<ImbalanceConfig>(serde_json::json!({
                "maxRatio": 2.0,
                "enforce": true
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<ImbalanceConfig>(serde_json::json!({
                "policy": { "kind": "absoluteWindow", "maxDifference": 3 },
                "enforce": true
            }))
            .is_err()
        );
    }
}

#[cfg(test)]
mod preload_configuration_tests {
    use super::*;

    #[test]
    fn absent_queue_setting_defaults_in_current_and_legacy_configuration() {
        let metadata = DatasetMetadata::new(DatasetId::from("ds"), "Dataset", crate::now());
        for version in [2, 3] {
            let mut value = serde_json::to_value(DatasetConfig::from_metadata(&metadata)).unwrap();
            value["schemaVersion"] = serde_json::json!(version);
            value.as_object_mut().unwrap().remove("preloadQueueSize");
            let config: DatasetConfig = serde_json::from_value(value).unwrap();
            assert_eq!(config.preload_queue_size, DEFAULT_PRELOAD_QUEUE_SIZE);
            assert_eq!(
                config.into_metadata(BTreeMap::new()).preload_queue_size,
                DEFAULT_PRELOAD_QUEUE_SIZE
            );
        }
    }

    #[test]
    fn queue_configuration_round_trips_and_rejects_out_of_range_sizes() {
        for size in [1, 2, 100, MAX_PRELOAD_QUEUE_SIZE] {
            validate_preload_queue_size(size).unwrap();
            let mut metadata = DatasetMetadata::new(DatasetId::from("ds"), "Dataset", crate::now());
            metadata.preload_queue_size = size;
            let json = serde_json::to_string(&DatasetConfig::from_metadata(&metadata)).unwrap();
            let config: DatasetConfig = serde_json::from_str(&json).unwrap();
            assert_eq!(
                config.into_metadata(BTreeMap::new()).preload_queue_size,
                size
            );
        }
        for size in [0, MAX_PRELOAD_QUEUE_SIZE + 1, usize::MAX] {
            assert!(validate_preload_queue_size(size).is_err());
        }
    }
}

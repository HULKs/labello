use std::{
    collections::{BTreeMap, BTreeSet},
    io::{BufRead, Read},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    },
    time::Instant,
};

use labello_domain::{
    ImportCoverage, ImportGeometryKind, ImportGeometryPolicy, KeypointState, SCHEMA_VERSION,
};
use serde_json::Value;

use super::{
    image_validation::{DecodedImageMemoryLimiter, validate_image},
    ir::{F64Box, ImportIr, IrCategory, IrImage, IrKeypoint, IrObject},
    source::{
        SourceAccess, SourceIndex, import_error, join_source_path, parent_source_path,
        source_extension,
    },
    types::*,
};
use crate::{StorageError, StorageResult};

const MAX_STRUCTURED_NODES: usize = 1_000_000;
const MAX_STRUCTURED_VALUE_BYTES: usize = 1024 * 1024;
const MAX_YAML_ALIASES: usize = 0;
const YOLO_SPLIT_KEYS: [&str; 3] = ["train", "val", "test"];
pub(super) const YOLO_BOUNDARY_ROUNDING_TOLERANCE: f64 = 1e-6;

pub(super) struct PreflightOutput {
    pub plan: ImportPlan,
    pub ir: ImportIr,
    pub timings: PreflightTimings,
}

pub(super) struct PreflightTimings {
    pub parse_ms: u64,
    pub semantic_validation_ms: u64,
    pub plan_assembly_ms: u64,
    pub plan_hash_ms: u64,
}

struct ImageValidationWork {
    source_path: String,
    physical_path: PathBuf,
    registered: RegisteredFile,
}

struct YoloImageSelection {
    source_path: String,
    split_memberships: BTreeSet<String>,
}

include!("formats/pipeline.rs");
include!("formats/yolo.rs");
include!("formats/coco.rs");
include!("formats/planning.rs");
include!("formats/validation.rs");

pub(super) fn detect_descriptors(
    source: &SourceAccess<'_>,
    index: &SourceIndex,
    limits: &ImportLimits,
) -> StorageResult<Vec<DetectedDescriptor>> {
    let mut result = Vec::new();
    let mut remaining = limits.descriptor_bytes;
    for file in index.files.values().filter(|file| file.complete) {
        let path = &file.relative_path;
        let Some(extension) = source_extension(path) else {
            continue;
        };
        if !matches!(extension.as_str(), "json" | "yaml" | "yml") {
            continue;
        }
        remaining = remaining.checked_sub(file.byte_size).ok_or_else(|| {
            import_error(
                "descriptor_byte_limit",
                "candidate descriptors exceed the inspection limit",
            )
        })?;
        let (profile, splits) = if extension == "json" {
            let bytes = source.read_limited(path, limits.descriptor_bytes)?;
            enforce_json_nesting(&bytes, limits.structured_data_nesting)?;
            let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
                continue;
            };
            let Some(categories) = value["categories"].as_array() else {
                continue;
            };
            if !value["annotations"].is_array() || !value["images"].is_array() {
                continue;
            }
            let pose = categories
                .iter()
                .any(|c| c["keypoints"].as_array().is_some_and(|v| !v.is_empty()));
            let name = std::path::Path::new(path)
                .file_stem()
                .and_then(|v| v.to_str())
                .unwrap_or("");
            let split = name
                .rsplit('_')
                .next()
                .filter(|s| s.starts_with("train") || s.starts_with("val") || s.starts_with("test"))
                .unwrap_or("train");
            (
                if pose {
                    ImportProfile::CocoKeypointsGtV1
                } else {
                    ImportProfile::CocoInstancesGtV1
                },
                vec![split.to_owned()],
            )
        } else {
            let object = match parse_yolo_mapping(source, path, limits) {
                Ok(value) => value,
                Err(StorageError::Import { .. }) => continue,
                Err(error) => return Err(error),
            };
            if !object.contains_key("names") {
                continue;
            }
            let splits = YOLO_SPLIT_KEYS
                .into_iter()
                .filter(|key| object.get(*key).is_some_and(|v| yaml_strings(v).is_ok()))
                .map(str::to_owned)
                .collect::<Vec<_>>();
            if splits.is_empty() {
                continue;
            }
            (
                if object.contains_key("kpt_shape") {
                    ImportProfile::UltralyticsYoloPoseV1
                } else {
                    ImportProfile::UltralyticsYoloDetectV1
                },
                splits,
            )
        };
        result.push(DetectedDescriptor {
            file_id: file.file_id.clone(),
            profile,
            splits,
        });
    }
    Ok(result)
}

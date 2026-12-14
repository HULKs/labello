//! Build-time kind and conversion policy. Payload revisions identify editor contracts.
mod geometry;
use self::geometry::{invalid_draft, pose_draft, pose_final};
use crate::*;
use schemars::{JsonSchema, schema::RootSchema};
use serde::Serialize;

pub struct Kind {
    pub id: &'static str,
    pub revision: u16,
    pub display_name: &'static str,
    pub model_adapter: Option<ModelAdapter>,
    pub score_weight: Option<ScoreWeight>,
    pub workflows: &'static [WorkflowVariant],
    pub review_target: Option<KindReviewTarget>,
    pub completion_unit: CompletionUnit,
    pub annotation_type: AnnotationType,
    /// Kind-specific settings (the optional skeleton field of a task).
    pub config_schema: fn() -> RootSchema,
    pub draft_schema: fn() -> RootSchema,
    pub final_schema: fn() -> RootSchema,
    draft_policy: fn(&TaskDefinition, &AnnotationGeometry) -> DomainResult<()>,
    final_policy: fn(&TaskDefinition, &AnnotationGeometry) -> DomainResult<()>,
    pub validate_settings: fn(Option<&SkeletonSpec>) -> bool,
    pub export_profile: Option<ExportProfile>,
    pub batch_inference: bool,
    pub evidence:
        fn(&ImageState, &TaskDefinition, &[EventLogEntry]) -> Option<ExportOmissionReason>,
    pub remaining_work: fn(usize, usize) -> usize,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum KindReviewTarget {
    ObjectAndOverview,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CompletionUnit {
    ImageWorkflow,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelAdapter {
    UltralyticsYoloDetectOnnx,
    UltralyticsYoloPoseOnnx,
}

impl ModelAdapter {
    pub fn accepts(self, task: &TaskDefinition, spec: &YoloModelSpec) -> bool {
        match self {
            Self::UltralyticsYoloDetectOnnx => spec.keypoints.is_empty(),
            Self::UltralyticsYoloPoseOnnx => task.skeleton.as_ref().is_some_and(|s| {
                !spec.keypoints.is_empty()
                    && s.keypoints
                        .iter()
                        .map(|k| &k.name)
                        .eq(spec.keypoints.iter())
            }),
        }
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ScoreWeight {
    Box2000,
    FirstLandmark1000Additional500,
}

impl ScoreWeight {
    pub fn hundredths(self, landmarks: usize) -> i64 {
        match self {
            Self::Box2000 => 2000,
            Self::FirstLandmark1000Additional500 => 1000 + 500 * landmarks.saturating_sub(1) as i64,
        }
    }
}

fn schema<T: JsonSchema>() -> RootSchema {
    schemars::schema_for!(T)
}

pub static BOX: Kind = Kind {
    id: "bounding_box",
    display_name: "Bounding box",
    model_adapter: Some(ModelAdapter::UltralyticsYoloDetectOnnx),
    score_weight: Some(ScoreWeight::Box2000),
    workflows: &[WorkflowVariant::Objects, WorkflowVariant::Overview],
    review_target: Some(KindReviewTarget::ObjectAndOverview),
    completion_unit: CompletionUnit::ImageWorkflow,
    revision: 1,
    annotation_type: AnnotationType::BoundingBox,
    config_schema: schema::<()>,
    draft_schema: schema::<BoundingBox>,
    final_schema: schema::<BoundingBox>,
    draft_policy: |_, _| Ok(()),
    final_policy: |_, geometry| geometry.validate(),
    validate_settings: |spec| spec.is_none(),
    export_profile: Some(ExportProfile::UltralyticsYoloDetectV1),
    evidence: ImageState::export_task_omission,
    remaining_work: usize::saturating_add,
    batch_inference: true,
};
pub static SKELETON: Kind = Kind {
    id: "skeleton",
    display_name: "Skeleton",
    model_adapter: Some(ModelAdapter::UltralyticsYoloPoseOnnx),
    score_weight: Some(ScoreWeight::FirstLandmark1000Additional500),
    workflows: &[WorkflowVariant::Objects, WorkflowVariant::Overview],
    review_target: Some(KindReviewTarget::ObjectAndOverview),
    completion_unit: CompletionUnit::ImageWorkflow,
    revision: 1,
    annotation_type: AnnotationType::Skeleton,
    config_schema: schema::<SkeletonSpec>,
    draft_schema: schema::<SkeletonGeometry>,
    final_schema: schema::<SkeletonGeometry>,
    draft_policy: pose_draft,
    final_policy: pose_final,
    validate_settings: |spec| spec.is_some_and(SkeletonSpec::has_valid_topology),
    export_profile: Some(ExportProfile::UltralyticsYoloPoseV1),
    evidence: ImageState::export_task_omission,
    remaining_work: usize::saturating_add,
    batch_inference: false,
};
pub const KINDS: [&Kind; 2] = [&BOX, &SKELETON];

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UnsupportedKind {
    UnknownKind,
    UnsupportedRevision,
}

pub fn lookup(id: &str, revision: u16) -> Result<&'static Kind, UnsupportedKind> {
    KINDS
        .into_iter()
        .find(|kind| kind.id == id && kind.revision == revision)
        .ok_or_else(|| {
            if KINDS.iter().any(|k| k.id == id) {
                UnsupportedKind::UnsupportedRevision
            } else {
                UnsupportedKind::UnknownKind
            }
        })
}

impl AnnotationType {
    pub fn kind(&self) -> &'static Kind {
        match self {
            Self::BoundingBox => &BOX,
            Self::Skeleton => &SKELETON,
        }
    }
}

impl AnnotationGeometry {
    pub fn kind(&self) -> &'static Kind {
        match self {
            Self::BoundingBox(_) => &BOX,
            Self::Skeleton(_) => &SKELETON,
        }
    }
}

impl Kind {
    pub fn validate_draft(
        &self,
        task: &TaskDefinition,
        geometry: &AnnotationGeometry,
    ) -> DomainResult<()> {
        geometry.validate()?;
        if self.annotation_type != task.annotation_type
            || self.annotation_type != geometry.kind().annotation_type
        {
            return Err(invalid_draft());
        }
        (self.draft_policy)(task, geometry)
    }

    pub fn validate_final_geometry(
        &self,
        task: &TaskDefinition,
        geometry: &AnnotationGeometry,
    ) -> DomainResult<()> {
        if self.annotation_type != task.annotation_type
            || self.annotation_type != geometry.kind().annotation_type
        {
            return Err(DomainError::AnnotationTypeMismatch {
                task_id: task.task_id.to_string(),
                annotation_type: self.id.into(),
            });
        }
        (self.final_policy)(task, geometry)
    }

    pub fn completion_evidence(
        &self,
        state: &ImageState,
        task: &TaskDefinition,
        events: &[EventLogEntry],
    ) -> bool {
        self.annotation_type == task.annotation_type
            && (self.evidence)(state, task, events).is_none()
    }

    /// Both current kinds count one receipt per outstanding object and required Overview.
    pub fn estimated_remaining_work(
        &self,
        pending_objects: usize,
        pending_overviews: usize,
    ) -> usize {
        (self.remaining_work)(pending_objects, pending_overviews)
    }

    /// The footprint used for prepared-object overlap, including one-point poses.
    pub fn overlap_bounds(&self, geometry: &AnnotationGeometry) -> Option<BoundingBox> {
        if self.annotation_type != geometry.kind().annotation_type {
            return None;
        }
        match geometry {
            AnnotationGeometry::BoundingBox(bbox) => Some(*bbox),
            AnnotationGeometry::Skeleton(pose) => {
                let mut points = pose.keypoints.iter().filter_map(|point| point.point);
                let first = points.next()?;
                let (mut x, mut y, mut right, mut bottom) = (first.x, first.y, first.x, first.y);
                for point in points {
                    x = x.min(point.x);
                    y = y.min(point.y);
                    right = right.max(point.x);
                    bottom = bottom.max(point.y);
                }
                Some(BoundingBox {
                    x,
                    y,
                    width: (right - x).max(0.01),
                    height: (bottom - y).max(0.01),
                })
            }
        }
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FrozenSelection {
    /// Snapshot the mapped category's source objects with a direct box during import.
    /// Boxes discovered later, including generated companions, never become guides.
    DirectBoxesAtImport,
    SourceBoxesAtStart,
}

pub struct Conversion {
    pub source: &'static Kind,
    pub destination: &'static Kind,
    pub policy_revision: u16,
    pub cardinality: MigrationCardinality,
    pub frozen_selection: FrozenSelection,
    pub in_place_selection: FrozenSelection,
    pub sequence: MigrationSequence,
    pub dispositions: &'static [&'static str],
    pub completion: &'static str,
    pub companion: &'static str,
}

pub const CONVERSIONS: [Conversion; 1] = [Conversion {
    source: &BOX,
    destination: &SKELETON,
    policy_revision: 1,
    cardinality: MigrationCardinality::ExactlyOne,
    frozen_selection: FrozenSelection::DirectBoxesAtImport,
    in_place_selection: FrozenSelection::SourceBoxesAtStart,
    sequence: MigrationSequence::ImportedSpatialOrderV1,
    dispositions: &["annotated", "excluded"],
    completion: "all_guides_resolved_and_overview_confirmed",
    companion: "atomic_box_for_discovered_pose_independent_review",
}];
pub fn conversion(
    source: &AnnotationType,
    destination: &AnnotationType,
) -> Option<&'static Conversion> {
    CONVERSIONS.iter().find(|entry| {
        &entry.source.annotation_type == source && &entry.destination.annotation_type == destination
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_keys_are_unique_and_cover_existing_adapters() {
        for kind in KINDS {
            assert!(std::ptr::eq(lookup(kind.id, kind.revision).unwrap(), kind));
            assert!(std::ptr::eq(kind.annotation_type.kind(), kind));
            assert_eq!(
                kind.export_profile.unwrap().annotation_type(),
                kind.annotation_type
            );
            assert!(kind.score_weight.is_some());
            assert!(kind.model_adapter.is_some());
            assert_eq!(kind.estimated_remaining_work(2, 1), 3);
        }
        assert!(conversion(&BOX.annotation_type, &SKELETON.annotation_type).is_some());
        assert!(conversion(&SKELETON.annotation_type, &BOX.annotation_type).is_none());
    }

    #[test]
    fn unfamiliar_editors_have_no_executable_descriptor() {
        for probe in ["polyline", "image_classification"] {
            assert_eq!(lookup(probe, 1).err(), Some(UnsupportedKind::UnknownKind));
        }
        assert_eq!(
            lookup("skeleton", 2).err(),
            Some(UnsupportedKind::UnsupportedRevision)
        );
    }
}

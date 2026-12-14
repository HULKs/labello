use super::*;

pub(super) fn invalid_draft() -> DomainError {
    DomainError::InvalidWorkflow("partial geometry does not match the workflow".into())
}

pub(super) fn pose_draft(task: &TaskDefinition, geometry: &AnnotationGeometry) -> DomainResult<()> {
    let AnnotationGeometry::Skeleton(skeleton) = geometry else {
        return Err(invalid_draft());
    };
    let spec = task.skeleton.as_ref().ok_or_else(invalid_draft)?;
    let mut names = std::collections::BTreeSet::new();
    if skeleton.keypoints.len() > spec.keypoints.len()
        || skeleton.keypoints.iter().any(|keypoint| {
            !names.insert(&keypoint.name)
                || !spec.keypoints.iter().any(|k| k.name == keypoint.name)
                || (keypoint.state == KeypointState::Hidden && !spec.allow_hidden)
                || (keypoint.state == KeypointState::Absent && !spec.allow_absent)
        })
    {
        return Err(invalid_draft());
    }
    Ok(())
}

pub(super) fn pose_final(task: &TaskDefinition, geometry: &AnnotationGeometry) -> DomainResult<()> {
    let AnnotationGeometry::Skeleton(skeleton) = geometry else {
        return Err(DomainError::AnnotationTypeMismatch {
            task_id: task.task_id.to_string(),
            annotation_type: task.annotation_type.to_string(),
        });
    };
    let spec = task.skeleton.as_ref().ok_or_else(|| {
        DomainError::InvalidGeometry(format!(
            "skeleton task {} has no skeleton specification",
            task.task_id
        ))
    })?;
    spec.validate_final_skeleton(skeleton)
}

impl SkeletonSpec {
    pub(crate) fn validate_final_skeleton(&self, skeleton: &SkeletonGeometry) -> DomainResult<()> {
        if skeleton.keypoints.len() != self.keypoints.len() {
            return Err(DomainError::InvalidGeometry(format!(
                "skeleton has {} keypoints; template requires {}",
                skeleton.keypoints.len(),
                self.keypoints.len()
            )));
        }
        for (keypoint, expected) in skeleton.keypoints.iter().zip(&self.keypoints) {
            if keypoint.name != expected.name {
                return Err(DomainError::InvalidGeometry(format!(
                    "skeleton keypoint {} must be {} in configured order",
                    keypoint.name, expected.name
                )));
            }
            match keypoint.state {
                crate::KeypointState::Hidden if !self.allow_hidden => {
                    return Err(DomainError::InvalidGeometry(format!(
                        "hidden keypoint {} is not allowed",
                        keypoint.name
                    )));
                }
                crate::KeypointState::Absent if !self.allow_absent || expected.required => {
                    return Err(DomainError::InvalidGeometry(format!(
                        "absent keypoint {} is not allowed",
                        keypoint.name
                    )));
                }
                _ => {}
            }
        }
        skeleton.validate()
    }

    pub fn has_valid_topology(&self) -> bool {
        let names = self
            .keypoints
            .iter()
            .map(|point| point.name.as_str())
            .collect::<std::collections::BTreeSet<_>>();
        !(names.is_empty()
            || names.len() != self.keypoints.len()
            || names.iter().any(|name| name.trim().is_empty())
            || self.edges.iter().any(|edge| {
                edge.from == edge.to
                    || !names.contains(edge.from.as_str())
                    || !names.contains(edge.to.as_str())
            }))
    }
}

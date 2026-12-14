use crate::*;

impl WorkflowItem {
    pub fn from_review_target(target: &ReviewTarget) -> Self {
        match target {
            ReviewTarget::AnnotationVersion { annotation_id, .. } => Self::Object {
                object: WorkflowObject::Annotation {
                    annotation_id: annotation_id.clone(),
                },
            },
            ReviewTarget::MigrationDisposition {
                object_group_id, ..
            } => Self::Object {
                object: WorkflowObject::Migration {
                    object_group_id: object_group_id.clone(),
                },
            },
            _ => Self::Overview,
        }
    }

    pub fn matches_review_target(&self, target: &ReviewTarget) -> bool {
        *self == Self::from_review_target(target)
    }
}

impl ImageState {
    pub fn workflow_correction_in_scope(
        &self,
        item: &WorkflowItem,
        change: &ReviewCorrectionChange,
    ) -> bool {
        match (item, change) {
            (WorkflowItem::Overview, _) => true,
            (
                WorkflowItem::Object {
                    object:
                        WorkflowObject::Annotation {
                            annotation_id: expected,
                        },
                },
                ReviewCorrectionChange::Edit { annotation_id, .. }
                | ReviewCorrectionChange::Remove { annotation_id, .. },
            ) => expected == annotation_id,
            (
                WorkflowItem::Object {
                    object:
                        WorkflowObject::Migration {
                            object_group_id: expected,
                        },
                },
                ReviewCorrectionChange::MigrationObject {
                    object_group_id, ..
                },
            ) => expected == object_group_id,
            (
                WorkflowItem::Object {
                    object: WorkflowObject::Annotation { annotation_id },
                },
                ReviewCorrectionChange::MigrationObject {
                    object_group_id, ..
                },
            ) => {
                let Some(annotation) = self.current_annotation(annotation_id) else {
                    return false;
                };
                let disposition = self
                    .migration_dispositions
                    .get(&annotation.task_id)
                    .and_then(|items| items.get(object_group_id));
                matches!(disposition.map(|d| &d.status),
                    Some(MigrationDispositionStatus::Annotated { skeleton_annotation_id, skeleton_version })
                    if skeleton_annotation_id == annotation_id && *skeleton_version == annotation.version)
            }
            _ => false,
        }
    }

    pub fn workflow_corrected_targets(
        &self,
        task: &TaskId,
        changes: &[ReviewCorrectionChange],
    ) -> Vec<ReviewTarget> {
        changes
            .iter()
            .filter_map(|change| match change {
                ReviewCorrectionChange::Edit { annotation_id, .. } => self
                    .current_annotation(annotation_id)
                    .filter(|a| !a.deleted)
                    .map(|a| ReviewTarget::AnnotationVersion {
                        annotation_id: a.annotation_id.clone(),
                        version: a.version,
                    }),
                ReviewCorrectionChange::MigrationObject {
                    object_group_id, ..
                } => self
                    .migration_dispositions
                    .get(task)
                    .and_then(|items| items.get(object_group_id))
                    .map(|d| ReviewTarget::MigrationDisposition {
                        task_id: task.clone(),
                        object_group_id: object_group_id.clone(),
                        disposition_version: d.disposition_version,
                    }),
                ReviewCorrectionChange::Add { .. } | ReviewCorrectionChange::Remove { .. } => None,
            })
            .collect()
    }

    pub fn workflow_object_draft(
        &self,
        task: &TaskId,
        item: &WorkflowItem,
    ) -> Option<&WorkflowDraft> {
        self.workflow_drafts
            .values()
            .filter(|draft| draft.task_id == *task && draft.item == *item)
            .max_by_key(|draft| draft.sequence)
    }

    pub fn workflow_preparation_needs_refresh(&self, task: &TaskId, digest: Option<&str>) -> bool {
        match self.workflow_preparations.get(task) {
            Some(preparation) => {
                preparation.config_digest.as_deref() != digest
                    && !self.workflow_item_seen(task, &WorkflowItem::Overview)
            }
            None => digest.is_some(),
        }
    }

    pub fn workflow_item_seen(&self, task: &TaskId, item: &WorkflowItem) -> bool {
        self.assignments.iter().any(|assignment| {
            assignment.task_id == *task
                && self.workflow_seen.contains_key(&assignment.assignment_id)
                && self
                    .workflow_assignments
                    .get(&assignment.assignment_id)
                    .is_some_and(|c| c.item == *item)
        })
    }

    pub fn workflow_annotation_confirmed(&self, task: &TaskId, object: &WorkflowObject) -> bool {
        let item = WorkflowItem::Object {
            object: object.clone(),
        };
        let latest = self
            .workflow_confirmations
            .values()
            .filter(|confirmation| {
                confirmation.task_id == *task
                    && confirmation.review.is_none()
                    && self
                        .workflow_assignments
                        .get(&confirmation.assignment_id)
                        .is_some_and(|context| context.item == item)
            })
            .max_by_key(|c| self.workflow_confirmation_sequences.get(&c.assignment_id));
        let Some(confirmation) = latest else {
            return false;
        };
        let sequence = self
            .workflow_confirmation_sequences
            .get(&confirmation.assignment_id)
            .copied()
            .unwrap_or_default();
        if self
            .workflow_object_draft(task, &item)
            .is_some_and(|draft| draft.sequence > sequence)
        {
            return false;
        }
        match &confirmation.annotation {
            Some(confirmed) => self
                .current_annotation(&confirmed.annotation_id)
                .is_some_and(|a| {
                    a.version == confirmed.version
                        || self.workflow_overview_versions.get(&a.annotation_id) == Some(&a.version)
                }),
            None => !self
                .active_annotations()
                .any(|a| a.task_id == *task && self.workflow_object_matches_annotation(&item, a)),
        }
    }

    pub fn workflow_pending_objects(&self, task: &TaskId) -> Vec<WorkflowObject> {
        self.workflow_preparations
            .get(task)
            .into_iter()
            .flat_map(|p| &p.objects)
            .filter(|object| match object {
                WorkflowObject::Migration { object_group_id } => {
                    (!self.workflow_migration_object_complete(task, object_group_id)
                        || self
                            .workflow_object_draft(
                                task,
                                &WorkflowItem::Object {
                                    object: (*object).clone(),
                                },
                            )
                            .is_some_and(|draft| {
                                self.workflow_confirmations
                                    .values()
                                    .filter(|c| {
                                        c.task_id == *task
                                            && self
                                                .workflow_assignments
                                                .get(&c.assignment_id)
                                                .is_some_and(|context| context.item == draft.item)
                                    })
                                    .filter_map(|c| {
                                        self.workflow_confirmation_sequences.get(&c.assignment_id)
                                    })
                                    .max()
                                    .is_none_or(|sequence| *sequence < draft.sequence)
                            }))
                        && !self
                            .skipped_migration_groups(task)
                            .contains(object_group_id)
                }
                _ => !self.workflow_annotation_confirmed(task, object),
            })
            .cloned()
            .collect()
    }

    pub fn workflow_migration_object_complete(&self, task: &TaskId, group: &ObjectGroupId) -> bool {
        !self
            .migration_dependencies
            .get(task)
            .is_some_and(|markers| markers.contains_key(group))
            && self
                .migration_dispositions
                .get(task)
                .and_then(|items| items.get(group))
                .is_some_and(|d| !matches!(d.status, MigrationDispositionStatus::Pending))
    }

    pub fn workflow_object_matches_annotation(
        &self,
        item: &WorkflowItem,
        annotation: &AnnotationVersion,
    ) -> bool {
        match item {
            WorkflowItem::Overview => true,
            WorkflowItem::Object {
                object: WorkflowObject::Annotation { annotation_id },
            } => annotation.annotation_id == *annotation_id,
            WorkflowItem::Object {
                object: WorkflowObject::Migration { object_group_id },
            } => annotation.object_group_id.as_ref() == Some(object_group_id),
            WorkflowItem::Object {
                object: WorkflowObject::Prelabel { suggestion_id },
            } => {
                matches!(&annotation.origin, AnnotationOrigin::Prelabel { prelabel } if prelabel.provenance.suggestion_id == *suggestion_id)
            }
        }
    }

    /// Use only for an existing lease. Saving a proposal makes the reviewer a
    /// contributor for every other assignment, even after resetting the draft.
    pub fn workflow_held_review_allowed(
        &self,
        id: &AssignmentId,
        user: &UserId,
        independent_available: bool,
    ) -> bool {
        self.workflow_assignments.get(id).is_some_and(|captured| {
            self.overview_draft_contributors.get(user) == Some(id)
                || self.workflow_assignment_independent_reviewer(captured, user)
                || (captured.review_exception && !independent_available)
        })
    }

    /// Revisit an independent Overview only within the original submission
    /// round. A later approval in the same visit lineage cannot move its root.
    pub fn workflow_assignment_independent_reviewer(
        &self,
        context: &WorkflowAssignmentContext,
        user: &UserId,
    ) -> bool {
        context.review_target.as_ref().is_some_and(|target| {
            self.workflow_independent_reviewer(&context.item, target, user)
                || self
                    .approved_overview_visit(context, user, target)
                    .is_some_and(|(task, seen)| {
                        self.review_round(task)
                            .is_some_and(|round| seen.sequence > round.event_sequence)
                    })
        })
    }

    /// The original displayed visit attested by an independent approval.
    /// Older writers also used this evidence across submission rounds.
    pub(crate) fn approved_overview_visit(
        &self,
        context: &WorkflowAssignmentContext,
        user: &UserId,
        target: &ReviewTarget,
    ) -> Option<(&TaskId, &WorkflowSeen)> {
        let root = context.source_assignment_id.as_ref()?;
        let source = self.assignments.iter().find(|a| &a.assignment_id == root)?;
        let original = self.workflow_assignments.get(root)?;
        let seen = self.workflow_seen.get(root)?;
        if context.item != WorkflowItem::Overview
            || source.assigned_to != *user
            || source.kind != AssignmentKind::Review
            || original.item != context.item
            || original.source_assignment_id.is_some()
            || original.review_exception
            || original.review_target != context.review_target
            || original.task_fingerprint != context.task_fingerprint
            || original.overview_fingerprint != context.overview_fingerprint
        {
            return None;
        }
        self.workflow_confirmations
            .iter()
            .any(|(id, confirmation)| {
                self.workflow_assignments.get(id).is_some_and(|captured| {
                    (id == root || captured.source_assignment_id.as_ref() == Some(root))
                        && !captured.review_exception
                        && captured.item == context.item
                        && captured.review_target == context.review_target
                        && captured.task_fingerprint == context.task_fingerprint
                        && captured.overview_fingerprint == context.overview_fingerprint
                }) && confirmation.task_id == source.task_id
                    && confirmation.review.as_ref().is_some_and(|review| {
                        review.reviewer_user_id == *user
                            && review.decision == ReviewDecision::Approved
                            && review.target == *target
                    })
            })
            .then_some((&source.task_id, seen))
    }

    /// Reserve distinct noncontributors for all Overviews on this image.
    /// Each known Object excludes only its author, so any two remaining
    /// reviewers can cover all Objects between them. With only one slot,
    /// the same person must be eligible for every Object and leave enough
    /// noncontributors for Overview. No exceptions are assumed.
    pub fn review_capacity(
        &self,
        pending: &[ReviewTarget],
        overviews: usize,
        reviewers: &std::collections::BTreeSet<UserId>,
    ) -> ReviewCapacity {
        let independent = reviewers.difference(&self.workflow_contributors).count();
        let needs_every_independent_reviewer = overviews > 0 && independent <= overviews;
        let can_finish = independent >= overviews
            && (pending.is_empty()
                || match reviewers.len() - overviews {
                    0 => false,
                    1 => reviewers.iter().any(|user| {
                        (!needs_every_independent_reviewer
                            || self.workflow_contributors.contains(user))
                            && pending.iter().all(|target| {
                                self.object_review_author(target)
                                    .is_some_and(|author| author != user)
                            })
                    }),
                    _ => pending
                        .iter()
                        .all(|target| self.object_review_author(target).is_some()),
                });
        ReviewCapacity {
            can_finish,
            needs_every_independent_reviewer,
        }
    }

    pub fn workflow_independent_reviewer(
        &self,
        item: &WorkflowItem,
        target: &ReviewTarget,
        user: &UserId,
    ) -> bool {
        if *item == WorkflowItem::Overview {
            return !self.workflow_contributors.contains(user);
        }
        self.object_review_author(target)
            .is_some_and(|author| author != user)
    }

    fn object_review_author(&self, target: &ReviewTarget) -> Option<&UserId> {
        match target {
            ReviewTarget::AnnotationVersion { annotation_id, .. } => {
                self.current_annotation(annotation_id).map(|a| {
                    // A partial contributor is eligible; confirmation owns final authorship.
                    self.assignments
                        .iter()
                        .rev()
                        .find(|assignment| {
                            self.workflow_confirmations
                                .get(&assignment.assignment_id)
                                .is_some_and(|c| {
                                    c.review.is_none()
                                        && c.annotation.as_ref().is_some_and(|confirmed| {
                                            confirmed.annotation_id == *annotation_id
                                                && confirmed.version == a.version
                                        })
                                })
                        })
                        .map_or(&a.author_user_id, |assignment| &assignment.assigned_to)
                })
            }
            ReviewTarget::MigrationDisposition {
                task_id,
                object_group_id,
                ..
            } => self
                .migration_authors
                .get(task_id)
                .and_then(|items| items.get(object_group_id)),
            _ => None,
        }
    }

    pub fn workflow_pending_reviews(
        &self,
        task: &TaskDefinition,
    ) -> DomainResult<Vec<ReviewTarget>> {
        Ok(self
            .review_object_targets(task)?
            .into_iter()
            .filter(|target| {
                if let Some(pass) = self.pending_cutover_review(&task.task_id)
                    && pass.captured.contains(target)
                {
                    return pass.targets.contains(target);
                }
                !self.workflow_confirmations.values().any(|confirmation| {
                    confirmation.task_id == task.task_id
                        && self
                            .workflow_confirmation_sequences
                            .get(&confirmation.assignment_id)
                            .copied()
                            .unwrap_or_default()
                            > self
                                .workflow_review_barriers
                                .get(&task.task_id)
                                .copied()
                                .unwrap_or_default()
                        && confirmation.reviewed_targets.contains(target)
                        && confirmation
                            .review
                            .as_ref()
                            .is_some_and(|r| !self.superseded_review_ids.contains(&r.review_id))
                }) && !self.reviews.iter().any(|review| {
                    review.target == *target
                        && review.decision == ReviewDecision::Approved
                        && !self.superseded_review_ids.contains(&review.review_id)
                        && self
                            .workflow_review_sequences
                            .get(&review.review_id)
                            .copied()
                            .unwrap_or_default()
                            > self
                                .workflow_review_barriers
                                .get(&task.task_id)
                                .copied()
                                .unwrap_or_default()
                })
            })
            .collect())
    }
}

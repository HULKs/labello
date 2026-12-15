//! Decisions and outstanding items frozen at the maintenance boundary.
use std::collections::{BTreeMap, BTreeSet};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::*;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CorrectionExportDecision {
    pub completion: EventId,
    pub omission: Option<ExportOmissionReason>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewWork {
    pub assignment: AssignmentId,
    pub captured: BTreeSet<ReviewTarget>,
    pub targets: BTreeSet<ReviewTarget>,
    pub replaces: Vec<ReviewId>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MigrationVisits {
    pub assignment: AssignmentId,
    pub unvisited: BTreeMap<ObjectGroupId, u32>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CutoverWork {
    pub missing_objects: BTreeMap<ReviewId, MissingObjectEvidence>,
    pub predictions: BTreeMap<AnnotationId, Box<AcceptedPrelabel>>,
    pub correction_exports: BTreeMap<TaskId, CorrectionExportDecision>,
    pub reviews: BTreeMap<TaskId, ReviewWork>,
    pub migration_passes: BTreeMap<TaskId, MigrationVisits>,
}

impl ImageState {
    fn accepted_predictions(&self) -> BTreeMap<AnnotationId, Box<AcceptedPrelabel>> {
        self.annotations
            .iter()
            .filter_map(|(id, versions)| {
                // Origin is immutable across versions, including deletion.
                match &versions.last()?.origin {
                    AnnotationOrigin::Prelabel { prelabel } => Some((id.clone(), prelabel.clone())),
                    _ => None,
                }
            })
            .collect()
    }

    fn cutover_review_matches(
        &self,
        context: &ReviewAssignmentContext,
        task: &TaskDefinition,
        events: &[EventLogEntry],
    ) -> DomainResult<bool> {
        if context.target_fingerprint == self.review_target_fingerprint(&context.task) {
            return Ok(true);
        }
        // The legacy fingerprint includes unrelated tasks' box exclusions.
        // Prove the original fingerprint at open before comparing just this
        // review and its guide. Revisions still require the full fingerprint.
        if context.decision_revision || &context.task != task {
            return Ok(false);
        }
        let Some(opened) = events.iter().position(|event| matches!(
            &event.payload,
            EventPayload::ReviewAssignmentOpened { context: original, .. } if original.as_ref() == context
        )) else {
            return Ok(false);
        };
        let original = rebuild_state(self.image_id.clone(), &events[..=opened])?;
        Ok(original.cutover_review_fingerprint(task) == self.cutover_review_fingerprint(task))
    }

    pub fn plan_cutover(
        &self,
        tasks: &[TaskDefinition],
        events: &[EventLogEntry],
    ) -> DomainResult<CutoverWork> {
        let mut work = CutoverWork {
            missing_objects: self.missing_object_evidence.clone(),
            ..Default::default()
        };
        work.predictions = self.accepted_predictions();
        for task in tasks {
            if let Some(decision) = self.correction_export_decision(task, events) {
                work.correction_exports
                    .insert(task.task_id.clone(), decision);
            }
        }
        for lease in self.assignments.iter().filter(|a| {
            a.status == AssignmentStatus::Active
                && !self.workflow_assignments.contains_key(&a.assignment_id)
        }) {
            let ambiguous = || DomainError::InvalidWorkflow("ambiguous legacy work mapping".into());
            if lease.kind == AssignmentKind::Review {
                let task = tasks
                    .iter()
                    .find(|t| t.task_id == lease.task_id)
                    .ok_or_else(ambiguous)?;
                let captured = self.review_assignment_contexts.get(&lease.assignment_id);
                let all = self.review_targets(task)?;
                if let Some(c) = captured
                    && (c.targets != all
                        || self.review_round(&task.task_id) != Some(&c.round)
                        || !self.cutover_review_matches(c, task, events)?)
                {
                    return Err(ambiguous());
                }
                let replaces = captured
                    .filter(|c| c.decision_revision)
                    .map(|c| c.superseded_review_ids.clone())
                    .unwrap_or_default();
                let captured: BTreeSet<_> = all.into_iter().collect();
                let decided: BTreeSet<_> = self
                    .effective_reviews_for_task(&task.task_id)
                    .map(|review| &review.target)
                    .collect();
                let targets = captured
                    .iter()
                    .filter(|target| !replaces.is_empty() || !decided.contains(*target))
                    .cloned()
                    .collect();
                if work
                    .reviews
                    .insert(
                        task.task_id.clone(),
                        ReviewWork {
                            assignment: lease.assignment_id.clone(),
                            captured,
                            targets,
                            replaces,
                        },
                    )
                    .is_some()
                {
                    return Err(ambiguous());
                }
            } else if lease.kind == AssignmentKind::Annotation
                && self.migration_target_sets.contains_key(&lease.task_id)
            {
                let set = self
                    .migration_target_sets
                    .get(&lease.task_id)
                    .ok_or_else(ambiguous)?;
                let visits = MigrationVisits {
                    assignment: lease.assignment_id.clone(),
                    unvisited: self.unvisited_migration_targets(set, &lease.assignment_id),
                };
                if work
                    .migration_passes
                    .insert(lease.task_id.clone(), visits)
                    .is_some()
                {
                    return Err(ambiguous());
                }
            }
        }
        Ok(work)
    }
}

impl ImageState {
    pub(crate) fn apply_cutover(
        &mut self,
        work: &CutoverWork,
        event: &EventLogEntry,
    ) -> DomainResult<()> {
        let invalid = || DomainError::InvalidWorkflow("invalid cutover work".into());
        if event.schema_version != POSE_SCHEMA_VERSION
            || event.actor_role != DatasetRole::DataAdmin
            || self.cutover_work.is_some()
        {
            return Err(invalid());
        }
        if work.missing_objects != self.missing_object_evidence {
            return Err(invalid());
        }
        if work.predictions != self.accepted_predictions() {
            return Err(invalid());
        }
        for (task, review) in &work.reviews {
            let lease = self
                .assignments
                .iter_mut()
                .find(|a| {
                    a.assignment_id == review.assignment
                        && a.kind == AssignmentKind::Review
                        && a.status == AssignmentStatus::Active
                        && a.task_id == *task
                })
                .ok_or_else(invalid)?;
            lease.status = AssignmentStatus::Cancelled;
            lease.updated_at = lease.updated_at.max(event.timestamp);
        }
        for (task, visits) in &work.migration_passes {
            let set = self
                .migration_target_sets
                .get(task)
                .cloned()
                .ok_or_else(invalid)?;
            if !self.assignments.iter().any(|a| {
                a.assignment_id == visits.assignment
                    && a.task_id == *task
                    && a.status == AssignmentStatus::Active
                    && a.kind == AssignmentKind::Annotation
            }) {
                return Err(invalid());
            }
            if visits.unvisited.iter().any(|(id, version)| {
                self.migration_dispositions
                    .get(task)
                    .and_then(|records| records.get(id))
                    .is_none_or(|record| record.disposition_version != *version)
            }) {
                return Err(invalid());
            }
            self.adopt_migration_visits(task, &visits.assignment, &visits.unvisited, event);
            let preparation = self.workflow_preparations.entry(task.clone()).or_default();
            let mut targets = set.targets.iter().collect::<Vec<_>>();
            targets.sort_by_key(|target| target.sequence_index);
            for target in targets {
                let object = WorkflowObject::Migration {
                    object_group_id: target.object_group_id.clone(),
                };
                if !preparation.objects.contains(&object) {
                    preparation.objects.push(object);
                }
            }
        }
        self.cutover_work = Some(work.clone());
        Ok(())
    }

    pub fn pending_cutover_review(&self, task: &TaskId) -> Option<&ReviewWork> {
        self.cutover_work
            .as_ref()?
            .reviews
            .get(task)
            .filter(|work| !work.targets.is_empty())
    }

    pub fn review_work_eligible(&self, task: &TaskId) -> bool {
        self.pending_cutover_review(task).is_some()
            || self
                .task_states
                .get(task)
                .is_some_and(|s| s.status == TaskStatus::Submitted)
    }

    pub(crate) fn supersede_cutover_target(&mut self, task: &TaskId, target: &ReviewTarget) {
        let Some(work) = self.cutover_work.as_mut() else {
            return;
        };
        let Some(pass) = work.reviews.get_mut(task) else {
            return;
        };
        // A correction regenerates the migration confirmation. Its hash pins the
        // review decision, but both hashes refer to the same outstanding Overview.
        let captured = if matches!(target, ReviewTarget::MigrationConfirmation { .. }) {
            pass.targets.iter().find(|prior| {
                matches!(prior,
                ReviewTarget::MigrationConfirmation { task_id, .. } if task_id == task)
            })
        } else {
            pass.targets.get(target)
        };
        let Some(captured) = captured.cloned() else {
            return;
        };
        for prior in &self.reviews {
            if prior.target == captured && pass.replaces.contains(&prior.review_id) {
                self.superseded_review_ids.insert(prior.review_id.clone());
            }
        }
        pass.targets.remove(&captured);
        if pass.targets.is_empty() {
            work.reviews.remove(task);
        }
    }
}

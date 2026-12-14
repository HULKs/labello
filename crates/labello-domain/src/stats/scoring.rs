//! Version-one contribution scoring. All amounts are integer hundredths of a point.
use std::collections::{BTreeMap, BTreeSet};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::{
    AnnotationGeometry, AnnotationId, AnnotationVersion, ContributorDay, ContributorStats,
    EventLogEntry, EventPayload, HumanRevisionKind, ImageId, ImageState, ReviewCorrectionChange,
    ReviewDecision, ReviewRecord, ReviewTarget, RevisionSource, TaskId, TaskOutcome, TaskStatus,
    Timestamp, UserId, WorkflowEvent, WorkflowItem, WorkflowVariant,
};

pub const SCORING_VERSION: u32 = 1;
pub const FOCUS_YIELD_RULE: u32 = 2;
pub const FOCUS_PASS_RULE: u32 = 3;
pub const FOCUS_BOOST_PERCENT: u8 = 25;
// A focused Overview with no new label earns the boost on one minimum-value label.
const OVERVIEW_BASE: i64 = 1000;
fn legacy_focus_rule() -> u32 {
    1
}
fn legacy_focus_boost() -> u8 {
    25
}
pub const FOCUS_SECONDS: i64 = 20 * 60;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FocusWindow {
    #[serde(default = "legacy_focus_rule")]
    pub rule_version: u32,
    #[serde(default = "legacy_focus_boost")]
    pub boost_percent: u8,
    pub starts_at: Timestamp,
    pub ends_at: Timestamp,
    pub task_id: Option<TaskId>,
    /// Rules 1 and 2 covered the entire task. Rule 3 pins the winning pass.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pass: Option<WorkflowVariant>,
}

impl FocusWindow {
    pub fn contains(&self, timestamp: Timestamp) -> bool {
        self.starts_at <= timestamp && timestamp < self.ends_at
    }

    fn for_task<'a>(windows: &'a [Self], timestamp: Timestamp, task: &TaskId) -> Option<&'a Self> {
        windows[..windows.partition_point(|window| window.starts_at <= timestamp)]
            .last()
            .filter(|window| window.task_id.as_ref() == Some(task) && window.contains(timestamp))
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ScoreDay {
    pub labels: u64,
    pub labeling: i64,
    pub reviewing: i64,
    pub deductions: i64,
    pub corrections: i64,
}

impl ScoreDay {
    pub fn total(&self) -> i64 {
        self.labeling + self.reviewing + self.corrections - self.deductions
    }

    pub fn add(&mut self, other: &Self) {
        self.labels += other.labels;
        self.labeling += other.labeling;
        self.reviewing += other.reviewing;
        self.deductions += other.deductions;
        self.corrections += other.corrections;
    }
}

/// Percentage applied to the next label; exactly 100 submitted labels unlock 110%.
pub fn daily_multiplier(previous_labels: u64) -> i64 {
    100 + (previous_labels / 100).min(5) as i64 * 10
}

/// Signed for period deltas: a period containing only penalties remains visible.
pub fn displayed_score(hundredths: i64) -> i64 {
    (hundredths.unsigned_abs() as f64).sqrt().floor() as i64 * hundredths.signum()
}

fn base_value(geometry: &AnnotationGeometry) -> Option<i64> {
    let landmarks = match geometry {
        AnnotationGeometry::BoundingBox(_) => 0,
        AnnotationGeometry::Skeleton(skeleton) => skeleton.keypoints.len(),
    };
    geometry
        .kind()
        .score_weight
        .map(|weight| weight.hundredths(landmarks))
}

#[derive(Clone, Debug)]
struct LabelAward {
    timestamp: Timestamp,
    image: ImageId,
    sequence: u64,
    annotation: AnnotationId,
    user: UserId,
    task: TaskId,
    pass: Option<WorkflowVariant>,
    base: i64,
    manual: bool,
}

#[derive(Clone, Debug)]
struct OverviewAward {
    timestamp: Timestamp,
    user: UserId,
    task: TaskId,
}

// Ordinary Overview commits its receipt immediately before the task transition.
// Guided migration commits it immediately after. A history receipt alone is not a submission.
fn overview_submission(
    state: &ImageState,
    events: &[EventLogEntry],
    index: usize,
    task: &TaskId,
) -> bool {
    let submission = &events[index];
    events[..index]
        .last()
        .into_iter()
        .chain(events.get(index + 1))
        .any(|receipt| {
            let EventPayload::Workflow { event } = &receipt.payload else {
                return false;
            };
            let WorkflowEvent::ItemConfirmed { confirmation } = event.as_ref() else {
                return false;
            };
            receipt.timestamp == submission.timestamp
                && receipt.actor_user_id == submission.actor_user_id
                && &confirmation.task_id == task
                && confirmation.review.is_none()
                && confirmation.annotation.is_none()
                && state
                    .workflow_assignments
                    .get(&confirmation.assignment_id)
                    .is_some_and(|context| context.item == WorkflowItem::Overview)
        })
}

#[derive(Debug, Default)]
pub struct ScoringProjection {
    labels: Vec<LabelAward>,
    overviews: Vec<OverviewAward>,
    days: BTreeMap<UserId, BTreeMap<String, ScoreDay>>,
}

impl ScoringProjection {
    /// Combine image-local awards before applying globally ordered daily multipliers.
    pub fn extend(&mut self, other: &Self) {
        self.labels.extend(other.labels.iter().cloned());
        self.overviews.extend(other.overviews.iter().cloned());
        for (user, days) in &other.days {
            for (date, score) in days {
                self.days
                    .entry(user.clone())
                    .or_default()
                    .entry(date.clone())
                    .or_default()
                    .add(score);
            }
        }
    }

    fn day(&mut self, user: &UserId, timestamp: Timestamp) -> &mut ScoreDay {
        self.days
            .entry(user.clone())
            .or_default()
            .entry(timestamp.date_naive().to_string())
            .or_default()
    }

    pub fn record_image(&mut self, state: &ImageState, events: &[EventLogEntry]) {
        let mut current = BTreeMap::<AnnotationId, &AnnotationVersion>::new();
        let mut prelabels = BTreeSet::new();
        let mut credited = BTreeMap::<AnnotationId, (UserId, i64)>::new();
        let mut logical_labels = BTreeSet::new();
        let mut submitted = BTreeSet::new();
        let mut reviews = Vec::<(&ReviewRecord, ReviewTarget, Timestamp, u64)>::new();
        let mut overview_approvals = Vec::new();
        let mut reviewer_corrections = Vec::new();
        let mut dispositions = BTreeMap::new();
        for (index, event) in events.iter().enumerate() {
            match &event.payload {
                EventPayload::MigrationDispositionChanged {
                    task_id,
                    object_group_id,
                    disposition,
                }
                | EventPayload::MigrationDispositionReopened {
                    task_id,
                    object_group_id,
                    disposition,
                } => {
                    if let crate::MigrationDispositionStatus::Annotated {
                        skeleton_annotation_id,
                        skeleton_version,
                    } = &disposition.status
                    {
                        dispositions.insert(
                            (task_id, object_group_id, disposition.disposition_version),
                            ReviewTarget::AnnotationVersion {
                                annotation_id: skeleton_annotation_id.clone(),
                                version: *skeleton_version,
                            },
                        );
                    }
                }
                EventPayload::AnnotationVersionCreated { annotation, .. } => {
                    if matches!(annotation.origin, crate::AnnotationOrigin::Prelabel { .. })
                        || matches!(
                            annotation.revision_source,
                            RevisionSource::PrelabelSuggestion { .. }
                                | RevisionSource::Import { .. }
                                | RevisionSource::MigrationSkeleton { .. }
                        )
                    {
                        prelabels.insert(annotation.annotation_id.clone());
                    }
                    current.insert(annotation.annotation_id.clone(), annotation);
                }
                EventPayload::ImportInitialized { annotations, .. } => {
                    for annotation in annotations {
                        prelabels.insert(annotation.annotation_id.clone());
                        current.insert(annotation.annotation_id.clone(), annotation);
                    }
                }
                EventPayload::AnnotationDeleted { annotation_id, .. } => {
                    current.remove(annotation_id);
                }
                EventPayload::ReviewerCorrectionRecorded {
                    annotation, review, ..
                } => {
                    current.insert(annotation.annotation_id.clone(), annotation);
                    reviews.push((
                        review,
                        review.target.clone(),
                        event.timestamp,
                        event.event_sequence,
                    ));
                    reviewer_corrections.push((
                        annotation.as_ref(),
                        event.timestamp,
                        event.event_sequence,
                    ));
                }
                EventPayload::ReviewRecorded { review } => {
                    reviews.push((
                        review,
                        review.target.clone(),
                        event.timestamp,
                        event.event_sequence,
                    ));
                }
                EventPayload::ReviewCorrectionSubmitted {
                    assignment,
                    submission,
                    review,
                    ..
                } => {
                    // The receipt rejects the whole task, but only edited/removed
                    // labels earned the original author a per-label reward.
                    for change in &submission.changes {
                        let target = match change {
                            ReviewCorrectionChange::Edit {
                                annotation_id,
                                expected_version,
                                ..
                            }
                            | ReviewCorrectionChange::Remove {
                                annotation_id,
                                expected_version,
                            } => ReviewTarget::AnnotationVersion {
                                annotation_id: annotation_id.clone(),
                                version: *expected_version,
                            },
                            ReviewCorrectionChange::MigrationObject {
                                object_group_id,
                                expected_disposition_version,
                                ..
                            } => ReviewTarget::MigrationDisposition {
                                task_id: assignment.task_id.clone(),
                                object_group_id: object_group_id.clone(),
                                disposition_version: *expected_disposition_version,
                            },
                            ReviewCorrectionChange::Add { .. } => continue,
                        };
                        reviews.push((review, target, event.timestamp, event.event_sequence));
                    }
                }
                EventPayload::ReviewRevisionCommitted { replacement, .. } => {
                    reviews.extend(replacement.reviews.iter().map(|review| {
                        (
                            review,
                            review.target.clone(),
                            event.timestamp,
                            event.event_sequence,
                        )
                    }));
                }
                EventPayload::Workflow { event: workflow } => {
                    if let crate::WorkflowEvent::ItemConfirmed { confirmation } = workflow.as_ref()
                    {
                        if let Some(review) = &confirmation.review
                            && review.decision == ReviewDecision::Approved
                            && state
                                .workflow_assignments
                                .get(&confirmation.assignment_id)
                                .is_some_and(|c| c.item == crate::WorkflowItem::Overview)
                        {
                            // Overview verifies corrections without another focused pass.
                            // These approvals unlock correction credit, not another object-review reward.
                            overview_approvals.extend(
                                current
                                    .values()
                                    .filter(|a| {
                                        a.task_id == confirmation.task_id
                                            && matches!(
                                                a.revision_source,
                                                RevisionSource::ReviewerCorrection { .. }
                                            )
                                    })
                                    .map(|a| {
                                        (
                                            review,
                                            ReviewTarget::AnnotationVersion {
                                                annotation_id: a.annotation_id.clone(),
                                                version: a.version,
                                            },
                                            event.timestamp,
                                            event.event_sequence,
                                        )
                                    }),
                            );
                        }
                        if confirmation.review.is_none()
                            && let Some(final_geometry) = &confirmation.annotation
                            && let Some(annotation) = current.get(&final_geometry.annotation_id)
                            && (matches!(
                                annotation.revision_source,
                                RevisionSource::Human {
                                    action: HumanRevisionKind::Authored | HumanRevisionKind::Edited
                                } | RevisionSource::PrelabelSuggestion { .. }
                            ) || (matches!(
                                annotation.origin,
                                crate::AnnotationOrigin::Prelabel { .. }
                            ) && matches!(
                                annotation.revision_source,
                                RevisionSource::Human {
                                    action: HumanRevisionKind::AcceptedUnchanged
                                }
                            )))
                        {
                            let logical = (
                                annotation.task_id.clone(),
                                annotation.object_group_id.as_ref().map_or_else(
                                    || format!("annotation:{}", annotation.annotation_id),
                                    |group| format!("group:{group}"),
                                ),
                            );
                            if !credited.contains_key(&annotation.annotation_id)
                                && let Some(base) = base_value(&annotation.geometry)
                                && logical_labels.insert(logical)
                            {
                                credited.insert(
                                    annotation.annotation_id.clone(),
                                    (event.actor_user_id.clone(), base),
                                );
                                self.labels.push(LabelAward {
                                    timestamp: event.timestamp,
                                    image: event.image_id.clone(),
                                    sequence: event.event_sequence,
                                    annotation: annotation.annotation_id.clone(),
                                    user: event.actor_user_id.clone(),
                                    task: annotation.task_id.clone(),
                                    pass: state
                                        .workflow_assignments
                                        .get(&confirmation.assignment_id)
                                        .map(|context| context.item.variant()),
                                    base,
                                    manual: !prelabels.contains(&annotation.annotation_id),
                                });
                            }
                        }
                    }
                }
                EventPayload::TaskStateChanged { task_state }
                    if task_state.completed_by.is_some()
                        && (task_state.status == TaskStatus::Submitted
                            || (task_state.status == TaskStatus::Completed
                                && task_state.outcome
                                    == Some(TaskOutcome::AnnotationCompleted))) =>
                {
                    // A worker cannot collect the empty-Overview bonus, then reopen
                    // the image and collect another focus bonus for deferred labels.
                    let first_overview = submitted.insert(&task_state.task_id)
                        && task_state.completed_by.as_ref() == Some(&event.actor_user_id)
                        && overview_submission(state, events, index, &task_state.task_id);
                    let prior_labels = self.labels.len();
                    for annotation in current.values().filter(|annotation| {
                        annotation.task_id == task_state.task_id
                            && !annotation.deleted
                            && matches!(
                                annotation.revision_source,
                                RevisionSource::Human {
                                    action: HumanRevisionKind::Authored | HumanRevisionKind::Edited
                                } | RevisionSource::PrelabelSuggestion { .. }
                            )
                    }) {
                        let logical = (
                            annotation.task_id.clone(),
                            annotation.object_group_id.as_ref().map_or_else(
                                || format!("annotation:{}", annotation.annotation_id),
                                |group| format!("group:{group}"),
                            ),
                        );
                        if credited.contains_key(&annotation.annotation_id)
                            || !logical_labels.insert(logical)
                        {
                            continue;
                        }
                        let Some(base) = base_value(&annotation.geometry) else {
                            continue;
                        };
                        credited.insert(
                            annotation.annotation_id.clone(),
                            (annotation.author_user_id.clone(), base),
                        );
                        self.labels.push(LabelAward {
                            timestamp: event.timestamp,
                            image: event.image_id.clone(),
                            sequence: event.event_sequence,
                            annotation: annotation.annotation_id.clone(),
                            user: annotation.author_user_id.clone(),
                            task: annotation.task_id.clone(),
                            pass: first_overview.then_some(WorkflowVariant::Overview),
                            base,
                            manual: !prelabels.contains(&annotation.annotation_id),
                        });
                    }
                    if first_overview && self.labels.len() == prior_labels {
                        self.overviews.push(OverviewAward {
                            timestamp: event.timestamp,
                            user: event.actor_user_id.clone(),
                            task: task_state.task_id.clone(),
                        });
                    }
                }
                _ => {}
            }
        }

        let label_target = |target: &ReviewTarget| match target {
            ReviewTarget::MigrationDisposition {
                task_id,
                object_group_id,
                disposition_version,
            } => dispositions
                .get(&(task_id, object_group_id, *disposition_version))
                .unwrap_or(target)
                .clone(),
            _ => target.clone(),
        };
        for (_, target, _, _) in &mut reviews {
            *target = label_target(target);
        }
        let annotation_at = |id: &AnnotationId, version: u32| {
            state.annotations.get(id).and_then(|versions| {
                versions
                    .iter()
                    .find(|annotation| annotation.version == version)
            })
        };
        let mut reviewed = BTreeSet::new();
        let mut rejected = BTreeMap::new();
        let mut rejected_versions = BTreeSet::new();
        for (review, target, timestamp, sequence) in &reviews {
            let ReviewTarget::AnnotationVersion {
                annotation_id,
                version,
            } = target
            else {
                continue;
            };
            let Some(annotation) = annotation_at(annotation_id, *version) else {
                continue;
            };
            let Some(weight) = base_value(&annotation.geometry) else {
                continue;
            };
            // Decision revisions still represent one piece of review work per person/object.
            if reviewed.insert((review.reviewer_user_id.clone(), annotation_id.clone())) {
                self.day(&review.reviewer_user_id, *timestamp).reviewing += weight * 30 / 100;
            }
            if review.decision == ReviewDecision::Rejected
                && !state.superseded_review_ids.contains(&review.review_id)
            {
                rejected_versions.insert((annotation_id.clone(), *version));
                if rejected.contains_key(annotation_id) {
                    continue;
                }
                let base = credited
                    .get(annotation_id)
                    .map_or(weight, |(_, base)| *base);
                if let Some((author, _)) = credited.get(annotation_id) {
                    self.day(author, *timestamp).deductions += base * 50 / 100;
                }
                rejected.insert(annotation_id.clone(), (annotation, *sequence, base));
            }
        }
        let mut corrected = BTreeSet::new();
        let mut approvals = BTreeMap::<(AnnotationId, u32), BTreeSet<UserId>>::new();
        let mut required_approvals = BTreeMap::<(AnnotationId, u32), usize>::new();
        for context in state.review_assignment_contexts.values() {
            for target in &context.targets {
                let target = label_target(target);
                if let ReviewTarget::AnnotationVersion {
                    annotation_id,
                    version,
                } = &target
                {
                    let required = required_approvals
                        .entry((annotation_id.clone(), *version))
                        .or_insert(1);
                    *required = (*required).max(
                        context
                            .task
                            .review
                            .legacy
                            .as_ref()
                            .map_or(1, |legacy| legacy.required_reviews.max(1) as usize),
                    );
                }
            }
        }
        for (review, target, timestamp, sequence) in reviews.iter().chain(&overview_approvals) {
            let ReviewTarget::AnnotationVersion {
                annotation_id,
                version,
            } = target
            else {
                continue;
            };
            let Some((rejection, rejection_sequence, base)) = rejected.get(annotation_id) else {
                continue;
            };
            let Some(annotation) = annotation_at(annotation_id, *version) else {
                continue;
            };
            let key = (annotation_id.clone(), *version);
            if review.decision == ReviewDecision::Approved
                && !state.superseded_review_ids.contains(&review.review_id)
            {
                approvals
                    .entry(key.clone())
                    .or_default()
                    .insert(review.reviewer_user_id.clone());
            }
            if review.decision != ReviewDecision::Approved
                || state.superseded_review_ids.contains(&review.review_id)
                || sequence <= rejection_sequence
                || annotation.version <= rejection.version
                || annotation.geometry == rejection.geometry
                || !matches!(
                    annotation.revision_source,
                    RevisionSource::Human { .. } | RevisionSource::ReviewerCorrection { .. }
                )
                || rejected_versions.contains(&key)
                || approvals.get(&key).map_or(0, BTreeSet::len)
                    < required_approvals.get(&key).copied().unwrap_or(1)
                || !corrected.insert(annotation_id.clone())
            {
                continue;
            }
            self.day(&annotation.author_user_id, *timestamp).corrections += base * 20 / 100;
        }
        // Historical correction events accepted their replacement atomically.
        // Current correction submissions instead require a fresh approval above.
        for (annotation, timestamp, sequence) in reviewer_corrections {
            if let Some((rejection, rejection_sequence, base)) =
                rejected.get(&annotation.annotation_id)
                && sequence >= *rejection_sequence
                && annotation.version > rejection.version
                && annotation.geometry != rejection.geometry
                && corrected.insert(annotation.annotation_id.clone())
            {
                self.day(&annotation.author_user_id, timestamp).corrections += base * 20 / 100;
            }
        }
    }

    pub fn finish(
        mut self,
        contributors: &mut BTreeMap<UserId, ContributorStats>,
        focus: &[FocusWindow],
    ) {
        self.labels.sort_by(|a, b| {
            (a.timestamp, &a.image, a.sequence, &a.annotation).cmp(&(
                b.timestamp,
                &b.image,
                b.sequence,
                &b.annotation,
            ))
        });
        for label in std::mem::take(&mut self.labels) {
            let focus_bonus = FocusWindow::for_task(focus, label.timestamp, &label.task)
                .filter(|window| match window.rule_version {
                    1 | FOCUS_YIELD_RULE => true,
                    FOCUS_PASS_RULE => window.pass.is_some() && window.pass == label.pass,
                    _ => false,
                })
                .map_or(0, |window| i64::from(window.boost_percent));
            let day = self.day(&label.user, label.timestamp);
            let bonus = 100 + if label.manual { 10 } else { 0 } + focus_bonus;
            day.labeling += label.base * bonus * daily_multiplier(day.labels) / 10_000;
            day.labels += 1;
        }
        for overview in std::mem::take(&mut self.overviews) {
            if let Some(window) = FocusWindow::for_task(focus, overview.timestamp, &overview.task)
                && window.rule_version == FOCUS_PASS_RULE
                && window.pass == Some(WorkflowVariant::Overview)
            {
                self.day(&overview.user, overview.timestamp).labeling +=
                    OVERVIEW_BASE * i64::from(window.boost_percent) / 100;
            }
        }
        for (user, days) in self.days {
            let contributor =
                contributors
                    .entry(user.clone())
                    .or_insert_with(|| ContributorStats {
                        display_name: user.to_string(),
                        ..Default::default()
                    });
            for (date, score) in days {
                if let Some(day) = contributor.history.iter_mut().find(|day| day.day == date) {
                    day.score = score;
                } else {
                    contributor.history.push(ContributorDay {
                        day: date,
                        score,
                        ..Default::default()
                    });
                }
            }
            contributor.history.sort_by(|a, b| a.day.cmp(&b.day));
        }
    }
}

#[cfg(test)]
mod tests;

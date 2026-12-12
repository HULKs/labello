//! Aggregate-only diagnostics from the same replay and image deltas as progress.
use super::*;
use labello_contract::queue_diagnostics::{QueueDiagnostics, QueueDiagnosticsSample};

impl DatasetRepository {
    pub fn queue_diagnostics(&self) -> QueueDiagnostics {
        let mut cache = self.progress.lock();
        if cache.retry_after.is_some_and(|when| Instant::now() < when) {
            return QueueDiagnostics::Unavailable {
                previous: cache.last_diagnostics.clone(),
            };
        }
        if !cache.building
            && let Some(model) = &cache.model
            && model.counts.revision.0 == cache.revision
        {
            let sample = model
                .diagnostics
                .sample(model, now(), self.queue_activity());
            cache.last_diagnostics = Some(sample.clone());
            return QueueDiagnostics::Ready { sample };
        }
        self.start_progress_refresh(&mut cache);
        QueueDiagnostics::Building {
            previous: cache.last_diagnostics.clone(),
        }
    }
}

impl Model {
    pub(super) fn refresh_diagnostics_policy(&mut self, next: Projection, pending: &mut Pending) {
        let current = &mut self.diagnostics;
        let visibility_changed = current.visibility != next.visibility;
        if visibility_changed || current.reviewers != next.reviewers {
            current.reviewers = next.reviewers;
            current.visibility = next.visibility;
            pending
                .images
                .extend(self.rows.iter().filter_map(|(id, row)| {
                    let pairs = row.as_ref()?;
                    (pairs.contains(&Pair::Review)
                        || visibility_changed && pairs.contains(&Pair::Label))
                    .then(|| id.clone())
                }));
        }
    }
}

#[derive(Debug, Default, PartialEq)]
struct ImageFacts {
    blocked: bool,
    unassessed: bool,
    completion: Option<(i64, u32)>,
    review_since: Option<Timestamp>,
    overview_since: Option<Timestamp>,
}

#[derive(Debug, Default)]
pub(super) struct Projection {
    reviewers: BTreeSet<UserId>,
    visibility: BoundingBoxVisibility,
    images: BTreeMap<ImageId, ImageFacts>,
    blocked: u32,
    unassessed: u32,
    timed: u32,
    elapsed: u64,
    completed_by_day: BTreeMap<i64, u32>,
    reviews: BTreeMap<Timestamp, u32>,
    overviews: BTreeMap<Timestamp, u32>,
    displays: Displays,
}

impl Projection {
    pub(super) fn new(config: &DatasetMetadata) -> Self {
        Self {
            reviewers: config
                .role_assignments
                .iter()
                .filter(|a| a.dataset_id == config.dataset_id && a.has_role(&DatasetRole::Reviewer))
                .map(|a| a.user_id.clone())
                .collect(),
            visibility: config.bounding_box_visibility,
            ..Default::default()
        }
    }

    pub(super) fn observe(
        &mut self,
        workflows: &[Workflow],
        pairs: &[Pair],
        state: &mut ImageState,
        events: &[EventLogEntry],
    ) {
        if events.is_empty() || pairs.contains(&Pair::Excluded) {
            return;
        }
        // Progress uses historical evidence. Queue targets use today's visibility rules.
        state.bounding_box_visibility = Some(self.visibility);
        let mut facts = ImageFacts::default();
        let first = self.displays.observe(state, workflows);
        let remaining = pairs.iter().filter(|p| **p != Pair::Complete).count();
        if remaining == 0 {
            facts.completion = first.and_then(|start| timed_completion(state, workflows, start));
        }
        for (workflow, pair) in workflows.iter().zip(pairs) {
            let task = &workflow.task;
            let id = &task.task_id;
            let review = *pair == Pair::Review;
            if review {
                let submitted = state.task_states[id].updated_at;
                earliest(&mut facts.review_since, submitted);
                let Ok(pending) = state.workflow_pending_reviews(task) else {
                    facts.unassessed = remaining == 1;
                    continue;
                };
                if remaining > 1 && !pending.is_empty() {
                    continue;
                }
                let Ok(targets) = state.review_targets(task) else {
                    facts.unassessed = remaining == 1;
                    continue;
                };
                if remaining == 1 {
                    let overview = targets.last().expect("review targets end with Overview");
                    facts.blocked = !independent_path(state, overview, &pending, &self.reviewers);
                }
                if !pending.is_empty() {
                    continue;
                }
                if targets.len() == 1 {
                    earliest(&mut facts.overview_since, submitted);
                    continue;
                }
            } else if *pair != Pair::Label
                || !state.assignment_eligible(id)
                || !state
                    .workflow_preparations
                    .get(id)
                    .is_some_and(|p| !p.objects.is_empty())
                || !state.workflow_pending_objects(id).is_empty()
            {
                continue;
            }
            // Only date an Overview when the end of Objects was actually recorded.
            if let Some(at) = last_object_confirmation(state, events, id, review) {
                let since = if review {
                    at.max(state.task_states[id].updated_at)
                } else {
                    at
                };
                earliest(&mut facts.overview_since, since);
            }
        }
        if facts != ImageFacts::default() {
            self.account(&facts, true);
            self.images.insert(state.image_id.clone(), facts);
        }
    }

    pub(super) fn remove(&mut self, id: &ImageId) {
        if let Some(old) = self.images.remove(id) {
            self.account(&old, false);
        }
    }

    fn account(&mut self, facts: &ImageFacts, add: bool) {
        let count = |n: &mut u32| if add { *n += 1 } else { *n -= 1 };
        if facts.blocked {
            count(&mut self.blocked);
        }
        if facts.unassessed {
            count(&mut self.unassessed);
        }
        if let Some((day, elapsed)) = facts.completion {
            count(&mut self.timed);
            if add {
                self.elapsed += u64::from(elapsed);
            } else {
                self.elapsed -= u64::from(elapsed);
            }
            adjust(&mut self.completed_by_day, day, add);
        }
        if let Some(at) = facts.review_since {
            adjust(&mut self.reviews, at, add);
        }
        if let Some(at) = facts.overview_since {
            adjust(&mut self.overviews, at, add);
        }
    }

    fn sample(
        &self,
        model: &Model,
        at: Timestamp,
        activity: crate::repository::QueueActivity,
    ) -> QueueDiagnosticsSample {
        let counts = &model.counts;
        let age = |times: &BTreeMap<Timestamp, u32>| {
            let (start, _) = times.first_key_value()?;
            if *start > at {
                return None;
            }
            (at - *start).num_seconds().try_into().ok()
        };
        QueueDiagnosticsSample {
            sampled_at: at.to_rfc3339(),
            configured_reviewers: self.reviewers.len() as u32,
            approval_workflows: model
                .workflows
                .iter()
                .filter(|w| w.task.review.workflow == ReviewWorkflow::Approval)
                .count() as u32,
            enabled_workflows: counts.enabled_workflows,
            indexed_images: counts.indexed_images,
            complete_images: counts.complete_images,
            review_only_images: counts.next_action_breakdown.review_only,
            one_workflow_remaining: counts
                .remaining_histogram
                .get(1)
                .copied()
                .unwrap_or_default(),
            repair_images: counts.next_action_breakdown.needs_repair,
            outside_full_coverage: counts.outside_full_coverage,
            unknown_images: counts.unknown_images,
            last_review_images: counts.last_blockers.values().map(|b| b.needs_review).sum(),
            no_independent_reviewer_images: self.blocked,
            unassessed_review_images: self.unassessed,
            timed_completions: self.timed,
            mean_completion_seconds: self
                .elapsed
                .checked_div(u64::from(self.timed))
                .map(|n| n as u32),
            completed_today_utc: self
                .completed_by_day
                .get(&utc_day(at))
                .copied()
                .unwrap_or_default(),
            oldest_review_seconds: age(&self.reviews),
            oldest_overview_seconds: age(&self.overviews),
            observed_displays: self.displays.recent.len() as u32,
            observed_switches: self.displays.switches,
            observed_active_millis: self.displays.active_millis,
            suggestions_followed: activity.followed,
            suggestions_declined: activity.stayed,
            displaced_reservations: activity.displaced,
        }
    }
}

fn earliest(current: &mut Option<Timestamp>, at: Timestamp) {
    *current = Some(current.map_or(at, |old| old.min(at)));
}

fn adjust<K: Ord + Copy>(counts: &mut BTreeMap<K, u32>, key: K, add: bool) {
    if add {
        *counts.entry(key).or_default() += 1;
    } else {
        let value = counts.get_mut(&key).expect("recorded contribution");
        *value -= 1;
        if *value == 0 {
            counts.remove(&key);
        }
    }
}

fn utc_day(at: Timestamp) -> i64 {
    at.timestamp().div_euclid(86_400)
}

fn timed_completion(
    state: &ImageState,
    workflows: &[Workflow],
    start: Timestamp,
) -> Option<(i64, u32)> {
    let mut end = None;
    for workflow in workflows {
        let completed = state
            .task_states
            .get(&workflow.task.task_id)?
            .completed_at?;
        end = Some(end.map_or(completed, |old: Timestamp| old.max(completed)));
    }
    let end = end.filter(|end| *end >= start)?;
    Some((utc_day(end), (end - start).num_seconds().try_into().ok()?))
}

fn last_object_confirmation(
    state: &ImageState,
    events: &[EventLogEntry],
    task: &TaskId,
    review: bool,
) -> Option<Timestamp> {
    let sequence = state
        .workflow_confirmations
        .iter()
        .filter_map(|(id, confirmation)| {
            (confirmation.task_id == *task
                && confirmation.review.is_some() == review
                && state.workflow_assignments.get(id)?.item.variant() == WorkflowVariant::Objects)
                .then(|| state.workflow_confirmation_sequences.get(id))
                .flatten()
        })
        .max()?;
    events
        .iter()
        .rev()
        .find(|e| e.event_sequence == *sequence)
        .map(|e| e.timestamp)
}

/// Every still-pending object can be handled by any independent reviewer, but
/// a reviewer who handles even one becomes a contributor to this entire image.
/// A sole eligible reviewer for any object therefore cannot be held for Overview.
fn independent_path(
    state: &ImageState,
    overview: &ReviewTarget,
    pending: &[ReviewTarget],
    reviewers: &BTreeSet<UserId>,
) -> bool {
    let Some(required) = state.required_object_reviewers(pending, reviewers.iter()) else {
        return false;
    };
    reviewers.iter().any(|user| {
        !required.contains(user)
            && state.workflow_independent_reviewer(&WorkflowItem::Overview, overview, user)
    })
}

// Keep a bounded, chronological suffix across images. A repeated replay of the
// same append-only history replaces identical keys and cannot count a visit twice.
const DISPLAY_LIMIT: usize = 4096;
const MAX_ACTIVE_GAP_MS: i64 = 5 * 60 * 1000;
type DisplayKey = (Timestamp, ImageId, u64);
#[derive(Debug, Default)]
struct Displays {
    recent: BTreeMap<DisplayKey, (UserId, bool, TaskId)>,
    discarded_through: Option<DisplayKey>,
    switches: u32,
    active_millis: u32,
}

impl Displays {
    fn observe(&mut self, state: &ImageState, workflows: &[Workflow]) -> Option<Timestamp> {
        let mut first = None;
        for assignment in &state.assignments {
            let Some(seen) = state.workflow_seen.get(&assignment.assignment_id) else {
                continue;
            };
            if !workflows
                .iter()
                .any(|w| w.task.task_id == assignment.task_id)
            {
                continue;
            }
            earliest(&mut first, seen.timestamp);
            let key = (seen.timestamp, state.image_id.clone(), seen.sequence);
            if self
                .discarded_through
                .as_ref()
                .is_some_and(|floor| key <= *floor)
            {
                continue;
            }
            self.recent.insert(
                key,
                (
                    assignment.assigned_to.clone(),
                    assignment.kind == AssignmentKind::Review,
                    assignment.task_id.clone(),
                ),
            );
            if self.recent.len() > DISPLAY_LIMIT {
                self.discarded_through = self.recent.pop_first().map(|(key, _)| key);
            }
        }
        first
    }

    fn update(&mut self, rows: &BTreeMap<ImageId, Option<Box<[Pair]>>>) {
        self.recent.retain(|(_, image, _), _| {
            rows.get(image).is_some_and(|row| {
                row.as_ref()
                    .is_some_and(|pairs| !pairs.contains(&Pair::Excluded))
            })
        });
        let mut previous = BTreeMap::new();
        self.active_millis = 0;
        self.switches = 0;
        for ((time, _, _), (user, review, task)) in &self.recent {
            if let Some((then, prior_task)) = previous.insert((user, review), (*time, task)) {
                let elapsed = (*time - then).num_milliseconds();
                if (1..=MAX_ACTIVE_GAP_MS).contains(&elapsed) {
                    self.active_millis += elapsed as u32;
                    self.switches += u32::from(task != prior_task);
                }
            }
        }
    }
}

impl Model {
    pub(super) fn update_switches(&mut self) {
        self.diagnostics.displays.update(&self.rows);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queue_diagnostics_time_only_adjacent_displays_in_the_same_account_and_role() {
        let start = now();
        let image = ImageId::from("first");
        let other = ImageId::from("second");
        let mut rows = BTreeMap::new();
        for id in [&image, &other] {
            rows.insert(id.clone(), Some(vec![Pair::Label].into_boxed_slice()));
        }
        let mut displays = Displays::default();
        for (seconds, id, user, review, task) in [
            (0, &image, "a", false, "boxes"),
            (30, &other, "b", false, "pose"),
            (45, &other, "a", true, "pose"),
            (60, &other, "a", false, "pose"),
            (360, &other, "a", false, "pose"),
            (661, &image, "a", false, "boxes"),
        ] {
            displays.recent.insert(
                (start + Duration::from_secs(seconds), id.clone(), 1),
                (user.into(), review, task.into()),
            );
        }
        displays.update(&rows);
        assert_eq!((displays.switches, displays.active_millis), (1, 360_000));
        rows.insert(other, None);
        displays.update(&rows);
        assert_eq!((displays.switches, displays.active_millis), (0, 0));
        assert_eq!(displays.recent.len(), 2);
    }

    #[test]
    fn queue_diagnostics_keep_overview_free_for_all_pending_objects() {
        let mut state = ImageState::new("image".into());
        let task = TaskId::from("task");
        let overview = ReviewTarget::Task {
            task_id: task.clone(),
        };
        let reviewers = BTreeSet::from([UserId::from("a"), UserId::from("b")]);
        let mut pending = Vec::new();
        for author in ["a", "b"] {
            let group = ObjectGroupId::from(author);
            state
                .migration_authors
                .entry(task.clone())
                .or_default()
                .insert(group.clone(), author.into());
            pending.push(ReviewTarget::MigrationDisposition {
                task_id: task.clone(),
                object_group_id: group,
                disposition_version: 1,
            });
        }
        assert!(!independent_path(&state, &overview, &pending, &reviewers));
        state.workflow_contributors.insert("a".into());
        assert!(!independent_path(
            &state,
            &overview,
            &pending[..1],
            &reviewers
        ));
        assert!(independent_path(
            &state,
            &overview,
            &pending[1..],
            &reviewers
        ));
        assert!(independent_path(&state, &overview, &[], &reviewers));
    }
}

//! Advisory only. Claims still run the exact per-item transaction under admission.
use super::*;
use labello_domain::{ClaimRank, Timestamp, WorkflowPreparationStatus, workflow_prelabel_digest};
use std::collections::BTreeSet;

const TEAM_IMAGES: usize = 32;
const AGE_INTERVAL: u64 = 32;

/// One comparable key across all roles and passes. A second workflow on a leased
/// image is useful, but a lease is never evidence that the first workflow is done.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct TeamKey {
    outside: bool,
    blocked: bool,
    remaining: usize,
    missing_review_capacity: bool,
    effort: usize,
    unclaimed: bool,
    waiting_since: i64,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct ImageWork {
    key: TeamKey,
    only_overview_reviewer: bool,
}

#[derive(Debug)]
pub(in crate::assignment) struct CachedWork {
    config: blake3::Hash,
    facts: Option<(TeamKey, Option<UserId>)>,
}

pub(super) struct Schedule<'a> {
    metadata: &'a DatasetMetadata,
    config: blake3::Hash,
    tasks: Vec<(&'a TaskDefinition, Option<String>)>,
    reviewers: Vec<&'a UserId>,
    leading: BTreeSet<(TeamKey, ImageId)>,
    at: Timestamp,
    user: Option<&'a UserId>,
    oldest_first: bool,
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(super) struct Priority {
    outside: bool,
    aging: Option<i64>,
    cannot_finish_now: bool,
    blocked: bool,
    consumes_last_reviewer: bool,
    trailing: bool,
    team: TeamKey,
    pub item: ClaimRank,
}

impl Priority {
    pub fn yield_rank(self) -> ClaimRank {
        let mut rank = self.item;
        // Don't advertise repair work as a route to complete images. Preserve
        // ordinary queue access, including fallback when no independent work exists.
        if self.blocked {
            rank.outside_full_coverage = true;
        } else if self.consumes_last_reviewer || (self.trailing && self.cannot_finish_now) {
            rank.remaining_items = rank.remaining_items.saturating_mul(2);
        }
        rank
    }
}

impl<'a> Schedule<'a> {
    #[cfg(test)]
    pub fn leading_count(&self) -> usize {
        self.leading.len()
    }

    pub fn new(
        metadata: &'a DatasetMetadata,
        user: Option<&'a UserId>,
        at: Timestamp,
        oldest_first: bool,
    ) -> Self {
        // Config updates need not change image event sequences. Exclude the
        // image index, which is large and does not change any per-image facts.
        let config = blake3::hash(
            &serde_json::to_vec(&(
                &metadata.tasks,
                &metadata.role_assignments,
                &metadata.prelabel_configs,
                metadata.bounding_box_visibility,
                metadata.created_at,
                &metadata.pose_templates,
            ))
            .expect("serializable scheduling inputs"),
        );
        Self {
            metadata,
            config,
            tasks: metadata
                .tasks
                .iter()
                .filter(|t| t.enabled)
                .map(|task| (task, workflow_prelabel_digest(metadata, task)))
                .collect(),
            reviewers: metadata
                .role_assignments
                .iter()
                .filter(|a| {
                    a.dataset_id == metadata.dataset_id && a.has_role(&DatasetRole::Reviewer)
                })
                .map(|a| &a.user_id)
                .collect(),
            leading: BTreeSet::new(),
            at,
            user,
            oldest_first,
        }
    }

    /// Build once per image during the existing projection scan, before filtering
    /// on the caller's queue. In particular, different passes see the same cohort.
    pub async fn observe(
        &mut self,
        repo: &DatasetRepository,
        state: &ImageState,
    ) -> StorageResult<Option<ImageWork>> {
        // Reuse only live, event-matched facts. Re-evaluate lease time and
        // identity on every scan and bypass this cache for historical scoring.
        let projection = self.user.and_then(|_| {
            repo.polling_images
                .lock()
                .get(&state.image_id)
                .filter(|p| p.state.current_sequence == state.current_sequence)
                .cloned()
        });
        let cached = projection.as_ref().and_then(|p| {
            p.schedule
                .lock()
                .as_ref()
                .filter(|entry| entry.config == self.config)
                .map(|entry| entry.facts.clone())
        });
        let facts = if let Some(facts) = cached {
            facts
        } else {
            let facts = self.facts(repo, state).await?;
            if let Some(projection) = projection {
                *projection.schedule.lock() = Some(CachedWork {
                    config: self.config,
                    facts: facts.clone(),
                });
            }
            facts
        };
        let Some((mut key, sole)) = facts else {
            return Ok(None);
        };
        key.unclaimed = !state
            .assignments
            .iter()
            .any(|a| a.status == AssignmentStatus::Active && !assignment_is_expired(a, self.at));
        if !key.outside && !key.blocked {
            self.leading.insert((key, state.image_id.clone()));
            if self.leading.len() > TEAM_IMAGES {
                self.leading.pop_last();
            }
        }
        Ok(Some(ImageWork {
            key,
            only_overview_reviewer: sole.is_some() && sole.as_ref() == self.user,
        }))
    }

    async fn facts(
        &self,
        repo: &DatasetRepository,
        state: &ImageState,
    ) -> StorageResult<Option<(TeamKey, Option<UserId>)>> {
        let mut actionable = 0;
        let mut effort = 0;
        let mut blocked = false;
        let mut overviews = 0;
        let mut needs_object_review = false;
        let mut missing_object_reviewer = false;
        let mut required = BTreeSet::new();
        let mut waiting = Timestamp::MAX_UTC;
        for (task, digest) in &self.tasks {
            let id = &task.task_id;
            let approval = task.review.workflow == ReviewWorkflow::Approval;
            if state.assignment_eligible(id) {
                blocked |= state.workflow_preparation_needs_refresh(id, digest.as_deref())
                    || state
                        .workflow_preparations
                        .get(id)
                        .is_some_and(|p| p.status != WorkflowPreparationStatus::Ready)
                    || (task.manual_box_guide_migration.is_some()
                        && !state.migration_target_sets.contains_key(id));
                let pending = annotation_objects(state, task);
                // Current objects are the best available estimate of downstream reviews.
                effort += (1 + pending) * (1 + usize::from(approval));
                needs_object_review |= approval && pending > 0;
            } else if approval && state.review_work_eligible(id) {
                // A malformed peer must not prevent unrelated valid work from opening.
                let Ok(pending) = state.workflow_pending_reviews(task) else {
                    blocked = true;
                    continue;
                };
                effort += pending.len() + 1;
                needs_object_review |= !pending.is_empty();
                if let Some(needed) =
                    state.required_object_reviewers(&pending, self.reviewers.iter().copied())
                {
                    required.extend(needed);
                } else {
                    missing_object_reviewer = true;
                }
            } else {
                continue;
            }
            overviews += usize::from(approval);
            actionable += 1;
            waiting = waiting.min(
                state
                    .task_states
                    .get(id)
                    .map_or(self.metadata.created_at, |s| s.updated_at),
            );
        }
        if actionable == 0 {
            return Ok(None);
        }
        let (outside, remaining) = repo
            .scheduling_distance(
                self.metadata,
                state,
                self.user.map(|_| &self.tasks[0].0.task_id),
            )
            .await?;
        let mut independent = self
            .reviewers
            .iter()
            .copied()
            .filter(|u| !state.workflow_contributors.contains(*u));
        let first = independent.next();
        let available = usize::from(first.is_some()) + independent.count();
        let reserved = required
            .iter()
            .filter(|u| !state.workflow_contributors.contains(**u))
            .count();
        let sole = if overviews > 0 && available == 1 {
            first.cloned()
        } else {
            None
        };
        let key = TeamKey {
            outside,
            blocked: blocked || remaining > actionable,
            missing_review_capacity: available < overviews + reserved
                || missing_object_reviewer
                || (needs_object_review && self.reviewers.len() <= overviews),
            effort,
            remaining,
            unclaimed: true,
            waiting_since: waiting.timestamp_millis(),
        };
        Ok(Some((key, sole)))
    }

    pub fn priority(
        &self,
        image: &ImageId,
        work: ImageWork,
        item: ClaimRank,
        kind: &AssignmentKind,
    ) -> Priority {
        let key = work.key;
        let terminal = key.remaining == 1 && !item.nonterminal_item;
        Priority {
            outside: key.outside,
            cannot_finish_now: !terminal,
            aging: self.oldest_first.then_some(key.waiting_since),
            blocked: key.blocked,
            consumes_last_reviewer: work.only_overview_reviewer
                && (*kind == AssignmentKind::Annotation || item.nonterminal_item),
            trailing: self
                .leading
                .last()
                .is_some_and(|(last, id)| (key, image) > (*last, id)),
            team: key,
            item,
        }
    }
}

impl ImageWork {
    pub fn item(
        self,
        state: &ImageState,
        task: &TaskDefinition,
        kind: &AssignmentKind,
    ) -> StorageResult<ClaimRank> {
        DatasetRepository::item_rank(state, task, kind, self.key.outside, self.key.remaining)
    }
}

impl DatasetRepository {
    /// Count new leases, never retries, reads or displays. This is a fairness
    /// hint, so restarting the process can safely restart the cadence.
    pub(super) fn aging_turn(&self) -> bool {
        self.scheduled_claims
            .load(std::sync::atomic::Ordering::Relaxed)
            % AGE_INTERVAL
            == AGE_INTERVAL - 1
    }
}

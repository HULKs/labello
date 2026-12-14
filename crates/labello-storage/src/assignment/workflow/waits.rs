//! Summarize eligibility for the progress projection without retaining image state.
use super::*;
use labello_domain::Timestamp;
use std::collections::{BTreeMap, BTreeSet};

fn expires(a: &Assignment) -> Timestamp {
    a.expires_at
        .unwrap_or_else(|| lease_expiration(a.updated_at))
}

// The Overview cap includes in-flight Objects as well as previously displayed ones.
pub(super) fn object_allocation_until(
    state: &ImageState,
    task: &TaskDefinition,
    kind: &AssignmentKind,
    acquiring: Option<&UserId>,
) -> Timestamp {
    let mut until = Timestamp::MIN_UTC;
    for a in &state.assignments {
        if a.task_id != task.task_id
            || a.kind != *kind
            || !state
                .workflow_assignments
                .get(&a.assignment_id)
                .is_some_and(|c| c.item.variant() == WorkflowVariant::Objects)
        {
            continue;
        }
        if state.workflow_seen.contains_key(&a.assignment_id) {
            return Timestamp::MAX_UTC;
        }
        // Acquisition retires the actor's stale reservations before testing
        // the cap. A previous display still counts even after release.
        if a.status == AssignmentStatus::Active
            && !(acquiring == Some(&a.assigned_to)
                && replace_on_acquire(
                    state,
                    task,
                    a,
                    WorkflowVariant::Objects,
                    &labello_domain::workflow_task_fingerprint(task),
                ))
        {
            until = until.max(expires(a));
        }
    }
    until
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub(crate) struct QueueWait {
    queue: (usize, bool),
    pub overview: bool,
    updated: Timestamp,
    free_at: Timestamp,
    allocated_until: Timestamp,
}

impl QueueWait {
    /// One image per task and role. Keep deadlines so sampling after expiry
    /// does not require another event or a replay of every image.
    pub(crate) fn for_task(
        state: &ImageState,
        index: usize,
        task: &TaskDefinition,
        pending_review: Option<&[ReviewTarget]>,
        reviewers: &BTreeSet<UserId>,
        has_annotator: bool,
        created: Timestamp,
    ) -> Option<Self> {
        let id = &task.task_id;
        if task.manual_box_guide_migration.is_some()
            && !state.migration_target_sets.contains_key(id)
        {
            return None;
        }
        let review = pending_review.is_some();
        let kind = if review {
            AssignmentKind::Review
        } else {
            AssignmentKind::Annotation
        };
        if !DatasetRepository::task_supports_assignment(task, &kind).ok()? {
            return None;
        }
        let free = |item: &WorkflowItem| {
            state
                .assignments
                .iter()
                .filter(|a| blocks_item(state, id, &kind, item, a))
                .map(expires)
                .max()
                .unwrap_or(Timestamp::MIN_UTC)
        };
        let (overview, has_objects, free_at) = if let Some(pending) = pending_review {
            if !state.review_work_eligible(id) {
                return None;
            }
            if pending.is_empty() {
                let targets = state.review_targets(task).ok()?;
                let target = targets.last()?;
                let independent = reviewers.iter().any(|user| {
                    state.workflow_independent_reviewer(&WorkflowItem::Overview, target, user)
                });
                (
                    true,
                    targets.len() > 1,
                    if independent {
                        free(&WorkflowItem::Overview)
                    } else {
                        Timestamp::MAX_UTC
                    },
                )
            } else {
                let when = pending
                    .iter()
                    .filter_map(|target| {
                        let item = WorkflowItem::from_review_target(target);
                        reviewers
                            .iter()
                            .any(|user| state.workflow_independent_reviewer(&item, target, user))
                            .then(|| free(&item))
                    })
                    .min()
                    .unwrap_or(Timestamp::MAX_UTC);
                (false, true, when)
            }
        } else {
            if !state.assignment_eligible(id) {
                return None;
            }
            let (pending, has_objects) = if let Some(prep) = state.workflow_preparations.get(id) {
                (state.workflow_pending_objects(id), !prep.objects.is_empty())
            } else {
                let objects = initial_preparation(state, task).objects;
                let any = !objects.is_empty();
                (objects, any)
            };
            let when = if !has_annotator {
                Timestamp::MAX_UTC
            } else if pending.is_empty() {
                free(&WorkflowItem::Overview)
            } else {
                pending
                    .iter()
                    .map(|object| {
                        free(&WorkflowItem::Object {
                            object: object.clone(),
                        })
                    })
                    .min()?
            };
            (pending.is_empty(), has_objects, when)
        };
        Some(Self {
            queue: (index, review),
            overview,
            updated: state.task_states.get(id).map_or(created, |s| s.updated_at),
            free_at,
            allocated_until: if has_objects {
                object_allocation_until(state, task, &kind, None)
            } else {
                Timestamp::MIN_UTC
            },
        })
    }

    pub(crate) fn oldest(
        waits: &BTreeMap<Self, u32>,
        cap: Option<usize>,
        at: Timestamp,
    ) -> Option<Timestamp> {
        let mut allocated = BTreeMap::<_, usize>::new();
        if cap.is_some() {
            for (wait, count) in waits {
                if wait.allocated_until > at {
                    *allocated.entry(wait.queue).or_default() += *count as usize;
                }
            }
        }
        waits
            .keys()
            .filter(|w| {
                w.free_at <= at
                    && w.updated <= at
                    && (w.overview
                        || w.allocated_until > at
                        || cap.is_none_or(|limit| {
                            allocated.get(&w.queue).copied().unwrap_or_default() < limit
                        }))
            })
            .map(|w| w.updated)
            .min()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn queue_diagnostics_respect_overview_caps_and_live_leases_until_expiry() {
        let at = labello_domain::now();
        let later = at + std::time::Duration::from_secs(60);
        let waiting = QueueWait {
            queue: (0, false),
            overview: false,
            updated: at - std::time::Duration::from_secs(120),
            free_at: Timestamp::MIN_UTC,
            allocated_until: Timestamp::MIN_UTC,
        };
        let held = QueueWait {
            updated: at,
            free_at: later,
            allocated_until: later,
            ..waiting
        };
        let mut waits = BTreeMap::from([(held, 1), (waiting, 1)]);
        assert_eq!(QueueWait::oldest(&waits, Some(1), at), None);
        assert_eq!(
            QueueWait::oldest(&waits, Some(1), later),
            Some(waiting.updated)
        );
        assert_eq!(QueueWait::oldest(&waits, None, at), Some(waiting.updated));
        waits.insert(
            QueueWait {
                updated: at,
                overview: true,
                ..waiting
            },
            1,
        );
        assert_eq!(QueueWait::oldest(&waits, Some(1), at), Some(at));
    }
}

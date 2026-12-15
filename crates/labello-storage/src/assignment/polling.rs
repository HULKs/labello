//! Compact, image-local facts shared by presence and availability readers.
use super::{DatasetRepository, StorageResult};
use labello_domain::{AssignmentStatus, EventLogEntry, ImageId, ImageState};
#[cfg(test)]
use labello_domain::{ReviewDecision, ReviewTarget, TaskId, UserId};
#[cfg(test)]
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

#[derive(Debug)]
pub(crate) struct PollingImage {
    // Deliberately partial: only the fields consumed by assignment eligibility.
    pub(super) state: ImageState,
    pub(super) schedule: parking_lot::Mutex<Option<super::workflow::scheduling::CachedWork>>,
    workflow: parking_lot::Mutex<Arc<ImageState>>,
    // A poll can cross a lease deadline without an intervening event. Drain
    // each deadline once per cached projection under the image lock.
    workspace_deadlines:
        parking_lot::Mutex<Vec<(labello_domain::Timestamp, labello_domain::AssignmentId)>>,
    #[cfg(test)]
    normal: BTreeMap<TaskId, FinalReviews>,
    #[cfg(test)]
    migration: BTreeMap<TaskId, FinalReviews>,
}

#[derive(Debug, Default)]
#[cfg(test)]
struct FinalReviews {
    users: BTreeSet<UserId>,
    approved: bool,
}

impl PollingImage {
    pub(crate) fn completion(&self) -> crate::completion_projection::ImageCompletion {
        crate::completion_projection::ImageCompletion::from_state(&self.state)
    }

    fn new(state: &ImageState, _events: &[EventLogEntry]) -> Self {
        let mut compact = ImageState::new(state.image_id.clone());
        compact.current_sequence = state.current_sequence;
        compact.task_states = state.task_states.clone();
        compact.import_coverage = state.import_coverage.clone();
        compact.included_import_tasks = state.included_import_tasks.clone();
        compact.assignments = state
            .assignments
            .iter()
            .filter(|a| a.status == AssignmentStatus::Active)
            .cloned()
            .collect();
        for assignment in &compact.assignments {
            if let Some(context) = state
                .review_assignment_contexts
                .get(&assignment.assignment_id)
            {
                compact
                    .review_assignment_contexts
                    .insert(assignment.assignment_id.clone(), context.clone());
            }
        }
        #[cfg(test)]
        let (normal, migration) = {
            let tasks = state
                .task_states
                .keys()
                .cloned()
                .chain(
                    state
                        .reviews
                        .iter()
                        .filter_map(|review| match &review.target {
                            ReviewTarget::Task { task_id }
                            | ReviewTarget::MigrationConfirmation { task_id, .. } => {
                                Some(task_id.clone())
                            }
                            _ => None,
                        }),
                )
                .collect::<BTreeSet<_>>();
            let mut normal = BTreeMap::new();
            let mut migration = BTreeMap::new();
            for task in tasks {
                let mut ordinary = FinalReviews::default();
                for review in labello_domain::current_task_reviews(_events, &task) {
                    ordinary.approved |= review.decision == ReviewDecision::Approved;
                    ordinary.users.insert(review.reviewer_user_id);
                }
                normal.insert(task.clone(), ordinary);
                let mut migrated = FinalReviews::default();
                for review in labello_domain::current_migration_reviews(_events, &task) {
                    if matches!(&review.target, ReviewTarget::MigrationConfirmation { task_id, .. } if task_id == &task)
                    {
                        migrated.approved |= review.decision == ReviewDecision::Approved;
                        migrated.users.insert(review.reviewer_user_id.clone());
                    }
                }
                migration.insert(task, migrated);
            }
            (normal, migration)
        };
        let mut workspace_deadlines: Vec<_> = compact
            .assignments
            .iter()
            .filter(|a| super::workflow::workspace::scoped(&a.assignment_id))
            .map(|a| {
                (
                    a.expires_at
                        .unwrap_or_else(|| super::lease_expiration(a.updated_at)),
                    a.assignment_id.clone(),
                )
            })
            .collect();
        workspace_deadlines.sort_unstable_by(|a, b| b.cmp(a));
        Self {
            workspace_deadlines: parking_lot::Mutex::new(workspace_deadlines),
            state: compact,
            schedule: Default::default(),
            workflow: parking_lot::Mutex::new(Arc::new(state.clone())),
            #[cfg(test)]
            normal,
            #[cfg(test)]
            migration,
        }
    }

    #[cfg(test)]
    pub(super) fn already_final(&self, task: &TaskId, user: &UserId, migration: bool) -> bool {
        let reviews = if migration {
            &self.migration
        } else {
            &self.normal
        };
        reviews
            .get(task)
            .is_some_and(|r| r.approved || r.users.contains(user))
    }
}

impl DatasetRepository {
    /// Reuse an immutable polling snapshot without a task and an image lock
    /// per warm read. Active assignments still need deadline cleanup under lock.
    pub(super) fn idle_workflow_state(
        &self,
        image: &ImageId,
        visibility: labello_domain::BoundingBoxVisibility,
    ) -> Option<Arc<ImageState>> {
        let projection = self.polling_images.lock().get(image).cloned()?;
        if !projection.state.assignments.is_empty() {
            return None;
        }
        let mut state = projection.workflow.lock();
        if state.bounding_box_visibility != Some(visibility) {
            Arc::make_mut(&mut state).bounding_box_visibility = Some(visibility);
        }
        Some(state.clone())
    }

    pub(crate) async fn workflow_polling_state(
        &self,
        image: &ImageId,
        visibility: labello_domain::BoundingBoxVisibility,
    ) -> StorageResult<Arc<ImageState>> {
        self.ensure_artifact_migration().await?;
        let lock = self.image_lock(image);
        let _guard = lock.lock().await;
        let projection = self.polling_image_unlocked(image).await?;
        let now = labello_domain::now();
        loop {
            let expired = projection
                .workspace_deadlines
                .lock()
                .last()
                .filter(|(deadline, _)| *deadline <= now)
                .map(|(_, id)| id.clone());
            let Some(id) = expired else { break };
            self.clear_lease_requests(image, &id).await?;
            projection.workspace_deadlines.lock().pop();
        }
        let mut state = projection.workflow.lock();
        if state.bounding_box_visibility != Some(visibility) {
            Arc::make_mut(&mut state).bounding_box_visibility = Some(visibility);
        }
        Ok(state.clone())
    }

    pub(crate) async fn polling_image(&self, image: &ImageId) -> StorageResult<Arc<PollingImage>> {
        self.ensure_artifact_migration().await?;
        let lock = self.image_lock(image);
        let _guard = lock.lock().await;
        self.polling_image_unlocked(image).await
    }

    pub(super) async fn polling_image_unlocked(
        &self,
        image: &ImageId,
    ) -> StorageResult<Arc<PollingImage>> {
        if let Some(value) = self.polling_images.lock().get(image).cloned() {
            return Ok(value);
        }
        let (state, events) = self.load_image_state_with_events(image).await?;
        self.prime_inspection(&state, &events);
        let value = Arc::new(PollingImage::new(&state, &events));
        self.polling_images
            .lock()
            .insert(image.clone(), value.clone());
        Ok(value)
    }
}

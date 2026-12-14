use super::*;
use crate::fsjson::{read_json, write_json_atomic};
use serde::{Deserialize, Serialize};

pub type Generations = std::collections::BTreeMap<AssignmentId, u64>;
pub type Departure<'a> = (&'a Workspace, &'a Generations);

/// Digest of an authenticated session's per-tab handle.
pub struct Workspace(pub String);
pub struct WorkspaceLease<'a> {
    pub workspace: &'a Workspace,
    pub generation: u64,
}

enum LeaseChange {
    Takeover,
    Release,
    ReleaseUnseen,
}

/// A display observes lease loss even when a different session takes over.
#[derive(Clone)]
pub struct DisplayFocus(tokio::sync::watch::Receiver<Option<labello_domain::Timestamp>>);

impl DisplayFocus {
    pub fn is_live(&self) -> bool {
        self.0.has_changed().is_ok()
            && self
                .0
                .borrow()
                .is_none_or(|end| end > labello_domain::now())
    }
}

#[derive(Debug, Default)]
pub(crate) struct DisplayFocuses(
    parking_lot::Mutex<
        std::collections::BTreeMap<
            AssignmentId,
            tokio::sync::watch::Sender<Option<labello_domain::Timestamp>>,
        >,
    >,
);

impl DisplayFocuses {
    pub(super) fn display(&self, assignment: &Assignment) -> DisplayFocus {
        let mut leases = self.0.lock();
        leases.retain(|_, lease| lease.receiver_count() > 0);
        let sender = leases
            .entry(assignment.assignment_id.clone())
            .or_insert_with(|| tokio::sync::watch::channel(assignment.expires_at).0);
        DisplayFocus(sender.subscribe())
    }

    fn release(&self, assignment: &AssignmentId) {
        self.0.lock().remove(assignment);
    }

    pub(crate) fn observe(&self, assignment: &Assignment) {
        if assignment.status == AssignmentStatus::Cancelled {
            self.release(&assignment.assignment_id);
        } else if assignment.status == AssignmentStatus::Active
            && let Some(lease) = self.0.lock().get(&assignment.assignment_id)
        {
            lease.send_replace(assignment.expires_at);
        }
    }
}

const ADDITIONAL_REQUEST_LIMIT: usize = 7;

#[derive(Serialize, Deserialize)]
pub(super) struct Binding {
    pub(super) owner: String,
    pub(super) generation: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    prefetch_request: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    additional_requests: Vec<String>,
}

impl Binding {
    pub(super) fn new(w: &Workspace, generation: u64) -> Self {
        Self {
            owner: w.0.clone(),
            generation,
            prefetch_request: None,
            additional_requests: Default::default(),
        }
    }

    pub(super) fn prefetched_by(&self, workspace: &Workspace) -> bool {
        self.owner == workspace.0 && self.prefetch_request.is_some()
    }

    pub(super) fn matches_request(&self, request: &str) -> bool {
        self.prefetch_request.as_deref() == Some(request)
            || self.additional_requests.iter().any(|r| r == request)
    }

    pub(super) fn record_request(&mut self, request: String) -> bool {
        let changed = if self.prefetch_request.is_none() {
            self.prefetch_request = Some(request);
            true
        } else if self.prefetch_request.as_ref() == Some(&request)
            || self.additional_requests.last() == Some(&request)
        {
            false
        } else {
            self.additional_requests.retain(|r| r != &request);
            self.additional_requests.push(request);
            true
        };
        // Older sidecars contain a sorted array with no length limit.
        let excess = self
            .additional_requests
            .len()
            .saturating_sub(ADDITIONAL_REQUEST_LIMIT);
        self.additional_requests.drain(..excess);
        changed || excess > 0
    }
}

pub(in crate::assignment) fn scoped(id: &AssignmentId) -> bool {
    id.is_workspace_scoped()
}
pub(in crate::assignment) fn require_legacy(id: &AssignmentId) -> StorageResult<()> {
    if scoped(id) {
        return Err(conflict());
    }
    Ok(())
}
fn conflict() -> StorageError {
    StorageError::AssignmentConflict("workspace lease changed".into())
}

/// Create the image or departure directory before publishing verifier files.
pub(super) async fn write_private<T: Serialize>(
    path: &std::path::Path,
    value: &T,
) -> StorageResult<()> {
    use crate::error::PathIo;
    let directory = path.parent().expect("workspace record has a directory");
    crate::fsjson::create_dir_all_synced(directory).await?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(directory, std::fs::Permissions::from_mode(0o700))
            .await
            .with_path(directory)?;
    }
    write_json_atomic(path, value).await
}

impl DatasetRepository {
    fn departure_path(&self, selection: &WorkflowSelection, w: &Workspace) -> std::path::PathBuf {
        let identity =
            serde_json::to_vec(&(selection, &w.0)).expect("serializable workspace selection");
        self.root()
            .join(".labello/departed-workspaces")
            .join(blake3::hash(&identity).to_hex().as_str())
    }
    pub(super) async fn close_selection(
        &self,
        selection: &WorkflowSelection,
        w: &Workspace,
    ) -> StorageResult<()> {
        write_private(&self.departure_path(selection, w), &labello_domain::now()).await
    }
    pub(super) async fn require_open_selection(
        &self,
        selection: &WorkflowSelection,
        w: &Workspace,
    ) -> StorageResult<()> {
        use crate::error::PathIo;
        let path = self.departure_path(selection, w);
        if tokio::fs::try_exists(&path).await.with_path(&path)? {
            return Err(conflict());
        }
        Ok(())
    }
    fn binding_path(&self, image: &ImageId, id: &AssignmentId) -> std::path::PathBuf {
        self.root()
            .join(".labello/workspaces")
            .join(image.as_str())
            .join(id.as_str())
    }
    pub(super) async fn binding(
        &self,
        image: &ImageId,
        id: &AssignmentId,
    ) -> StorageResult<Option<Binding>> {
        match read_json(&self.binding_path(image, id)).await {
            Ok(binding) => Ok(Some(binding)),
            Err(StorageError::NotFound(_)) => Ok(None),
            Err(error) => Err(error),
        }
    }
    pub(in crate::assignment) async fn clear_lease_requests(
        &self,
        image: &ImageId,
        id: &AssignmentId,
    ) -> StorageResult<()> {
        if scoped(id)
            && let Some(mut binding) = self.binding(image, id).await?
            && (binding.prefetch_request.is_some() || !binding.additional_requests.is_empty())
        {
            binding.prefetch_request = None;
            binding.additional_requests.clear();
            self.save_binding(image, id, &binding).await?;
        }
        Ok(())
    }

    pub(super) async fn clear_expired_requests(&self, state: &ImageState) -> StorageResult<()> {
        let now = labello_domain::now();
        for a in &state.assignments {
            if a.status == AssignmentStatus::Active && assignment_is_expired(a, now) {
                self.clear_lease_requests(&state.image_id, &a.assignment_id)
                    .await?;
            }
        }
        Ok(())
    }

    pub(super) async fn bind(
        &self,
        image: &ImageId,
        id: &AssignmentId,
        w: &Workspace,
        generation: u64,
    ) -> StorageResult<()> {
        self.save_binding(image, id, &Binding::new(w, generation))
            .await?;
        self.display_focuses.release(id);
        Ok(())
    }

    pub(super) async fn save_binding(
        &self,
        image: &ImageId,
        id: &AssignmentId,
        binding: &Binding,
    ) -> StorageResult<()> {
        write_private(&self.binding_path(image, id), binding).await
    }
    pub(in crate::assignment) async fn verify_binding(
        &self,
        target: &AssignmentContext<'_>,
        lease: &WorkspaceLease<'_>,
    ) -> StorageResult<()> {
        if self
            .binding(target.image_id, target.assignment_id)
            .await?
            .is_some_and(|b| b.owner == lease.workspace.0 && b.generation == lease.generation)
        {
            Ok(())
        } else {
            Err(conflict())
        }
    }
    pub async fn display_workspace_item(
        &self,
        user: &UserId,
        target: AssignmentContext<'_>,
        lease: &WorkspaceLease<'_>,
    ) -> StorageResult<ClaimedItem> {
        self.refresh_item(user, target, true, false, Some(lease))
            .await?
            .1
            .ok_or_else(conflict)
    }

    pub async fn change_workspace_lease(
        &self,
        user: &UserId,
        target: AssignmentContext<'_>,
        lease: &WorkspaceLease<'_>,
        takeover: bool,
    ) -> StorageResult<(AssignmentId, u64)> {
        let change = if takeover {
            LeaseChange::Takeover
        } else {
            LeaseChange::Release
        };
        self.apply_lease_change(user, target, lease, change).await
    }

    /// The client may still list a reservation after a command promotes it.
    /// Check the display record under the same lock as the release.
    pub async fn release_workspace_reservation(
        &self,
        user: &UserId,
        target: AssignmentContext<'_>,
        lease: &WorkspaceLease<'_>,
    ) -> StorageResult<()> {
        self.apply_lease_change(user, target, lease, LeaseChange::ReleaseUnseen)
            .await?;
        Ok(())
    }

    async fn apply_lease_change(
        &self,
        user: &UserId,
        target: AssignmentContext<'_>,
        lease: &WorkspaceLease<'_>,
        change: LeaseChange,
    ) -> StorageResult<(AssignmentId, u64)> {
        let takeover = matches!(change, LeaseChange::Takeover);
        self.ensure_artifact_migration().await?;
        let _config = self.review_config_lock.read().await;
        let _admission = self.assignment_claim_lock.lock().await;
        let metadata = self.load_dataset().await?;
        let role = role_for_kind(&target.kind);
        require_role(
            &metadata.role_assignments,
            &metadata.dataset_id,
            user,
            role.clone(),
        )?;
        ensure_assignment_target_exists(&metadata, target.image_id, target.task_id)?;
        if takeover && !scoped(target.assignment_id) {
            self.prepare_review_history().await?;
        }
        let lock = self.image_lock(target.image_id);
        let _image = lock.lock().await;
        let state = self.load_image_state(target.image_id).await?;
        self.clear_expired_requests(&state).await?;
        let now = labello_domain::now();
        let a = active_assignment_for_target(
            &state.assignments,
            target.assignment_id,
            target.image_id,
            target.task_id,
            user,
            &target.kind,
            now,
        )?;
        if takeover {
            let captured = state
                .workflow_assignments
                .get(target.assignment_id)
                .ok_or_else(conflict)?;
            self.require_open_selection(
                &WorkflowSelection {
                    task_id: a.task_id.clone(),
                    kind: a.kind.clone(),
                    variant: captured.item.variant(),
                },
                lease.workspace,
            )
            .await?;
        }
        if !scoped(target.assignment_id) {
            if !takeover || lease.generation != 0 {
                return Err(conflict());
            }
            // Move a legacy writer to a fenced identity. Legacy clients can
            // still refer to the former ID, so cancel it in the opening batch.
            let mut captured = state
                .workflow_assignments
                .get(target.assignment_id)
                .cloned()
                .ok_or_else(conflict)?;
            let mut replacement = a.clone();
            replacement.assignment_id = format!("tab_{}", AssignmentId::generate()).into();
            replacement.created_at = now;
            renew_assignment(&mut replacement, now);
            if state.workflow_seen.contains_key(target.assignment_id)
                && captured.source_assignment_id.is_none()
            {
                captured.source_assignment_id = Some(target.assignment_id.clone());
            }
            let generation = 2;
            self.bind(
                target.image_id,
                &replacement.assignment_id,
                lease.workspace,
                generation,
            )
            .await?;
            let replacement_id = replacement.assignment_id.clone();
            let receipt =
                labello_domain::EventId::workspace_transfer(target.assignment_id, &replacement_id);
            self.commit_payloads_unlocked(
                target.image_id,
                &Actor {
                    user_id: user.clone(),
                    role,
                },
                vec![
                    release_item_payload(a, now),
                    workflow_payload(WorkflowEvent::AssignmentOpened {
                        assignment: replacement,
                        context: captured,
                    }),
                ],
                None,
                Some(&receipt),
            )
            .await?;
            return Ok((replacement_id, generation));
        }
        if takeover {
            let current = self
                .binding(target.image_id, target.assignment_id)
                .await?
                .map_or(0, |b| b.generation);
            if current != lease.generation {
                return Err(conflict());
            }
            let next = if current == 0 {
                // A restored sidecar must never resurrect a previously observed generation.
                (uuid::Uuid::new_v4().as_u128() as u64 >> 1).max(2)
            } else {
                current.checked_add(1).ok_or_else(conflict)?
            };
            self.bind(target.image_id, target.assignment_id, lease.workspace, next)
                .await?;
            Ok((target.assignment_id.clone(), next))
        } else {
            self.verify_binding(&target, lease).await?;
            if matches!(change, LeaseChange::ReleaseUnseen)
                && state.workflow_seen.contains_key(target.assignment_id)
            {
                return Err(conflict());
            }
            self.append_payloads_unlocked(
                target.image_id,
                &Actor {
                    user_id: user.clone(),
                    role,
                },
                vec![release_item_payload(a, now)],
            )
            .await?;
            Ok((target.assignment_id.clone(), lease.generation))
        }
    }
}

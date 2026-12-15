use super::*;
use labello_domain::{
    ImageId, QueueYield, WorkflowAvailability, WorkflowPreparationStatus,
    WorkflowUnavailableReason as Reason,
};
use std::{collections::BTreeSet, sync::Arc};

mod index;
pub(super) use index::AnnotationRow;

const QUEUE_TIMING: &str = "labello_storage::role_queue_timing";

#[derive(Default)]
struct OpportunitySample {
    leading: BTreeSet<(scheduling::Priority, ImageId, WorkflowVariant)>,
    available_images: u32,
    last_workflow_images: u32,
}

impl OpportunitySample {
    fn add(&mut self, rank: scheduling::Priority, image: &ImageId, variant: WorkflowVariant) {
        self.available_images += 1;
        self.last_workflow_images +=
            u32::from(!rank.item.outside_full_coverage && rank.item.remaining_workflows == 1);
        // Count every eligible image, but allocate IDs only for the leading sample.
        if self.leading.len() == QueueYield::SAMPLE_IMAGES
            && let Some((last, id, pass)) = self.leading.last()
            && (rank, image, variant) >= (*last, id, *pass)
        {
            return;
        }
        self.leading.insert((rank, image.clone(), variant));
        if self.leading.len() > QueueYield::SAMPLE_IMAGES {
            self.leading.pop_last();
        }
    }

    fn opportunity(&self, task: &TaskDefinition, downstream: bool) -> Option<RankedOpportunity> {
        let (_, _, variant) = self.leading.first()?;
        let mut score = QueueYield::default();
        for (rank, _, _) in self.leading.iter().take(QueueYield::SAMPLE_IMAGES) {
            score.add_image(rank.yield_rank(), downstream);
        }
        let row = labello_contract::WorkflowOpportunity {
            task_id: task.task_id.to_string(),
            name: task.name.clone(),
            leading_pass: match variant {
                WorkflowVariant::Objects => labello_contract::WorkPass::Objects,
                WorkflowVariant::Overview => labello_contract::WorkPass::Overview,
            },
            available_images: self.available_images,
            last_workflow_images: self.last_workflow_images,
            needs_review_next: if downstream { self.available_images } else { 0 },
            estimated_yield: score.display_value(),
        };
        Some((score, row))
    }
}

impl DatasetRepository {
    pub async fn workflow_availability(
        &self,
        user: &UserId,
        kind: AssignmentKind,
    ) -> StorageResult<Vec<WorkflowAvailability>> {
        Ok(self.read_queues::<false>(user, kind).await?.passes)
    }

    pub async fn role_queues(
        &self,
        user: &UserId,
        kind: AssignmentKind,
    ) -> StorageResult<RoleQueues> {
        self.read_queues::<true>(user, kind).await
    }

    async fn read_queues<const RANK: bool>(
        &self,
        user: &UserId,
        kind: AssignmentKind,
    ) -> StorageResult<RoleQueues> {
        self.ensure_artifact_migration().await?;
        let _config = self.review_config_lock.read().await;
        let metadata = self.load_dataset_config().await?;
        require_role(
            &metadata.role_assignments,
            &metadata.dataset_id,
            user,
            role_for_kind(&kind),
        )?;
        let mut key = (
            user.clone(),
            match kind {
                AssignmentKind::Annotation => "annotation",
                AssignmentKind::Review => "review",
                AssignmentKind::LegacyAdjudication => "adjudication",
            }
            .to_string(),
        );
        let cache = &self.assignment_availability_cache;
        let lookup_generation = cache.generation();
        if let Some(cached) = cache.workflow_lookup(&key, lookup_generation).await {
            tracing::debug!(target: QUEUE_TIMING, outcome = "hit", lookup_generation);
            return Ok(cached);
        }
        // A full result can answer the picker, never the reverse.
        if !RANK {
            key.1.push_str("-picker");
            if let Some(cached) = cache.workflow_lookup(&key, lookup_generation).await {
                return Ok(cached);
            }
        }
        let wait_start = tracing::enabled!(target: QUEUE_TIMING, tracing::Level::DEBUG)
            .then(std::time::Instant::now);
        let _refresh = cache.workflow_refresh().await;
        let acquired = wait_start.map(|_| std::time::Instant::now());
        let wait_us = acquired
            .zip(wait_start)
            .map(|(end, start)| (end - start).as_micros() as u64);
        let generation = cache.generation();
        if let Some(cached) = cache.workflow_lookup(&key, generation).await {
            tracing::debug!(target: QUEUE_TIMING, outcome = "hit_after_wait", lookup_generation, generation, wait_us);
            return Ok(cached);
        }
        // Availability is advisory. Cache entries are invalidated under the image
        // lock before publication; claims still validate their exact target state.
        // Never hold dataset admission while cold polling reads every image.
        let sampled_at = labello_domain::now();
        // A waiter may have crossed index publication since its first lookup.
        let metadata = self.workflow_dataset(metadata).await?;
        let mut workers = tokio::task::JoinSet::new();
        let visibility = metadata.bounding_box_visibility;
        let mut states = Vec::with_capacity(metadata.images.len());
        let mut images = metadata
            .images
            .keys()
            .filter_map(|id| {
                if let Some(state) = self.idle_workflow_state(id, visibility) {
                    states.push(state);
                    None
                } else {
                    Some(id.clone())
                }
            })
            .collect::<Vec<_>>()
            .into_iter();
        for image in images.by_ref().take(32) {
            let repo = self.clone();
            workers.spawn(async move { repo.workflow_polling_state(&image, visibility).await });
        }
        while let Some(result) = workers.join_next().await {
            states.push(result.map_err(|_| {
                StorageError::BackgroundTask("workflow availability scan failed".into())
            })??);
            if let Some(image) = images.next() {
                let repo = self.clone();
                workers.spawn(async move { repo.workflow_polling_state(&image, visibility).await });
            }
        }
        let scanned = acquired.map(|_| std::time::Instant::now());
        let exception = kind == AssignmentKind::Review
            && !self
                .has_independent_workflow_review(&metadata, user)
                .await?;
        let queues = self
            .queues_at::<RANK>(
                &metadata,
                &mut states,
                kind,
                Some(user),
                sampled_at,
                exception,
            )
            .await?;
        let expires_at = states
            .iter()
            .flat_map(|s| &s.assignments)
            .filter(|a| a.status == AssignmentStatus::Active)
            .map(|a| {
                a.expires_at
                    .unwrap_or_else(|| lease_expiration(a.updated_at))
            })
            .filter(|expiry| *expiry > sampled_at)
            .min();
        cache
            .workflow_store(key, generation, expires_at, queues.clone())
            .await;
        if let (Some(acquired), Some(scanned)) = (acquired, scanned) {
            tracing::debug!(target: QUEUE_TIMING, outcome = "scan", lookup_generation, generation,
                end_generation = cache.generation(), wait_us,
                load_states_us = (scanned - acquired).as_micros() as u64,
                rank_and_store_us = scanned.elapsed().as_micros() as u64);
        }
        Ok(queues)
    }

    pub(crate) async fn queues_at<const RANK: bool>(
        &self,
        metadata: &DatasetMetadata,
        states: &mut [std::sync::Arc<ImageState>],
        kind: AssignmentKind,
        user: Option<&UserId>,
        sampled_at: labello_domain::Timestamp,
        exception: bool,
    ) -> StorageResult<RoleQueues> {
        for state in states.iter_mut() {
            if state.bounding_box_visibility != Some(metadata.bounding_box_visibility) {
                std::sync::Arc::make_mut(state).bounding_box_visibility =
                    Some(metadata.bounding_box_visibility);
            }
        }
        let states = &*states;
        let mut queues = RoleQueues {
            switch_dwell: metadata.workflow_queue.switch_dwell,
            ..Default::default()
        };
        let mut schedule = Schedule::new(
            metadata,
            user,
            sampled_at,
            user.is_some() && self.aging_turn(),
        );
        let mut work = Vec::with_capacity(states.len());
        let annotation = kind == AssignmentKind::Annotation && user.is_some();
        let digests: Vec<_> = metadata
            .tasks
            .iter()
            .map(|task| labello_domain::workflow_prelabel_digest(metadata, task))
            .collect();
        for state in states {
            let item = if RANK {
                schedule.observe(self, state).await?
            } else {
                None
            };
            let row = if annotation {
                schedule.annotation_row(self, state, item, &digests)?
            } else {
                None
            };
            work.push((item, row));
        }
        for (ordinal, task) in metadata.tasks.iter().enumerate() {
            let enabled = Self::task_supports_assignment(task, &kind)?;
            let split = if kind == AssignmentKind::Annotation {
                states.iter().zip(&work).any(|(s, (_, row))| {
                    if let Some(row) = row {
                        return row[ordinal].split;
                    }
                    s.workflow_preparations.get(&task.task_id).map_or_else(
                        || !initial_preparation(s, task).objects.is_empty(),
                        |p| !p.objects.is_empty(),
                    )
                })
            } else {
                states.iter().any(|s| {
                    s.review_object_targets(task)
                        .is_ok_and(|targets| !targets.is_empty())
                })
            };
            let digest = &digests[ordinal];
            let object_selection = WorkflowSelection {
                task_id: task.task_id.clone(),
                kind: kind.clone(),
                variant: WorkflowVariant::Objects,
            };
            let restricted = if let Some(limit) = metadata.workflow_queue.max_pending_overviews {
                let mut images = std::collections::BTreeSet::new();
                for state in states {
                    if Self::awaiting_overview(state, task, &object_selection, user, sampled_at)? {
                        images.insert(state.image_id.clone());
                    }
                }
                (images.len() >= limit).then_some(images)
            } else {
                None
            };
            let downstream = kind == AssignmentKind::Annotation
                && task.review.workflow == ReviewWorkflow::Approval;
            for variant in [WorkflowVariant::Objects, WorkflowVariant::Overview] {
                let selection = WorkflowSelection {
                    variant,
                    ..object_selection.clone()
                };
                let base = if !task.enabled {
                    Some(Reason::WorkflowDisabled)
                } else if !enabled {
                    Some(Reason::ReviewDisabled)
                } else if states.is_empty() {
                    Some(Reason::EmptyDataset)
                } else {
                    None
                };
                if let Some(reason) = base {
                    queues.passes.push(WorkflowAvailability {
                        selection,
                        available: false,
                        reason: Some(reason),
                        split,
                    });
                    continue;
                }
                let mut available = false;
                let mut pass = OpportunitySample::default();
                let mut claimed = false;
                let mut capped = false;
                let mut pending_objects = false;
                let mut preparation = None;
                for (state, (work, row)) in states.iter().zip(&work) {
                    if !RANK && available {
                        break;
                    }
                    let state = state.as_ref();
                    if let Some(row) = row {
                        let fact = &row[ordinal];
                        preparation = fact.preparation.or(preparation);
                        pending_objects |= fact.pending;
                        if fact.pass != Some(variant) {
                            continue;
                        }
                        if variant == WorkflowVariant::Objects
                            && restricted
                                .as_ref()
                                .is_some_and(|images| !images.contains(&state.image_id))
                        {
                            capped = true;
                            continue;
                        }
                        available = true;
                        if let (Some(work), Some(rank)) = (*work, fact.rank) {
                            pass.add(
                                schedule.priority(&state.image_id, work, rank, &kind),
                                &state.image_id,
                                variant,
                            );
                        }
                        continue;
                    }
                    let prepared;
                    let state = if kind == AssignmentKind::Annotation
                        && state.assignment_eligible(&task.task_id)
                    {
                        prepared = index::prepared_annotation(state, task, digest.as_deref());
                        if prepared
                            .workflow_preparation_needs_refresh(&task.task_id, digest.as_deref())
                        {
                            preparation = Some(Reason::PreparationPending);
                            continue;
                        }
                        preparation =
                            index::preparation_reason(&prepared, &task.task_id).or(preparation);
                        pending_objects |=
                            !prepared.workflow_pending_objects(&task.task_id).is_empty();
                        &*prepared
                    } else {
                        if kind == AssignmentKind::Review
                            && state.review_work_eligible(&task.task_id)
                        {
                            pending_objects |= !state.workflow_pending_reviews(task)?.is_empty();
                        }
                        state
                    };
                    for context in candidates(state, task, &selection, user)? {
                        let access = candidate_access(
                            state, task, &selection, &context, user, !exception, sampled_at,
                        );
                        if access == CandidateAccess::Ineligible {
                            continue;
                        }
                        if variant == WorkflowVariant::Objects
                            && restricted
                                .as_ref()
                                .is_some_and(|images| !images.contains(&state.image_id))
                        {
                            capped = true;
                            continue;
                        }
                        if access == CandidateAccess::Available {
                            available = true;
                            // Projected replacements are still reserved until acquisition.
                            if !state.assignments.iter().any(|a| {
                                a.task_id == task.task_id
                                    && a.kind == kind
                                    && a.status == AssignmentStatus::Active
                                    && !assignment_is_expired(a, sampled_at)
                            }) {
                                let Some(work) = *work else { continue };
                                let rank = work.item(state, task, &kind)?;
                                let priority =
                                    schedule.priority(&state.image_id, work, rank, &kind);
                                pass.add(priority, &state.image_id, variant);
                            }
                            break;
                        }
                        claimed = true;
                    }
                }
                queues
                    .opportunities
                    .extend(pass.opportunity(task, downstream));
                let reason = (!available).then(|| {
                    if capped {
                        Reason::OverviewLimit
                    } else if claimed {
                        Reason::ClaimedByOthers
                    } else if let Some(preparation) = preparation {
                        preparation
                    } else if variant == WorkflowVariant::Overview && pending_objects {
                        Reason::ObjectsPending
                    } else if variant == WorkflowVariant::Objects {
                        Reason::NoObjects
                    } else if kind == AssignmentKind::Review {
                        Reason::NothingAwaitingReview
                    } else {
                        Reason::AnnotationFinished
                    }
                });
                queues.passes.push(WorkflowAvailability {
                    selection,
                    available,
                    reason,
                    split,
                });
            }
        }
        Ok(queues)
    }
}

//! Discardable whole-image progress. Each published batch replaces one contribution.
mod diagnostics;

use crate::{DatasetRepository, StorageError, StorageResult};
use futures::{StreamExt, stream};
use labello_contract::{DecimalU64, progress::*};
use labello_domain::*;
use parking_lot::Mutex;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
    time::{Duration, Instant},
};

#[derive(Debug, Clone)]
pub(crate) enum Dirty {
    Config,
    Index,
    Image(ImageId),
}

#[derive(Debug, Clone)]
pub(crate) struct Invalidation(pub Arc<Mutex<Cache>>, pub Dirty);
impl Invalidation {
    pub fn publish(&self) {
        let mut cache = self.0.lock();
        cache.retry_after = None;
        cache.revision += 1;
        match &self.1 {
            Dirty::Config => cache.pending.config = true,
            Dirty::Index => cache.pending.index = true,
            Dirty::Image(id) if cache.building || cache.model.is_some() => {
                cache.pending.images.insert(id.clone());
            }
            Dirty::Image(_) => {}
        }
    }
}

#[derive(Debug, Default)]
struct Pending {
    config: bool,
    index: bool,
    images: BTreeSet<ImageId>,
}

#[derive(Debug, Default)]
pub(crate) struct Cache {
    revision: u64,
    building: bool,
    retry_after: Option<Instant>,
    pending: Pending,
    model: Option<Model>,
    sample: Option<ProgressSample>,
    last_diagnostics: Option<labello_contract::queue_diagnostics::QueueDiagnosticsSample>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Pair {
    Complete,
    Label,
    Review,
    Preparation,
    Repair,
    Excluded,
}

#[derive(Debug, PartialEq, serde::Serialize)]
pub(crate) struct Workflow {
    pub(crate) task: TaskDefinition,
    digest: Option<String>,
}

impl Workflow {
    pub(crate) fn enabled(config: &DatasetMetadata) -> Vec<Self> {
        config
            .tasks
            .iter()
            .filter(|task| task.enabled)
            .map(|task| Workflow {
                task: task.clone(),
                digest: workflow_prelabel_digest(config, task),
            })
            .collect()
    }
    pub(crate) fn classify(&self, state: &ImageState, events: &[EventLogEntry]) -> Pair {
        let task = &self.task;
        match (task.annotation_type.kind().evidence)(state, task, events) {
            None => return Pair::Complete,
            Some(ExportOmissionReason::ExcludedCoverage) => return Pair::Excluded,
            Some(ExportOmissionReason::Unfinished) => (),
            Some(_) => return Pair::Repair,
        }
        if task.review.workflow == ReviewWorkflow::LegacyIndependentAgreement {
            return Pair::Repair;
        }
        match state.task_states.get(&task.task_id).map(|s| &s.status) {
            Some(TaskStatus::Completed | TaskStatus::LegacyAdjudicationRequired) => {
                return Pair::Repair;
            }
            Some(TaskStatus::Submitted) if task.review.workflow == ReviewWorkflow::Approval => {
                return Pair::Review;
            }
            Some(TaskStatus::Submitted) => return Pair::Repair,
            _ => (),
        }
        if state.workflow_preparation_needs_refresh(&task.task_id, self.digest.as_deref()) {
            return Pair::Preparation;
        }
        match state.workflow_preparations.get(&task.task_id) {
            Some(p) => match p.status {
                WorkflowPreparationStatus::Pending => Pair::Preparation,
                WorkflowPreparationStatus::Failed => Pair::Repair,
                WorkflowPreparationStatus::Ready => Pair::Label,
            },
            None => Pair::Label,
        }
    }
}

#[derive(Debug)]
struct Model {
    dataset_id: DatasetId,
    page_revision: String,
    workflows: Arc<[Workflow]>,
    rows: BTreeMap<ImageId, Option<Box<[Pair]>>>,
    counts: ProgressSample,
    diagnostics: diagnostics::Projection,
}

impl Model {
    fn new(config: &DatasetMetadata) -> Self {
        let workflows = Workflow::enabled(config);
        let counts = ProgressSample {
            revision: DecimalU64(0),
            sampled_at: String::new(),
            indexed_images: 0,
            enabled_workflows: workflows.len().try_into().expect("workflow count fits u32"),
            complete_images: 0,
            outside_full_coverage: 0,
            unknown_images: 0,
            no_enabled_workflows: 0,
            remaining_histogram: vec![0; workflows.len() + 1],
            next_action_breakdown: Default::default(),
            last_blockers: workflows
                .iter()
                .map(|w| (w.task.task_id.to_string(), Default::default()))
                .collect(),
        };
        Self {
            dataset_id: config.dataset_id.clone(),
            page_revision: String::new(),
            workflows: workflows.into(),
            rows: Default::default(),
            counts,
            diagnostics: diagnostics::Projection::new(config),
        }
    }

    fn account(&mut self, row: Option<&[Pair]>, add: bool) {
        let count = |n: &mut u32| if add { *n += 1 } else { *n -= 1 };
        let c = &mut self.counts;
        count(&mut c.indexed_images);
        let Some(row) = row else {
            count(&mut c.unknown_images);
            return;
        };
        if row.is_empty() {
            count(&mut c.no_enabled_workflows);
            return;
        }
        if row.contains(&Pair::Excluded) {
            count(&mut c.outside_full_coverage);
            return;
        }
        let mut remaining = row
            .iter()
            .enumerate()
            .filter(|(_, pair)| **pair != Pair::Complete);
        let distance = remaining.clone().count();
        count(&mut c.remaining_histogram[distance]);
        let Some((ordinal, first)) = remaining.next() else {
            count(&mut c.complete_images);
            return;
        };
        if distance == 1 {
            let actions = c
                .last_blockers
                .get_mut(self.workflows[ordinal].task.task_id.as_str())
                .expect("enabled workflow");
            count(match first {
                Pair::Label => &mut actions.needs_labeling,
                Pair::Review => &mut actions.needs_review,
                Pair::Preparation => &mut actions.preparation,
                Pair::Repair => &mut actions.repair,
                _ => unreachable!(),
            });
        }
        let actions = &mut c.next_action_breakdown;
        count(if row.contains(&Pair::Repair) {
            &mut actions.needs_repair
        } else if row.contains(&Pair::Preparation) {
            &mut actions.waiting_for_preparation
        } else if remaining.any(|(_, pair)| pair != first) {
            &mut actions.mixed
        } else if *first == Pair::Review {
            &mut actions.review_only
        } else {
            &mut actions.labeling_only
        });
    }

    fn remove(&mut self, id: &ImageId) {
        if let Some(old) = self.rows.remove(id) {
            self.account(old.as_deref(), false);
            self.diagnostics.remove(id);
        }
    }

    fn insert(&mut self, id: ImageId, row: Option<Box<[Pair]>>) {
        self.account(row.as_deref(), true);
        self.rows.insert(id, row);
    }
}

/// Advisory input. Eligibility and locking still belong to assignment.
#[derive(Debug, PartialEq, Eq)]
pub struct CandidateDistance {
    pub remaining: usize,
    pub outside_full_coverage: bool,
    pub pair: Pair,
}

impl DatasetRepository {
    pub fn candidate_distance(&self, image: &ImageId, task: &TaskId) -> Option<CandidateDistance> {
        let mut cache = self.progress.lock();
        if cache.retry_after.is_some_and(|when| Instant::now() < when) {
            return None;
        }
        if cache.model.is_none()
            || cache.pending.config
            || cache.pending.index
            || !cache.pending.images.is_empty()
        {
            self.start_progress_refresh(&mut cache);
        }
        if cache.pending.config || cache.pending.index || cache.pending.images.contains(image) {
            return None;
        }
        let model = cache.model.as_ref()?;
        let row = model.rows.get(image)?.as_ref()?;
        let ordinal = model
            .workflows
            .iter()
            .position(|w| &w.task.task_id == task)?;
        Some(CandidateDistance {
            remaining: row.iter().filter(|p| **p != Pair::Complete).count(),
            outside_full_coverage: row.contains(&Pair::Excluded),
            pair: row[ordinal],
        })
    }

    /// Claims may arrive before a progress GET, or while a delta is rebuilding.
    pub(crate) async fn scheduling_distance(
        &self,
        config: &DatasetMetadata,
        state: &ImageState,
        live_task: Option<&TaskId>,
    ) -> StorageResult<(bool, usize)> {
        let enabled = config.tasks.iter().filter(|t| t.enabled);
        // Only a terminal pair requires the event log to establish evidence.
        if !enabled.clone().any(|t| {
            state
                .task_states
                .get(&t.task_id)
                .is_some_and(|s| s.status == TaskStatus::Completed)
        }) {
            let outside = enabled
                .clone()
                .any(|t| !state.included_in_completion_denominator(&t.task_id));
            return Ok((outside, enabled.count()));
        }
        if let Some(distance) =
            live_task.and_then(|task| self.candidate_distance(&state.image_id, task))
        {
            return Ok((distance.outside_full_coverage, distance.remaining));
        }
        let events = self.load_events(&state.image_id).await?;
        let events =
            &events[..events.partition_point(|e| e.event_sequence <= state.current_sequence)];
        let mut outside = false;
        let mut remaining = 0;
        for task in config.tasks.iter().filter(|t| t.enabled) {
            match (task.annotation_type.kind().evidence)(state, task, events) {
                None => (),
                Some(reason) => {
                    outside |= reason == ExportOmissionReason::ExcludedCoverage;
                    remaining += 1;
                }
            }
        }
        Ok((outside, remaining))
    }

    pub fn progress_images(
        &self,
        after: Option<ImageId>,
        revision: Option<&str>,
        limit: u16,
    ) -> StorageResult<ProgressImagePage> {
        use std::ops::Bound::{Excluded, Unbounded};
        if after.is_some() != revision.is_some() {
            return Err(StorageError::StaleInspectionCursor);
        }
        if !(1..=100).contains(&limit) {
            return Err(StorageError::InvalidAssignment(
                "invalid progress page limit".into(),
            ));
        }
        let mut cache = self.progress.lock();
        if cache.retry_after.is_some_and(|when| Instant::now() < when) {
            return Ok(ProgressImagePage::Unavailable);
        }
        if !cache.building
            && let Some(model) = &cache.model
            && model.counts.revision.0 == cache.revision
        {
            if revision.is_some_and(|expected| expected != model.page_revision) {
                return Err(StorageError::StaleInspectionCursor);
            }
            let mut rows = model
                .rows
                .range((after.map_or(Unbounded, Excluded), Unbounded));
            let items: Vec<_> = rows
                .by_ref()
                .take(usize::from(limit))
                .map(|(id, row)| {
                    let pairs = row.as_deref();
                    ProgressImage {
                        image_id: id.to_string(),
                        remaining: pairs
                            .filter(|p| !p.is_empty() && !p.contains(&Pair::Excluded))
                            .map(|p| p.iter().filter(|v| **v != Pair::Complete).count() as u32),
                        outside_full_coverage: pairs.is_some_and(|p| p.contains(&Pair::Excluded)),
                        unknown: pairs.is_none(),
                        review_only: pairs.is_some_and(|p| {
                            p.contains(&Pair::Review)
                                && p.iter().all(|v| matches!(v, Pair::Review | Pair::Complete))
                        }),
                        needs_repair: pairs.is_some_and(|p| p.contains(&Pair::Repair)),
                    }
                })
                .collect();
            let next_after = rows
                .next()
                .and_then(|_| items.last())
                .map(|i| i.image_id.clone());
            return Ok(ProgressImagePage::Ready {
                revision: model.page_revision.clone(),
                items,
                next_after,
            });
        }
        self.start_progress_refresh(&mut cache);
        Ok(ProgressImagePage::Building)
    }

    pub fn dataset_progress(&self) -> DatasetProgress {
        let mut cache = self.progress.lock();
        if cache.retry_after.is_some_and(|when| Instant::now() < when) {
            return DatasetProgress::Unavailable {
                previous: cache.sample.clone(),
            };
        }
        if !cache.building
            && let Some(sample) = &cache.sample
            && sample.revision.0 == cache.revision
        {
            return DatasetProgress::Ready {
                sample: sample.clone(),
            };
        }
        self.start_progress_refresh(&mut cache);
        DatasetProgress::Building {
            previous: cache.sample.clone(),
        }
    }

    fn start_progress_refresh(&self, cache: &mut Cache) {
        if !cache.building {
            cache.building = true;
            let repo = self.clone();
            tokio::spawn(async move {
                repo.refresh_progress().await;
            });
        }
    }

    async fn refresh_progress(&self) {
        let mut model = self.progress.lock().model.take();
        loop {
            let (revision, pending) = {
                let mut cache = self.progress.lock();
                (cache.revision, std::mem::take(&mut cache.pending))
            };
            let result = self.update_progress(&mut model, pending).await;
            let mut cache = self.progress.lock();
            if result.is_err() {
                model = None;
            }
            if cache.revision != revision {
                continue;
            }
            if let Some(model) = &mut model {
                model.counts.revision = DecimalU64(revision);
                model.counts.sampled_at = now().to_rfc3339();
                cache.sample = Some(model.counts.clone());
            }
            cache.retry_after = result
                .is_err()
                .then(|| Instant::now() + Duration::from_secs(2));
            cache.model = model;
            cache.building = false;
            drop(cache);
            if let Some((feed, change)) = self.notice() {
                feed.publish(change);
            }
            return;
        }
    }

    async fn update_progress(
        &self,
        model: &mut Option<Model>,
        mut pending: Pending,
    ) -> StorageResult<()> {
        let mut rebuild = false;
        if pending.config || model.is_none() {
            let next = Model::new(&self.load_committed_config().await?);
            if model
                .as_ref()
                .is_none_or(|previous| previous.workflows != next.workflows)
            {
                *model = Some(next);
                rebuild = true;
            } else if let Some(previous) = model.as_mut() {
                previous.refresh_diagnostics_policy(next.diagnostics, &mut pending);
            }
        }
        let model = model.as_mut().expect("initialized model");
        if rebuild || pending.index {
            let index = self.load_images_index_shared().await?;
            u32::try_from(index.images_by_hash.len()).map_err(|_| {
                StorageError::BackgroundTask("progress image count exceeds wire range".into())
            })?;
            let ids: BTreeSet<_> = index.images_by_hash.values().map(|r| &r.image_id).collect();
            // Image edits replace row values. Only the catalog and enabled workflow
            // definitions determine whether a continuation still addresses the same grid.
            let mut digest = blake3::Hasher::new();
            serde_json::to_writer(
                &mut digest,
                &(&model.dataset_id, model.workflows.as_ref(), &ids),
            )
            .expect("serializable progress grid inputs");
            model.page_revision = digest.finalize().to_hex().to_string();
            let removed: Vec<_> = model
                .rows
                .keys()
                .filter(|id| !ids.contains(*id))
                .cloned()
                .collect();
            for id in removed {
                model.remove(&id);
            }
            pending.images.retain(|id| ids.contains(id));
            pending.images.extend(
                ids.into_iter()
                    .filter(|id| !model.rows.contains_key(*id))
                    .cloned(),
            );
        } else {
            pending.images.retain(|id| model.rows.contains_key(id));
        }
        let workflows = model.workflows.clone();
        let mut rows = stream::iter(pending.images)
            .map(|id| async {
                let row = if workflows.is_empty() {
                    Some((Box::default(), None))
                } else {
                    self.load_events(&id)
                        .await
                        .and_then(|events| {
                            let state = rebuild_state(id.clone(), &events)?;
                            let pairs: Box<[Pair]> = workflows
                                .iter()
                                .map(|w| w.classify(&state, &events))
                                .collect();
                            Ok((pairs, Some((state, events))))
                        })
                        .ok()
                };
                (id, row)
            })
            .buffer_unordered(8);
        while let Some((id, row)) = rows.next().await {
            model.remove(&id);
            if let Some((pairs, replay)) = row {
                if let Some((mut state, events)) = replay {
                    model
                        .diagnostics
                        .observe(&workflows, &pairs, &mut state, &events);
                }
                model.insert(id, Some(pairs));
            } else {
                model.insert(id, None);
            }
        }
        model.update_switches();
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests;

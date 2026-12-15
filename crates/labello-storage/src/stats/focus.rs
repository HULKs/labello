use futures::{StreamExt, TryStreamExt, stream};
use labello_contract::WorkPass;
use labello_domain::{
    AssignmentKind, EventLogEntry, EventPayload, FocusWindow, QueueYield, TaskId, TaskOutcome,
    TaskStatus, Timestamp, WorkflowVariant, rebuild_state,
    stats::scoring::{FOCUS_BOOST_PERCENT, FOCUS_PASS_RULE, FOCUS_SECONDS, SCORING_VERSION},
};
use serde::{Deserialize, Serialize};

use crate::{
    DatasetRepository, StorageError, StorageResult,
    error::{PathIo, PathJson},
    fsjson::{Publication, create_dir_all_synced, read_json, sync_parent},
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FocusHistory {
    version: u32,
    windows: Vec<FocusWindow>,
}

pub(crate) const FOCUS_JOURNAL: &str = ".labello/scoring/windows.jsonl";

impl FocusHistory {
    async fn load(
        root: &std::path::Path,
        current_rule: u32,
        #[cfg(test)] pause: Option<tests::RecoveryPause>,
    ) -> StorageResult<Self> {
        let legacy = root.join(".labello/scoring/focus-v1.json");
        let mut history: Self = if tokio::fs::try_exists(&legacy).await.with_path(&legacy)? {
            read_json(&legacy).await?
        } else {
            Self {
                version: SCORING_VERSION,
                windows: Vec::new(),
            }
        };
        let path = root.join(FOCUS_JOURNAL);
        let torn_suffix = if tokio::fs::try_exists(&path).await.with_path(&path)? {
            let bytes = tokio::fs::read(&path).await.with_path(&path)?;
            let mut records = bytes.split(|b| *b == b'\n');
            let torn = records.next_back().unwrap_or_default();
            for record in records {
                history
                    .windows
                    .push(serde_json::from_slice(record).with_json_path(&path)?);
            }
            Some(bytes.len() - torn.len()..bytes.len())
        } else {
            None
        };
        if history
            .windows
            .iter()
            .any(|window| !(1..=current_rule).contains(&window.rule_version))
        {
            return Err(StorageError::UnsupportedFocusRule);
        }
        if history.version != SCORING_VERSION
            || history.windows.iter().any(|window| {
                let needs_pass = window.rule_version == FOCUS_PASS_RULE && window.task_id.is_some();
                window.pass.is_some() != needs_pass
                    || window.boost_percent != FOCUS_BOOST_PERCENT
                    || window.starts_at >= window.ends_at
                    || window.ends_at.timestamp().rem_euclid(FOCUS_SECONDS) != 0
                    || (window.ends_at - window.starts_at).num_seconds() > FOCUS_SECONDS
            })
            || history
                .windows
                .windows(2)
                .any(|pair| pair[0].ends_at > pair[1].starts_at)
        {
            return Err(StorageError::InvalidAssignment(
                "invalid scoring focus history".into(),
            ));
        }
        if let Some(suffix) = torn_suffix {
            // Only the newline commits a complete journal record. Discard a torn
            // suffix before the next append and sync any record recovered after a kill.
            let file = tokio::fs::OpenOptions::new()
                .write(true)
                .open(&path)
                .await
                .with_path(&path)?;
            if !suffix.is_empty() {
                #[cfg(test)]
                if let Some((started, resume)) = pause {
                    started.notify_one();
                    resume.notified().await;
                }
                file.set_len(suffix.start as u64).await.with_path(&path)?;
            }
            file.sync_all().await.with_path(&path)?;
            sync_parent(&path).await?;
        }
        Ok(history)
    }
}

impl DatasetRepository {
    /// Recorded windows in the chart's inclusive UTC day range. Every window
    /// ends by midnight, so its start date identifies its scoring day.
    pub async fn scoring_focus_range(
        &self,
        sampled_at: Timestamp,
        start: labello_domain::reads::NaiveDate,
        end: labello_domain::reads::NaiveDate,
    ) -> StorageResult<Vec<FocusWindow>> {
        let windows = self.scoring_focus(sampled_at).await?;
        Ok(windows
            .into_iter()
            .filter(|w| (start..=end).contains(&w.starts_at.date_naive()))
            .collect())
    }

    pub(crate) async fn prepare_scoring_focus(
        &self,
        events: &[EventLogEntry],
    ) -> StorageResult<()> {
        if events.iter().any(|event| {
            if let EventPayload::Workflow { event } = &event.payload
                && let labello_domain::WorkflowEvent::ItemConfirmed { confirmation } =
                    event.as_ref()
                && confirmation.review.is_none()
                && confirmation.annotation.is_some()
            {
                return true;
            }
            matches!(&event.payload,
                EventPayload::TaskStateChanged { task_state }
                    if task_state.completed_by.is_some()
                        && (task_state.status == TaskStatus::Submitted
                            || (task_state.status == TaskStatus::Completed
                                && task_state.outcome == Some(TaskOutcome::AnnotationCompleted)))
            )
        }) {
            self.scoring_focus(events.last().expect("submission batch").timestamp)
                .await?;
        }
        Ok(())
    }

    /// Shared by statistics and submission commits. Publication precedes any reward
    /// using this window; cancellations can leave an unused window, never lost credit.
    pub(crate) async fn scoring_focus(
        &self,
        timestamp: Timestamp,
    ) -> StorageResult<Vec<FocusWindow>> {
        let mut cached = self.scoring.clone().lock_owned().await;
        let path = self.root().join(FOCUS_JOURNAL);
        if cached.is_none() {
            let root = self.root().to_path_buf();
            #[cfg(test)]
            let pause = tests::PAUSE_RECOVERY.try_with(Clone::clone).ok();
            // The truncate can outlive a cancelled filesystem future. Keep the
            // guard in the recovery task through both the file and directory sync.
            cached = tokio::spawn(async move {
                *cached = Some(
                    FocusHistory::load(
                        &root,
                        FOCUS_PASS_RULE,
                        #[cfg(test)]
                        pause,
                    )
                    .await?,
                );
                StorageResult::Ok(cached)
            })
            .await
            .map_err(|error| StorageError::BackgroundTask(error.to_string()))??;
        }
        let history = cached.as_ref().expect("focus history loaded");
        if history
            .windows
            .last()
            .is_some_and(|window| timestamp < window.ends_at)
        {
            return Ok(history.windows.clone());
        }
        let interval_start = Timestamp::from_timestamp(
            timestamp.timestamp().div_euclid(FOCUS_SECONDS) * FOCUS_SECONDS,
            0,
        )
        .expect("current UTC interval is representable");
        let metadata = self.load_workflow_dataset().await?;
        // Bound in-flight reads and retain catalog order for the historical
        // ranking. Live projections can include events past the cutoff.
        let mut states: Vec<_> = stream::iter(metadata.images.keys().cloned())
            .map(|image| async move {
                let events = self.load_events(&image).await?;
                let cut = events
                    .iter()
                    .position(|event| event.timestamp >= interval_start)
                    .unwrap_or(events.len());
                Ok::<_, StorageError>(std::sync::Arc::new(rebuild_state(image, &events[..cut])?))
            })
            .buffered(16)
            .try_collect()
            .await?;
        let queues = self
            .queues_at::<true>(
                &metadata,
                &mut states,
                AssignmentKind::Annotation,
                None,
                interval_start,
                false,
            )
            .await?;
        let previous = history
            .windows
            .last()
            .and_then(|window| window.task_id.as_ref())
            .map(TaskId::as_str);
        let zero = QueueYield::default();
        let (task_id, pass) = queues
            .opportunities
            .iter()
            .filter(|(score, _)| score > &zero)
            .max_by_key(|(score, opportunity)| {
                let id = opportunity.task_id.as_str();
                (score, previous == Some(id), std::cmp::Reverse(id))
            })
            .map(|(_, winner)| {
                let pass = match winner.leading_pass {
                    WorkPass::Objects => WorkflowVariant::Objects,
                    WorkPass::Overview => WorkflowVariant::Overview,
                };
                (TaskId::from(winner.task_id.as_str()), pass)
            })
            .unzip();
        let mut next = history.clone();
        next.windows.push(FocusWindow {
            rule_version: FOCUS_PASS_RULE,
            boost_percent: FOCUS_BOOST_PERCENT,
            // Neither initial activation nor rollout can backdate a new reward.
            starts_at: if next
                .windows
                .last()
                .is_none_or(|w| w.rule_version < FOCUS_PASS_RULE)
            {
                timestamp
            } else {
                interval_start
            },
            ends_at: interval_start + std::time::Duration::from_secs(FOCUS_SECONDS as u64),
            task_id,
            pass,
        });
        *cached = None;
        // Keep the writer lock through directory sync even if the requesting
        // statistics read or submission is cancelled during publication.
        let notice = self.notice();
        #[cfg(test)]
        let pause = tests::PAUSE_PUBLICATION.try_with(Clone::clone).ok();
        #[cfg(test)]
        let interrupt = tests::INTERRUPT.try_with(|step| *step).ok();
        tokio::spawn(async move {
            #[cfg(test)]
            if let Some((started, resume)) = pause {
                started.notify_one();
                resume.notified().await;
            }
            use tokio::io::AsyncWriteExt;
            create_dir_all_synced(path.parent().expect("scoring directory")).await?;
            let mut record = serde_json::to_vec(next.windows.last().expect("new focus window"))
                .with_json_path(&path)?;
            record.push(b'\n');
            let mut file = tokio::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&path)
                .await
                .with_path(&path)?;
            #[cfg(test)]
            if interrupt == Some(0) {
                return Err(StorageError::BackgroundTask(
                    "interrupted journal append".into(),
                ));
            }
            file.write_all(&record).await.with_path(&path)?;
            file.flush().await.with_path(&path)?;
            #[cfg(test)]
            if interrupt == Some(1) {
                return Err(StorageError::BackgroundTask(
                    "interrupted journal append".into(),
                ));
            }
            file.sync_all().await.with_path(&path)?;
            #[cfg(test)]
            if interrupt == Some(2) {
                return Err(StorageError::BackgroundTask(
                    "interrupted journal append".into(),
                ));
            }
            sync_parent(&path).await?;
            #[cfg(test)]
            if interrupt == Some(3) {
                return Err(StorageError::BackgroundTask(
                    "interrupted journal append".into(),
                ));
            }
            Publication::from(notice).publish();
            let windows = next.windows.clone();
            *cached = Some(next);
            Ok(windows)
        })
        .await
        .map_err(|e| StorageError::BackgroundTask(e.to_string()))?
    }
}

#[cfg(test)]
mod tests;

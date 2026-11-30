use labello_domain::{
    AssignmentKind, EventLogEntry, EventPayload, FocusWindow, QueueYield, ReviewWorkflow,
    TaskOutcome, TaskStatus, Timestamp, rebuild_state,
    stats::scoring::{FOCUS_BOOST_PERCENT, FOCUS_SECONDS, FOCUS_YIELD_RULE, SCORING_VERSION},
};
use serde::{Deserialize, Serialize};

use crate::{
    DatasetRepository, StorageError, StorageResult,
    error::PathIo,
    fsjson::{read_json, write_json_with_notice},
    progress::{Pair, Workflow},
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FocusHistory {
    version: u32,
    windows: Vec<FocusWindow>,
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
        let path = self.root().join(".labello/scoring/focus-v1.json");
        if cached.is_none() {
            let history: FocusHistory = if tokio::fs::try_exists(&path).await.with_path(&path)? {
                read_json(&path).await?
            } else {
                FocusHistory {
                    version: SCORING_VERSION,
                    windows: Vec::new(),
                }
            };
            if history.version != SCORING_VERSION
                || history.windows.iter().any(|window| {
                    !matches!(window.rule_version, 1 | FOCUS_YIELD_RULE)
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
            *cached = Some(history);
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
        let metadata = self.load_dataset().await?;
        let workflows = Workflow::enabled(&metadata);
        let mut leading = vec![std::collections::BTreeSet::new(); workflows.len()];
        for image in metadata.images.keys() {
            let events = self.load_events(image).await?;
            // Replay a sequence prefix, never reorder/filter individual events.
            let cut = events
                .iter()
                .position(|event| event.timestamp >= interval_start)
                .unwrap_or(events.len());
            let state = rebuild_state(image.clone(), &events[..cut])?;
            let pairs: Vec<_> = workflows
                .iter()
                .map(|w| w.classify(&state, &events[..cut]))
                .collect();
            if pairs.contains(&Pair::Excluded) {
                continue;
            }
            let remaining = pairs.iter().filter(|p| **p != Pair::Complete).count();
            for ((workflow, pair), sample) in workflows.iter().zip(pairs).zip(&mut leading) {
                let task = &workflow.task;
                if pair != Pair::Label || !state.assignment_eligible(&task.task_id) {
                    continue;
                }
                let rank =
                    Self::item_rank(&state, task, &AssignmentKind::Annotation, false, remaining)?;
                sample.insert((rank, image.clone()));
                if sample.len() > QueueYield::SAMPLE_IMAGES {
                    sample.pop_last();
                }
            }
        }
        let yields: std::collections::BTreeMap<_, _> = workflows
            .iter()
            .zip(leading)
            .map(|(workflow, sample)| {
                let mut score = QueueYield::default();
                for (rank, _) in sample {
                    score.add_image(
                        rank,
                        workflow.task.review.workflow == ReviewWorkflow::Approval,
                    );
                }
                (workflow.task.task_id.clone(), score)
            })
            .collect();
        let maximum = yields.values().max().cloned().unwrap_or_default();
        let previous = history
            .windows
            .last()
            .and_then(|window| window.task_id.clone());
        let task_id = if maximum == QueueYield::default() {
            None
        } else {
            previous
                .filter(|task| yields.get(task) == Some(&maximum))
                .or_else(|| {
                    yields
                        .into_iter()
                        .find_map(|(task, score)| (score == maximum).then_some(task))
                })
        };
        let mut next = history.clone();
        next.windows.push(FocusWindow {
            rule_version: FOCUS_YIELD_RULE,
            boost_percent: FOCUS_BOOST_PERCENT,
            // The first activation never invents bonuses for pre-deployment work.
            starts_at: if next.windows.is_empty() {
                timestamp
            } else {
                interval_start
            },
            ends_at: interval_start + std::time::Duration::from_secs(FOCUS_SECONDS as u64),
            task_id,
        });
        *cached = None;
        // Keep the writer lock through directory sync even if the requesting
        // statistics read or submission is cancelled during publication.
        let notice = self.notice();
        #[cfg(test)]
        let pause = tests::PAUSE_PUBLICATION.try_with(Clone::clone).ok();
        tokio::spawn(async move {
            #[cfg(test)]
            if let Some((started, resume)) = pause {
                started.notify_one();
                resume.notified().await;
            }
            write_json_with_notice(&path, &next, notice).await?;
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

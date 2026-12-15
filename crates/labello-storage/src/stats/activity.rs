use std::{collections::BTreeMap, sync::atomic::Ordering};

use labello_domain::{
    DailyActivityCounts, ImageId, UserId, UtcActivityWindow, daily_activity_from_events,
};

use crate::{DatasetRepository, StorageError, StorageResult};

#[derive(Debug)]
pub(super) struct CachedActivity {
    generation: u64,
    window: UtcActivityWindow,
    users: BTreeMap<UserId, DailyActivityCounts>,
}

#[derive(Debug)]
pub(super) struct ImageActivity {
    window: UtcActivityWindow,
    users: std::sync::Arc<BTreeMap<UserId, DailyActivityCounts>>,
}

impl DatasetRepository {
    async fn image_activity(
        &self,
        id: ImageId,
        window: UtcActivityWindow,
    ) -> StorageResult<std::sync::Arc<BTreeMap<UserId, DailyActivityCounts>>> {
        let lock = self.image_lock(&id);
        let _guard = lock.lock().await;
        let events = self.load_events(&id).await?;
        let state = labello_domain::rebuild_state(id.clone(), &events)?;
        self.prime_inspection(&state, &events);
        let users = std::sync::Arc::new(daily_activity_from_events(&events, window));
        self.stats_cache.daily.lock().insert(
            id,
            ImageActivity {
                window,
                users: users.clone(),
            },
        );
        Ok(users)
    }

    pub async fn daily_activity(
        &self,
        user_id: &UserId,
        window: UtcActivityWindow,
    ) -> StorageResult<DailyActivityCounts> {
        // One day and one generation are cached, independently of the number of
        // callers. The same commit invalidation owns both statistics projections.
        let _refresh = self.stats_cache.activity_refresh.lock().await;
        let generation = self.stats_cache.generation.load(Ordering::Acquire);
        if let Some(cached) = self.stats_cache.activity.lock().await.as_ref()
            && cached.generation == generation
            && cached.window == window
        {
            return Ok(cached.users.get(user_id).copied().unwrap_or_default());
        }
        let metadata = self.load_workflow_dataset().await?;
        let mut users = BTreeMap::<UserId, DailyActivityCounts>::new();
        let mut add = |counts: &BTreeMap<UserId, DailyActivityCounts>| {
            for (user, counts) in counts {
                let total = users.entry(user.clone()).or_default();
                total.annotation_tasks_submitted += counts.annotation_tasks_submitted;
                total.final_task_reviews += counts.final_task_reviews;
            }
        };
        let mut missing = Vec::new();
        {
            let daily = self.stats_cache.daily.lock();
            for id in metadata.images.keys() {
                if let Some(row) = daily.get(id).filter(|row| row.window == window) {
                    add(&row.users);
                } else {
                    missing.push(id.clone());
                }
            }
        }
        let mut image_ids = missing.into_iter();
        let mut workers = tokio::task::JoinSet::new();
        let scan = |image_id| {
            let repository = self.clone();
            async move { repository.image_activity(image_id, window).await }
        };
        for image_id in image_ids.by_ref().take(32) {
            workers.spawn(scan(image_id));
        }
        while let Some(result) = workers.join_next().await {
            let image_counts = result.map_err(|error| {
                StorageError::BackgroundTask(format!("daily activity worker failed: {error}"))
            })??;
            add(&image_counts);
            if let Some(image_id) = image_ids.next() {
                workers.spawn(scan(image_id));
            }
        }
        let counts = users.get(user_id).copied().unwrap_or_default();
        *self.stats_cache.activity.lock().await = Some(CachedActivity {
            generation,
            window,
            users,
        });
        // Concurrent commits invalidate this generation. Return the bounded scan;
        // the next request refreshes instead of waiting indefinitely for quiet.
        Ok(counts)
    }
}

#[cfg(test)]
mod tests;

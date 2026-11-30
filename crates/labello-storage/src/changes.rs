//! Process-local invalidations. Readers recover from lag with an authorized read.
use labello_domain::{DatasetId, UserId};
use tokio::sync::broadcast;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Change {
    Dataset(DatasetId),
    MembershipRevoked(DatasetId, std::collections::BTreeSet<UserId>),
    DatasetJobs(DatasetId),
    JobProgress(
        DatasetId,
        uuid::Uuid,
        labello_contract::jobs::JobPhase,
        labello_contract::jobs::JobProgress,
    ),
    ImportProgress(UserId, String, labello_contract::jobs::JobPhase, u32, u64),
    Imports(UserId),
    Preferences(UserId),
}

#[derive(Clone, Debug)]
pub struct ChangeFeed(broadcast::Sender<Change>);

impl Default for ChangeFeed {
    fn default() -> Self {
        Self(broadcast::channel(256).0)
    }
}

impl ChangeFeed {
    pub fn subscribe(&self) -> ChangeReader {
        ChangeReader {
            receiver: self.0.subscribe(),
            pending: Default::default(),
        }
    }

    pub fn publish(&self, change: Change) {
        let _ = self.0.send(change);
    }
}

/// Drain short bursts into a bounded batch. Repeated invalidations for one
/// resource require a single fresh read. Preserve first-seen resource order.
pub struct ChangeReader {
    receiver: broadcast::Receiver<Change>,
    pending: std::collections::VecDeque<Change>,
}

impl ChangeReader {
    pub async fn recv(&mut self) -> Result<Change, broadcast::error::RecvError> {
        use broadcast::error::{RecvError, TryRecvError};
        if let Some(change) = self.pending.pop_front() {
            return Ok(change);
        }
        let first = self.receiver.recv().await?;
        for _ in 1..32 {
            match self.receiver.try_recv() {
                Ok(next) if next != first && !self.pending.contains(&next) => {
                    self.pending.push_back(next)
                }
                Ok(_) => (),
                Err(TryRecvError::Empty | TryRecvError::Closed) => break,
                Err(TryRecvError::Lagged(count)) => {
                    self.pending.clear();
                    return Err(RecvError::Lagged(count));
                }
            }
        }
        Ok(first)
    }
}

/// Collect publications from one repository clone without delaying other writers.
pub(crate) struct BatchNotice {
    pending: broadcast::Receiver<Change>,
    feed: ChangeFeed,
    dataset: DatasetId,
}

impl BatchNotice {
    pub(crate) fn collect(feed: &mut ChangeFeed, dataset: DatasetId) -> Self {
        let (sender, pending) = broadcast::channel(1);
        Self {
            pending,
            feed: std::mem::replace(feed, ChangeFeed(sender)),
            dataset,
        }
    }

    pub(crate) fn finish(self) {
        if !self.pending.is_empty() {
            self.feed.publish(Change::Dataset(self.dataset));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::DatasetRepository;

    #[tokio::test]
    async fn upload_notifies_once_after_publication_and_never_for_failed_staging() {
        let root = tempfile::tempdir().unwrap();
        let dataset = DatasetId::from("ds");
        let feed = ChangeFeed::default();
        let repo =
            DatasetRepository::new(root.path()).with_change_feed(feed.clone(), dataset.clone());
        repo.initialize(crate::ingest::upload_test_dataset("ds", "Dataset"))
            .await
            .unwrap();
        let target = root.path().join("images/a.png");
        image::GrayImage::new(2, 2).save(&target).unwrap();
        let original = std::fs::read(&target).unwrap();
        repo.ingest_images().await.unwrap();
        let mut receiver = feed.0.subscribe();

        let denied = repo
            .publish_uploads(
                "former-admin".into(),
                "images".into(),
                vec![("images/unpublished.png".into(), original.clone())],
                true,
            )
            .await;
        assert!(matches!(
            denied,
            Err(crate::StorageError::Domain(
                labello_domain::DomainError::MissingRole { .. }
            ))
        ));
        assert!(!root.path().join("images/unpublished.png").exists());
        assert!(matches!(
            receiver.try_recv(),
            Err(broadcast::error::TryRecvError::Empty)
        ));

        for ingest in [true, false] {
            repo.publish_uploads(
                "admin".into(),
                "images".into(),
                vec![("images/a.png".into(), original.clone())],
                ingest,
            )
            .await
            .unwrap();
            assert_eq!(
                receiver.try_recv().unwrap(),
                Change::Dataset(dataset.clone())
            );
            assert!(matches!(
                receiver.try_recv(),
                Err(broadcast::error::TryRecvError::Empty)
            ));
        }

        let other = root.path().join("other.png");
        image::GrayImage::new(3, 2).save(&other).unwrap();
        let replacement = std::fs::read(&other).unwrap();
        std::fs::write(root.path().join("images/z"), b"blocked parent").unwrap();
        let before = repo.load_images_index().await.unwrap();
        let result = repo
            .publish_uploads(
                "admin".into(),
                "images".into(),
                vec![
                    ("images/a.png".into(), replacement.clone()),
                    ("images/z/b.png".into(), replacement),
                ],
                false,
            )
            .await;
        assert!(result.is_err());
        assert_eq!(std::fs::read(&target).unwrap(), original);
        assert_eq!(repo.load_images_index().await.unwrap(), before);
        assert!(matches!(
            receiver.try_recv(),
            Err(broadcast::error::TryRecvError::Empty)
        ));
        assert_eq!(
            std::fs::read_dir(root.path().join("images"))
                .unwrap()
                .count(),
            2
        );
    }
}

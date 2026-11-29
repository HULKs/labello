//! Process-local invalidations. Readers recover from lag with an authorized read.
use labello_domain::{DatasetId, UserId};
use tokio::sync::broadcast;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Change {
    Dataset(DatasetId),
    DatasetJobs(DatasetId),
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
